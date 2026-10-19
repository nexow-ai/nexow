// Massive (ex Polygon.io) — multi-asset US-centric market data (stocks, options,
// indices, forex, crypto). Polygon.io rebranded to massive.com in 2026; the REST
// API is unchanged (same paths, same `apiKey` query param) on the new host
// api.massive.com. Data-only provider routed through the Nitro proxy at
// /api/connections/massive by default.
//
// Browser-direct is the same flag-gated experiment as OANDA/Alpaca/Alpha
// Vantage/Intrinio (see ./lib/direct and connectionDirectEnabled /
// nexow:massive-direct), and the simple case: Massive serves permissive CORS and
// every call is a plain GET with the key as an `apiKey` query param and NO custom
// headers, so it's a "simple" request with no CORS preflight at all.

import type {
  Candle,
  DataParams,
  EconomicParams,
  EconomicRow,
  OptionContract,
  OptionsChainParams,
  VenueRestParams
} from '~/connections/contract'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import { connectionDirectEnabled } from './lib/direct'
import type { MarketProvider, ProviderConnection } from './lib/types'

const MASSIVE_BASE_URL = 'https://api.massive.com'

/** Nexow interval -> Massive aggregate granularity. Massive bars are addressed by
 *  a `{multiplier}/{timespan}` pair in the path; `spanMs` is one bar's nominal
 *  duration, used only to size the history lookback window. */
interface MassivePlan {
  multiplier: number
  timespan: 'minute' | 'hour' | 'day' | 'week' | 'month'
  spanMs: number
}

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const PLANS: Record<string, MassivePlan> = {
  '1m': { multiplier: 1, timespan: 'minute', spanMs: MIN },
  '5m': { multiplier: 5, timespan: 'minute', spanMs: 5 * MIN },
  '15m': { multiplier: 15, timespan: 'minute', spanMs: 15 * MIN },
  '30m': { multiplier: 30, timespan: 'minute', spanMs: 30 * MIN },
  '1h': { multiplier: 1, timespan: 'hour', spanMs: HOUR },
  '4h': { multiplier: 4, timespan: 'hour', spanMs: 4 * HOUR },
  '1d': { multiplier: 1, timespan: 'day', spanMs: DAY },
  '1w': { multiplier: 1, timespan: 'week', spanMs: 7 * DAY },
  '1M': { multiplier: 1, timespan: 'month', spanMs: 30 * DAY }
}

export function massivePlanFor(interval?: string): MassivePlan {
  return PLANS[(interval || '1d').trim()] ?? PLANS['1d']!
}

/** Intraday bars refresh far more often than daily+; poll accordingly. */
export function massivePollMs(interval?: string): number {
  const { timespan } = massivePlanFor(interval)
  return timespan === 'minute' || timespan === 'hour' ? 15_000 : 60_000
}

/** One Massive aggregate bar: o/h/l/c prices, v volume, t = window-start epoch ms. */
interface MassiveAgg {
  t?: number
  o?: number
  h?: number
  l?: number
  c?: number
  v?: number
}

function mapMassiveAgg(r: MassiveAgg): Candle | null {
  return toCandle({
    // Massive timestamps are epoch MILLISECONDS; Candle.time is seconds.
    time: typeof r.t === 'number' ? Math.floor(r.t / 1000) : NaN,
    open: r.o,
    high: r.h,
    low: r.l,
    close: r.c,
    volume: r.v
  })
}

/** Map a Massive `results[]` aggregate array to Candles: drop non-finite rows and
 *  sort ascending by time (Massive returns desc when sort=desc). Pure + exported
 *  for unit tests; the network read lives in the proxy / massiveFetch. */
