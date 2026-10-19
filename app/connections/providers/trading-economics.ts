// Trading Economics — global macro & financial market data (equities, indices,
// currencies, commodities, government bonds for 196 countries). Data-only
// provider routed through the Nitro proxy at /api/connections/trading-economics by
// default.
//
// Browser-direct is the same flag-gated experiment as OANDA / Alpaca / Alpha
// Vantage / Intrinio / Polygon (see ./lib/direct and connectionDirectEnabled /
// nexow:te-direct): Trading Economics reflects the request Origin in its
// Access-Control-Allow-Origin header and every call is a plain GET with the key as
// a `c` query param and NO custom headers, so it's a "simple" CORS request with no
// preflight.
//
// Two OHLC endpoints back the chart: intraday bars (`/markets/intraday`, an `agr`
// aggregation param down to 1m, capped to the last 30 days) and daily bars
// (`/markets/historical`). Trading Economics market data carries NO volume, so
// every candle's volume defaults to 0.

import type { Candle, DataParams } from '~/connections/contract'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import { connectionDirectEnabled } from './lib/direct'
import type { MarketProvider, ProviderConnection } from './lib/types'

const TE_BASE_URL = 'https://api.tradingeconomics.com'

/** Nexow interval -> Trading Economics endpoint plan. Intraday bars come from
 *  `/markets/intraday` with an `agr` aggregation; daily bars from
 *  `/markets/historical` (no aggregation param). `spanMs` is one bar's nominal
 *  duration, used only to size the history lookback window. */
interface TePlan {
  kind: 'intraday' | 'historical'
  /** `agr` aggregation value for the intraday endpoint; absent for daily. */
  agr?: string
  spanMs: number
}

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const PLANS: Record<string, TePlan> = {
  '1m': { kind: 'intraday', agr: '1m', spanMs: MIN },
  '5m': { kind: 'intraday', agr: '5m', spanMs: 5 * MIN },
  '15m': { kind: 'intraday', agr: '15m', spanMs: 15 * MIN },
  '30m': { kind: 'intraday', agr: '30m', spanMs: 30 * MIN },
  '1h': { kind: 'intraday', agr: '1h', spanMs: HOUR },
  '4h': { kind: 'intraday', agr: '4h', spanMs: 4 * HOUR },
  '1d': { kind: 'historical', spanMs: DAY }
}

export function teEndpointFor(interval?: string): TePlan {
  return PLANS[(interval || '1d').trim()] ?? PLANS['1d']!
}

/** Macro/market data refreshes far slower than a crypto tape; poll intraday bars
 *  every minute and daily bars every five. */
export function tePollMs(interval?: string): number {
  return teEndpointFor(interval).kind === 'intraday' ? 60_000 : 300_000
}

/** One Trading Economics OHLC row. Date is a UTC timestamp string (often without a
 *  zone suffix); there is no volume field on market data. */
interface TeRow {
  Symbol?: string
  Date?: string
  Open?: number
  High?: number
  Low?: number
  Close?: number
}

/** Parse a Trading Economics `Date` to unix seconds. The timestamps are UTC but
 *  may omit the zone (`2024-01-05T00:00:00` or `2024-01-05 14:30:00`); normalize so
 *  they're never reinterpreted as local time. NaN when unparseable. */
