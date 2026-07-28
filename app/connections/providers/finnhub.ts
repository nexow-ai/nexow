// Finnhub — global market data (stocks, forex, crypto) via the Finnhub REST API.
// Data-only provider routed through the Nitro proxy at /api/connections/finnhub
// by default.
//
// Browser-direct is the same flag-gated experiment as Alpha Vantage / Polygon
// (docs/browser-direct-connectors.md), and the simple case: Finnhub serves
// `ACAO: *` on both preflight and actual responses (verified 2026-07-28) and
// every call is a plain GET with the key as a `token` query param and NO custom
// headers — a "simple" CORS request with no preflight. The venue has no
// DIRECT_FLAG_KEYS entry yet, so the flag is read through a local literal that
// MUST equal directFlagStorageKey('finnhub') once the registry merge adds the key.
//
// PLAN CAVEAT: since 2025 Finnhub gates the candle endpoints (/stock/candle,
// /crypto/candle, /forex/candle) behind PAID plans — a free key gets HTTP 403.
// validate() therefore uses /quote, which every key can call, so a free key still
// connects; candle reads translate the 403 into a clear "requires a paid plan"
// error instead of the bare upstream body.

import type { Candle, DataParams } from '~/connections/contract'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection } from './lib/types'

const FINNHUB_BASE_URL = 'https://finnhub.io/api/v1'

/** Nexow interval -> Finnhub `resolution` (1/5/15/30/60 minutes, D/W/M). `spanMs`
 *  is one bar's nominal duration, used only to size the history lookback window. */
interface FinnhubPlan {
  resolution: '1' | '5' | '15' | '30' | '60' | 'D' | 'W' | 'M'
  spanMs: number
}

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const PLANS: Record<string, FinnhubPlan> = {
  '1m': { resolution: '1', spanMs: MIN },
  '5m': { resolution: '5', spanMs: 5 * MIN },
  '15m': { resolution: '15', spanMs: 15 * MIN },
  '30m': { resolution: '30', spanMs: 30 * MIN },
  '1h': { resolution: '60', spanMs: HOUR },
  '1d': { resolution: 'D', spanMs: DAY },
  '1w': { resolution: 'W', spanMs: 7 * DAY },
  '1M': { resolution: 'M', spanMs: 30 * DAY }
}

export function finnhubPlanFor(interval?: string): FinnhubPlan {
  return PLANS[(interval || '1d').trim()] ?? PLANS['1d']!
}

/** Intraday bars refresh far more often than daily+; poll accordingly. */
export function finnhubPollMs(interval?: string): number {
  const { resolution } = finnhubPlanFor(interval)
  return resolution === 'D' || resolution === 'W' || resolution === 'M' ? 60_000 : 15_000
}

/** Exchange prefixes that address FX brokers on Finnhub; any OTHER prefixed
 *  symbol (BINANCE:BTCUSDT, COINBASE:BTC-USD, …) is a crypto exchange, and a bare
 *  ticker is a stock. Drives which candle endpoint a symbol routes to. */
const FOREX_PREFIXES = new Set(['OANDA', 'FXCM', 'FOREX.COM', 'FXPRO', 'PEPPERSTONE', 'ICMTRADER'])

export function finnhubEndpointFor(symbol: string): '/stock/candle' | '/crypto/candle' | '/forex/candle' {
  const idx = symbol.indexOf(':')
  if (idx <= 0) return '/stock/candle'
  return FOREX_PREFIXES.has(symbol.slice(0, idx).trim().toUpperCase()) ? '/forex/candle' : '/crypto/candle'
}

/** Finnhub candle response: PARALLEL arrays indexed together, plus a status flag
 *  (`s` = 'ok' | 'no_data'). Times are already unix seconds (bar open). */
interface FinnhubCandleRes {
  s?: string
  t?: number[]
  o?: number[]
  h?: number[]
  l?: number[]
  c?: number[]
  v?: number[]
}

/** Zip Finnhub's parallel candle arrays into Candles: drop rows with a non-finite
 *  time/price and sort ascending. Pure + exported for unit tests; the network read
 *  lives in the proxy / finnhubFetch. */