export function mapMassiveBars(results: MassiveAgg[] | undefined): Candle[] {
  return (results ?? [])
    .map(mapMassiveAgg)
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

interface MassiveAggResponse {
  status?: string
  error?: string
  message?: string
  results?: MassiveAgg[]
}

/** Massive answers some plan/permission failures with HTTP 200 and an error
 *  status in the JSON body — surface those as thrown errors too. */
function massiveCheckError(res: { status?: string; error?: string; message?: string }): void {
  const status = res?.status
  if (status === 'ERROR' || status === 'NOT_AUTHORIZED') {
    throw new Error(res.error || res.message || 'Massive request failed')
  }
}

// Massive plans are rate-limited per MINUTE (the entry tiers tightly so). A single
// widget can legitimately fan out — an option-chain view once fired 26 concurrent
// per-contract candle reads and burned the whole minute in one render — so every
// massiveFetch passes through a small shared gate: at most MAX_IN_FLIGHT requests
// at once, and a 429 answer is retried after a backoff instead of surfacing
// immediately. This shapes bursts and absorbs a brief quota trough; a hard quota
// still fails (with Massive's own message) after the retries.
const MAX_IN_FLIGHT = 4
const RATE_RETRY_DELAYS_MS = [1_500, 4_000]
let inFlight = 0
const gateQueue: (() => void)[] = []

async function gateAcquire(): Promise<void> {
  while (inFlight >= MAX_IN_FLIGHT) {
    await new Promise<void>((resolve) => gateQueue.push(resolve))
  }
  inFlight++
}

function gateRelease(): void {
  inFlight--
  gateQueue.shift()?.()
}

function isRateLimited(err: unknown): boolean {
  const e = err as { status?: number; statusCode?: number; response?: { status?: number } }
  return e?.status === 429 || e?.statusCode === 429 || e?.response?.status === 429
}

/** One attempt, browser-direct (flag on) or via the Nitro proxy (default). Both
 *  modes resolve to the SAME Massive JSON; errors are rethrown RAW so the retry
 *  logic in massiveFetch can read the HTTP status. */
function massiveRequestOnce<T>(
  apiKey: string,
  path: string,
  params: Record<string, string | number>
): Promise<T> {
  if (connectionDirectEnabled('massive')) {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (k !== 'apiKey' && k !== 'apikey') qs.set(k, String(v))
    }
    qs.set('apiKey', apiKey)
    return $fetch<unknown>(`${MASSIVE_BASE_URL}${path}?${qs}`) as Promise<T>
  }
  // Default: forward through the stateless Nitro proxy.
  return $fetch<unknown>('/api/connections/massive', {
    method: 'POST',
    body: { apiKey, path, params }
  }) as Promise<T>
}

/** Reach Massive through the shared rate gate, retrying 429s with backoff.
 *  `path` is a Massive REST path like `/v2/aggs/ticker/AAPL/prev`. */
async function massiveFetch<T = MassiveAggResponse>(
  apiKey: string,
  path: string,
  params: Record<string, string | number> = {}
): Promise<T> {
  await gateAcquire()
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        return await massiveRequestOnce<T>(apiKey, path, params)
      } catch (err: unknown) {
        if (isRateLimited(err) && attempt < RATE_RETRY_DELAYS_MS.length) {
          await new Promise((resolve) => setTimeout(resolve, RATE_RETRY_DELAYS_MS[attempt]))
          continue
        }
        if (connectionDirectEnabled('massive')) {
          const e = err as { data?: { message?: string; error?: string }; message?: string }
          throw new Error(e.data?.message || e.data?.error || e.message || 'Massive request failed')
        }
        throw err
      }
    }
  } finally {
    gateRelease()
  }
}

/** True when a symbol addresses a FUTURES contract, which Massive serves from its
 *  own endpoint family (`/futures/v1/...`), not `/v2/aggs`. Either the explicit
 *  `F:` prefix, or a plain CME-style contract code — 1-3 letter product + month
 *  letter + 1-2 digit year, e.g. `GCJ5` (Gold Apr 2025), `ESZ25`. Plain US stock
 *  tickers never end in digits, so the shapes don't collide. */
export function isMassiveFuturesSymbol(symbol: string): boolean {
  const s = (symbol || '').trim().toUpperCase()
  if (s.startsWith('F:')) return true
  return /^[A-Z]{1,3}[FGHJKMNQUVXZ]\d{1,2}$/.test(s)
}

/** Nexow interval -> Massive futures `resolution` string. Daily bars are trading
 *  SESSIONS in futures land, hence '1session' rather than '1day'. */
const FUTURES_RESOLUTIONS: Record<string, string> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '30m': '30min',
  '1h': '1hour',
  '4h': '4hour',
  '1d': '1session',
  '1w': '1week',
  '1M': '1month'
}

/** One Massive futures bar: named OHLC fields, `window_start` in NANOSECONDS. */
interface MassiveFuturesBar {
  window_start?: number
  open?: number
  high?: number
  low?: number
  close?: number
  volume?: number
}

/** Map a Massive futures `results[]` array to Candles: ns -> unix seconds, drop
 *  non-finite rows, sort ascending. Pure + exported for unit tests. */
