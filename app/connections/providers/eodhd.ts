// EODHD — global end-of-day + intraday market data (stocks, ETFs, indices,
// forex, crypto) via the EODHD REST API. Data-only provider routed through the
// Nitro proxy at /api/connections/eodhd.
//
// PROXY-ONLY, unlike the other query-param-key data venues: EODHD's responses
// carry Access-Control-Allow-Methods/-Headers but NO Access-Control-Allow-Origin
// on either the preflight or the actual response (probed 2026-07-28) — the same
// half-CORS shape as Coinbase REST — so the browser can never read a direct call
// and there is no browser-direct flag to gate.
//
// Two endpoints back the chart, split by granularity: /eod/{symbol} serves
// daily/weekly/monthly rows keyed by a date-only UTC trading day, and
// /intraday/{symbol} serves 1m/5m/1h rows keyed by a unix-second `timestamp`.
// Symbols carry an exchange suffix (AAPL.US, TSCO.LSE, EURUSD.FOREX, BTC-USD.CC).

import type { Candle, DataParams } from '~/connections/contract'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection } from './lib/types'

/** Nexow interval -> EODHD endpoint plan. `granularity` is the /eod `period`
 *  (d/w/m) or the /intraday `interval` (1m/5m/1h — the only intraday steps EODHD
 *  serves). `spanMs` is one bar's nominal duration, used only to size the history
 *  lookback window. */
interface EodhdPlan {
  kind: 'eod' | 'intraday'
  granularity: string
  spanMs: number
}

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const PLANS: Record<string, EodhdPlan> = {
  '1m': { kind: 'intraday', granularity: '1m', spanMs: MIN },
  '5m': { kind: 'intraday', granularity: '5m', spanMs: 5 * MIN },
  '1h': { kind: 'intraday', granularity: '1h', spanMs: HOUR },
  '1d': { kind: 'eod', granularity: 'd', spanMs: DAY },
  '1w': { kind: 'eod', granularity: 'w', spanMs: 7 * DAY },
  '1M': { kind: 'eod', granularity: 'm', spanMs: 30 * DAY }
}

export function eodhdPlanFor(interval?: string): EodhdPlan {
  return PLANS[(interval || '1d').trim()] ?? PLANS['1d']!
}

/** Intraday bars refresh far more often than end-of-day rows; poll accordingly. */
export function eodhdPollMs(interval?: string): number {
  return eodhdPlanFor(interval).kind === 'intraday' ? 30_000 : 60_000
}

/** One /eod row: a date-only UTC trading day plus OHLCV (adjusted_close ignored —
 *  widgets chart the raw series like every other venue here). */
interface EodhdEodRow {
  date?: string
  open?: number
  high?: number
  low?: number
  close?: number
  volume?: number
}

/** Map an /eod array to Candles: `date` is a plain `yyyy-mm-dd`, which Date.parse
 *  reads as UTC midnight per the ISO date-only rule. Drops non-finite rows, sorts
 *  ascending. Pure + exported for unit tests; tolerates a non-array (an error
 *  body) by returning []. */
export function mapEodhdEodRows(rows: unknown): Candle[] {
  if (!Array.isArray(rows)) return []
  return (rows as EodhdEodRow[])
    .map((r) =>
      toCandle({
        time: typeof r.date === 'string' ? Math.floor(Date.parse(r.date) / 1000) : NaN,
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

/** One /intraday row: `timestamp` is already unix seconds UTC (bar open); the
 *  sibling `datetime` string is redundant and ignored. */
interface EodhdIntradayRow {
  timestamp?: number
  open?: number
  high?: number
  low?: number
  close?: number
  volume?: number
}

/** Map an /intraday array to Candles: drop non-finite rows and sort ascending.
 *  Pure + exported for unit tests; tolerates a non-array by returning []. */
export function mapEodhdIntradayRows(rows: unknown): Candle[] {
  if (!Array.isArray(rows)) return []
  return (rows as EodhdIntradayRow[])
    .map((r) =>
      toCandle({
        time: r.timestamp,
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

/** Format an epoch-ms instant as the `yyyy-mm-dd` bound the /eod endpoint takes. */
function eodhdDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

function errStatus(err: unknown): number | undefined {
  const e = err as { statusCode?: number; status?: number; response?: { status?: number } }
  return e.statusCode ?? e.status ?? e.response?.status
}

/** Reach EODHD through the stateless Nitro proxy (which appends the `api_token`
 *  and forces `fmt=json`). Proxy-only — see the header for the CORS story. */
async function eodhdFetch(
  apiKey: string,
  path: string,
  params: Record<string, string | number> = {}
): Promise<unknown> {
  return $fetch<unknown>('/api/connections/eodhd', {
    method: 'POST',
    body: { apiKey, path, params }
  })
}

async function eodhdCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const symbol = (params.symbol || 'AAPL.US').trim().toUpperCase()
  const plan = eodhdPlanFor(params.interval)
  const to = Date.now()
  // Generous lookback so `limit` bars exist despite weekends/holidays/market hours.
  const from = to - plan.spanMs * limit * 5
  if (plan.kind === 'intraday') {
    // The intraday endpoint takes unix-second bounds.
    const res = await eodhdFetch(conn.apiKey, `/intraday/${encodeURIComponent(symbol)}`, {
      interval: plan.granularity,
      from: Math.floor(from / 1000),
      to: Math.floor(to / 1000)
    })
    const candles = mapEodhdIntradayRows(res)
    return limit < candles.length ? candles.slice(-limit) : candles
  }
  // The EOD endpoint takes yyyy-mm-dd bounds.
  const res = await eodhdFetch(conn.apiKey, `/eod/${encodeURIComponent(symbol)}`, {
    period: plan.granularity,
    from: eodhdDate(from),
    to: eodhdDate(to)
  })
  const candles = mapEodhdEodRows(res)
  return limit < candles.length ? candles.slice(-limit) : candles
}

export const eodhd: MarketProvider = {
  id: 'eodhd',
  name: 'EODHD',
  description: 'End-of-day and intraday candles for stocks, ETFs, indices, forex, and crypto via the EODHD API.',
  spec: {
    symbolFormat: 'ticker + "." + exchange code — US stocks AAPL.US, LSE TSCO.LSE, forex EURUSD.FOREX, crypto BTC-USD.CC, indices GSPC.INDX',
    symbolExamples: ['AAPL.US', 'TSCO.LSE', 'EURUSD.FOREX', 'BTC-USD.CC'],
    intervals: ['1m', '5m', '1h', '1d', '1w', '1M']
  },
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }) {
    // A cheap authenticated read: the live quote for a known ticker. A bad token
    // gets HTTP 401 with a bare "Unauthenticated" text body — translate it.
    let res: unknown
    try {
      res = await eodhdFetch(apiKey, '/real-time/AAPL.US', {})
    } catch (err) {
      const status = errStatus(err)
      if (status === 401 || status === 403) {
        throw new Error('EODHD rejected this API token — check the token and try again')
      }
      throw err
    }
    if ((res as { code?: unknown } | null)?.code !== 'AAPL.US') {
      throw new Error('EODHD API token is invalid or lacks market data access')
    }
    return {}
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect EODHD to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 10000)
    return eodhdCandles(conn, params, limit)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect EODHD to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await eodhdCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: eodhdPollMs(params.interval),
      onError
    })
  }
}