export function mapFinnhubCandles(res: FinnhubCandleRes | undefined): Candle[] {
  if (!res || res.s === 'no_data' || !Array.isArray(res.t)) return []
  return res.t
    .map((t, i) =>
      toCandle({
        time: t,
        open: res.o?.[i],
        high: res.h?.[i],
        low: res.l?.[i],
        close: res.c?.[i],
        volume: res.v?.[i]
      })
    )
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

/** Finnhub embeds some failures as `{ error }` JSON (rate limits ride HTTP 429
 *  but the body message is the useful part) — surface those as thrown errors. */
function finnhubCheckError(res: unknown): void {
  const err = (res as { error?: unknown } | null | undefined)?.error
  if (err) throw new Error(String(err))
}

function errStatus(err: unknown): number | undefined {
  const e = err as { statusCode?: number; status?: number; response?: { status?: number } }
  return e.statusCode ?? e.status ?? e.response?.status
}

/** The flag-gated browser-direct switch. Finnhub isn't in DIRECT_FLAG_KEYS yet,
 *  so this reads the exact `nexow:<key>-direct` localStorage slot that
 *  directFlagStorageKey('finnhub') will resolve once the key is registered —
 *  keeping the UI toggle a one-line registry change away. */
function finnhubDirectEnabled(): boolean {
  if (!import.meta.client) return false
  try {
    return localStorage.getItem('nexow:finnhub-direct') === '1'
  } catch {
    return false
  }
}

/** Reach Finnhub either browser-direct (flag on) or via the Nitro proxy
 *  (default). Both modes resolve to the SAME Finnhub JSON, so callers stay
 *  unchanged. `path` is a Finnhub REST path like `/quote`. */
async function finnhubFetch(
  apiKey: string,
  path: string,
  params: Record<string, string | number> = {}
): Promise<unknown> {
  if (finnhubDirectEnabled()) {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (k !== 'token') qs.set(k, String(v))
    }
    qs.set('token', apiKey)
    return $fetch(`${FINNHUB_BASE_URL}${path}?${qs}`)
  }
  // Default: forward through the stateless Nitro proxy.
  return $fetch('/api/connections/finnhub', {
    method: 'POST',
    body: { apiKey, path, params }
  })
}

async function finnhubCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const symbol = (params.symbol || 'AAPL').trim().toUpperCase()
  const plan = finnhubPlanFor(params.interval)
  const to = Math.floor(Date.now() / 1000)
  // Generous lookback so `limit` bars exist despite weekends/holidays/market hours.
  const from = to - Math.floor((plan.spanMs * limit * 5) / 1000)
  let res: unknown
  try {
    res = await finnhubFetch(conn.apiKey, finnhubEndpointFor(symbol), {
      symbol,
      resolution: plan.resolution,
      from,
      to
    })
  } catch (err) {
    // Free keys validate fine (quotes stay free) but candles 403 — say so plainly
    // instead of the bare upstream body. Keep the status so the poll loop
    // classifies the error fatal and stops instead of hammering a paywall.
    if (errStatus(err) === 403) {
      throw Object.assign(
        new Error('Finnhub candles are not included in this API key’s plan — historical candles require a paid Finnhub subscription (quotes stay free)'),
        { statusCode: 403 }
      )
    }
    throw err
  }
  finnhubCheckError(res)
  const candles = mapFinnhubCandles(res as FinnhubCandleRes)
  return limit < candles.length ? candles.slice(-limit) : candles
}

export const finnhub: MarketProvider = {
  id: 'finnhub',
  name: 'Finnhub',
  description: 'Stock, forex, and crypto candles plus quotes via the Finnhub market data API.',
  spec: {
    symbolFormat: 'plain ticker for stocks (AAPL); EXCHANGE:PAIR for crypto and forex (BINANCE:BTCUSDT, OANDA:EUR_USD)',
    symbolExamples: ['AAPL', 'MSFT', 'BINANCE:BTCUSDT', 'OANDA:EUR_USD'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '1d', '1w', '1M']
  },
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }) {
    // A cheap authenticated read every plan can make: the current quote for a
    // known ticker. Candles are NOT probed here — they're paywalled (see header)
    // and a free key is still a valid connection for quotes.
    let res: unknown
    try {
      res = await finnhubFetch(apiKey, '/quote', { symbol: 'AAPL' })
    } catch (err) {
      const status = errStatus(err)
      if (status === 401 || status === 403) {
        throw new Error('Finnhub rejected this API key — check the token and try again')
      }
      throw err
    }
    finnhubCheckError(res)
    if (typeof (res as { c?: unknown } | null)?.c !== 'number') {
      throw new Error('Finnhub API key is invalid or rate-limited — try again shortly')
    }
    return {}
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Finnhub to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 5000)
    return finnhubCandles(conn, params, limit)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect Finnhub to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await finnhubCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: finnhubPollMs(params.interval),
      onError
    })
  }
}