export function mapMassiveFuturesBars(results: MassiveFuturesBar[] | undefined): Candle[] {
  return (results ?? [])
    .map((r) =>
      toCandle({
        time: typeof r.window_start === 'number' ? Math.floor(r.window_start / 1e9) : NaN,
        open: r.open,
        high: r.high,
        low: r.low,
        close: r.close,
        volume: r.volume
      })
    )
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

async function massiveFuturesCandles(
  conn: ProviderConnection,
  params: DataParams,
  limit: number
): Promise<Candle[]> {
  const ticker = (params.symbol || '').trim().toUpperCase().replace(/^F:/, '')
  const interval = (params.interval || '1d').trim()
  const plan = massivePlanFor(interval)
  const fromMs = Date.now() - plan.spanMs * limit * 5
  // window_start filters take nanosecond epochs; appended as a string because
  // ms * 1e6 exceeds Number.MAX_SAFE_INTEGER and would round as a float.
  const res = await massiveFetch<{ status?: string; error?: string; message?: string; results?: MassiveFuturesBar[] }>(
    conn.apiKey,
    `/futures/v1/aggs/${encodeURIComponent(ticker)}`,
    {
      resolution: FUTURES_RESOLUTIONS[interval] ?? '1session',
      'window_start.gte': `${Math.floor(fromMs)}000000`,
      sort: 'window_start.desc',
      limit
    }
  )
  massiveCheckError(res)
  const candles = mapMassiveFuturesBars(res.results)
  return limit < candles.length ? candles.slice(-limit) : candles
}

async function massiveCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  if (isMassiveFuturesSymbol(params.symbol || '')) return massiveFuturesCandles(conn, params, limit)
  const ticker = (params.symbol || 'AAPL').trim().toUpperCase()
  const plan = massivePlanFor(params.interval)
  const to = Date.now()
  // Generous lookback so `limit` bars exist despite weekends/holidays/market hours;
  // sort desc + limit returns the most-recent `limit` bars within the window.
  const from = to - plan.spanMs * limit * 5
  const path = `/v2/aggs/ticker/${encodeURIComponent(ticker)}/range/${plan.multiplier}/${plan.timespan}/${from}/${to}`
  const res = await massiveFetch(conn.apiKey, path, { adjusted: 'true', sort: 'desc', limit })
  massiveCheckError(res)
  // Massive returned most-recent-first (sort=desc); mapMassiveBars sorts ascending.
  const candles = mapMassiveBars(res.results)
  return limit < candles.length ? candles.slice(-limit) : candles
}

/** Massive's macro-economic series under `/fed/v1/*` — dataset id -> REST path. */
const ECONOMY_PATHS: Record<string, string> = {
  treasury_yields: '/fed/v1/treasury-yields',
  inflation: '/fed/v1/inflation',
  inflation_expectations: '/fed/v1/inflation-expectations',
  labor_market: '/fed/v1/labor-market'
}

async function massiveEconomic(conn: ProviderConnection, params: EconomicParams): Promise<EconomicRow[]> {
  const path = ECONOMY_PATHS[params.dataset]
  if (!path) {
    throw new Error(
      `Unknown Massive economic dataset '${String(params.dataset)}' — use ${Object.keys(ECONOMY_PATHS).join(' | ')}`
    )
  }
  const query: Record<string, string | number> = {
    limit: Math.min(Math.max(params.limit ?? 100, 1), 50_000),
    sort: `date.${params.sort === 'desc' ? 'desc' : 'asc'}`
  }
  if (params.dateGte) query['date.gte'] = params.dateGte
  if (params.dateLte) query['date.lte'] = params.dateLte
  const res = await massiveFetch<{
    status?: string
    error?: string
    message?: string
    results?: Record<string, unknown>[]
  }>(conn.apiKey, path, query)
  massiveCheckError(res)
  const rows: EconomicRow[] = []
  for (const r of res.results ?? []) {
    if (typeof r.date !== 'string') continue
    const values: Record<string, number> = {}
    for (const [k, v] of Object.entries(r)) {
      if (k !== 'date' && typeof v === 'number' && Number.isFinite(v)) values[k] = v
    }
    rows.push({ date: r.date, values })
  }
  return rows
}

/** One row of Massive's `/v3/reference/options/contracts` listing. */
interface MassiveOptionsContract {
  ticker?: string
  underlying_ticker?: string
  contract_type?: string
  strike_price?: number
  expiration_date?: string
  shares_per_contract?: number
  exercise_style?: string
}

function mapMassiveOptionsContract(r: MassiveOptionsContract): OptionContract | null {
  const type = r.contract_type === 'call' ? 'call' : r.contract_type === 'put' ? 'put' : null
  if (!r.ticker || !type || typeof r.strike_price !== 'number' || !r.expiration_date) return null
  return {
    symbol: r.ticker,
    underlying: r.underlying_ticker ?? '',
    type,
    strike: r.strike_price,
    expiration: r.expiration_date,
    sharesPerContract: r.shares_per_contract,
    exerciseStyle: r.exercise_style
  }
}