export function parseTeDate(raw: unknown): number {
  if (typeof raw !== 'string') return NaN
  const s = raw.trim().replace(' ', 'T')
  // Append 'Z' unless an explicit zone (Z or ±HH:MM) is already present.
  const iso = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s}Z`
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN
}

function mapTeRow(r: TeRow): Candle | null {
  return toCandle({
    time: parseTeDate(r.Date),
    open: r.Open,
    high: r.High,
    low: r.Low,
    close: r.Close
    // No volume on TE market data — toCandle defaults it to 0.
  })
}

/** Map a Trading Economics OHLC array to Candles: drop non-finite rows and sort
 *  ascending by time. Pure + exported for unit tests; the network read lives in the
 *  proxy / teFetch. Tolerates a non-array (an HTML/text error body) by returning []. */
export function mapTeBars(rows: unknown): Candle[] {
  if (!Array.isArray(rows)) return []
  return (rows as TeRow[])
    .map(mapTeRow)
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

/** Format an epoch-ms instant as the `yyyy-mm-dd` date Trading Economics expects
 *  for d1/d2 (date-only is accepted by both the historical and intraday endpoints). */
function teDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

/** Encode a TE symbol for a path segment while preserving the `:` suffix separator
 *  (and `,` for multi-symbol requests), which are valid in a path and which TE
 *  expects un-escaped. */
function encodeTeSymbol(symbol: string): string {
  return encodeURIComponent(symbol).replace(/%3A/gi, ':').replace(/%2C/gi, ',')
}

/** Reach Trading Economics either browser-direct (flag on) or via the Nitro proxy
 *  (default). Both modes resolve to the SAME TE JSON, so callers stay unchanged.
 *  `path` is a TE REST path like `/markets/historical/aapl:us`. */
async function teFetch(
  apiKey: string,
  path: string,
  params: Record<string, string> = {}
): Promise<unknown> {
  if (connectionDirectEnabled('te')) {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) if (k !== 'c') qs.set(k, v)
    qs.set('c', apiKey)
    try {
      return await $fetch<unknown>(`${TE_BASE_URL}${path}?${qs}`)
    } catch (err: unknown) {
      const e = err as { data?: { message?: string }; message?: string }
      throw new Error(e.data?.message || e.message || 'Trading Economics request failed')
    }
  }
  // Default: forward through the stateless Nitro proxy.
  return $fetch<unknown>('/api/connections/trading-economics', {
    method: 'POST',
    body: { apiKey, path, params }
  })
}

async function teCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const symbol = (params.symbol || 'AAPL:US').trim()
  const plan = teEndpointFor(params.interval)
  const to = Date.now()
  // Generous lookback so `limit` bars exist despite weekends / holidays / market
  // hours. The intraday endpoint only serves the last 30 days, so clamp there.
  let from = to - plan.spanMs * limit * (plan.kind === 'intraday' ? 3 : 5)
  if (plan.kind === 'intraday') from = Math.max(from, to - 29 * DAY)

  const base = plan.kind === 'intraday' ? '/markets/intraday/' : '/markets/historical/'
  const path = `${base}${encodeTeSymbol(symbol)}`
  const reqParams: Record<string, string> = { d1: teDate(from), d2: teDate(to), f: 'json' }
  if (plan.agr) reqParams.agr = plan.agr

  const res = await teFetch(conn.apiKey, path, reqParams)
  const candles = mapTeBars(res)
  return limit < candles.length ? candles.slice(-limit) : candles
}

export const tradingEconomics: MarketProvider = {
  id: 'trading_economics',
  name: 'Trading Economics',
  description:
    'Global macro and financial market data — equities, indices, currencies, commodities, and government bonds for 196 countries via the Trading Economics markets API.',
  spec: {
    symbolFormat:
      'Trading Economics symbol = ticker + ":" + market suffix — stocks AAPL:US, indices SPX:IND, currencies EURUSD:CUR, commodities XAUUSD:CUR / CL1:COM',
    symbolExamples: ['AAPL:US', 'SPX:IND', 'EURUSD:CUR', 'XAUUSD:CUR'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d']
  },
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }) {
    // A cheap authenticated read: the current quote for a known symbol. A bad key
    // returns 401 (surfaced by teFetch / the proxy); a valid key returns a JSON
    // array (possibly empty if the symbol isn't on the plan — still a valid key).
    const res = await teFetch(apiKey, '/markets/symbol/aapl:us', { f: 'json' })
    if (!Array.isArray(res)) {
      throw new Error('Trading Economics API key is invalid or lacks markets data access')
    }
    return {}
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Trading Economics to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 10000)
    return teCandles(conn, params, limit)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect Trading Economics to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await teCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: tePollMs(params.interval),
      onError
    })
  }
}