async function massiveOptionsChain(
  conn: ProviderConnection,
  params: OptionsChainParams
): Promise<OptionContract[]> {
  const underlying = (params.underlying || '').trim().toUpperCase()
  if (!underlying) throw new Error('An underlying ticker is required (e.g. AAPL)')
  const query: Record<string, string | number> = {
    underlying_ticker: underlying,
    limit: Math.min(Math.max(params.limit ?? 1000, 1), 1000),
    sort: 'expiration_date',
    order: 'asc'
  }
  if (params.expiration) query.expiration_date = params.expiration
  if (params.expirationGte) query['expiration_date.gte'] = params.expirationGte
  if (params.expirationLte) query['expiration_date.lte'] = params.expirationLte
  // No expiration filter at all → currently listed contracts only, so "the next
  // expirations" is the natural default rather than a decade of dead series.
  if (!params.expiration && !params.expirationGte && !params.expirationLte) query.expired = 'false'
  if (params.type === 'call' || params.type === 'put') query.contract_type = params.type
  if (typeof params.strikeGte === 'number') query['strike_price.gte'] = params.strikeGte
  if (typeof params.strikeLte === 'number') query['strike_price.lte'] = params.strikeLte
  const res = await massiveFetch<{
    status?: string
    error?: string
    message?: string
    results?: MassiveOptionsContract[]
  }>(conn.apiKey, '/v3/reference/options/contracts', query)
  massiveCheckError(res)
  return (res.results ?? [])
    .map(mapMassiveOptionsContract)
    .filter((c): c is OptionContract => c !== null)
}

export const massive: MarketProvider = {
  id: 'massive',
  name: 'Massive (ex Polygon.io)',
  description:
    'US stocks, options, indices, forex, and crypto candles via the Massive (formerly Polygon.io) aggregates API.',
  spec: {
    symbolFormat:
      'plain ticker for US stocks (AAPL); asset prefixes for others — crypto X:BTCUSD, forex C:EURUSD, index I:SPX, option O:AAPL250620C00190000; futures use the plain contract code (GCJ5 = Gold Apr 2025, ESZ25) or an explicit F: prefix (F:GCJ5)',
    symbolExamples: ['AAPL', 'X:BTCUSD', 'C:EURUSD', 'I:SPX', 'F:GCJ5'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']
  },
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }) {
    // A cheap authenticated read: the previous day's aggregate for a known ticker.
    // A bad key returns 401/403 (surfaced by massiveFetch / the proxy); a valid
    // key returns status OK/DELAYED even on a non-trading day (results may be []).
    const res = await massiveFetch(apiKey, '/v2/aggs/ticker/AAPL/prev', { adjusted: 'true' })
    massiveCheckError(res)
    if (!res || (res.status !== 'OK' && res.status !== 'DELAYED' && !Array.isArray(res.results))) {
      throw new Error('Massive API key is invalid or lacks market data access')
    }
    return {}
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Massive to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 50000)
    return massiveCandles(conn, params, limit)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect Massive to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await massiveCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: massivePollMs(params.interval),
      onError
    })
  },
  async fetchOptionsChain(params, conn) {
    if (!conn) throw new Error('Connect Massive to use this data')
    return massiveOptionsChain(conn, params)
  },
  async fetchEconomic(params, conn) {
    if (!conn) throw new Error('Connect Massive to use this data')
    return massiveEconomic(conn, params)
  },
  async restGet(params: VenueRestParams, conn) {
    if (!conn) throw new Error('Connect Massive to use this data')
    const path = (params.path || '').trim()
    // Light client-side shape check for a fast, readable failure; the authoritative
    // GET-only + allow-list boundary lives in the proxy (server/api/connections/massive).
    if (!path.startsWith('/') || path.includes('..')) {
      throw new Error(`Invalid Massive path '${path}' — pass an absolute REST path like /v2/reference/news`)
    }
    const query: Record<string, string | number> = {}
    for (const [k, v] of Object.entries(params.params ?? {})) {
      if (typeof v === 'string' || typeof v === 'number') query[k] = v
      else if (typeof v === 'boolean') query[k] = String(v)
    }
    const res = await massiveFetch<unknown>(conn.apiKey, path, query)
    if (res && typeof res === 'object') massiveCheckError(res as { status?: string; error?: string; message?: string })
    return res
  }
}
