// Polygon.io — multi-asset US-centric market data (stocks, options, indices,
// forex, crypto). Data-only provider routed through the Nitro proxy at
// /api/connections/polygon by default.
//
// Browser-direct is the same flag-gated experiment as OANDA/Alpaca/Alpha
// Vantage/Intrinio (see ./lib/direct and connectionDirectEnabled /
// nexow:polygon-direct), and the simple case: Polygon serves `ACAO: *` and every
// call is a plain GET with the key as an `apiKey` query param and NO custom
// headers, so it's a "simple" request with no CORS preflight at all.

import type { Candle, DataParams } from '~/connections/contract'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import { connectionDirectEnabled } from './lib/direct'
import type { MarketProvider, ProviderConnection } from './lib/types'

const POLYGON_BASE_URL = 'https://api.polygon.io'

/** Nexow interval -> Polygon aggregate granularity. Polygon bars are addressed by
 *  a `{multiplier}/{timespan}` pair in the path; `spanMs` is one bar's nominal
 *  duration, used only to size the history lookback window. */
interface PolygonPlan {
  multiplier: number
  timespan: 'minute' | 'hour' | 'day' | 'week' | 'month'
  spanMs: number
}

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const PLANS: Record<string, PolygonPlan> = {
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

export function polygonPlanFor(interval?: string): PolygonPlan {
  return PLANS[(interval || '1d').trim()] ?? PLANS['1d']!
}

/** Intraday bars refresh far more often than daily+; poll accordingly. */
export function polygonPollMs(interval?: string): number {
  const { timespan } = polygonPlanFor(interval)
  return timespan === 'minute' || timespan === 'hour' ? 15_000 : 60_000
}

/** One Polygon aggregate bar: o/h/l/c prices, v volume, t = window-start epoch ms. */
interface PolygonAgg {
  t?: number
  o?: number
  h?: number
  l?: number
  c?: number
  v?: number
}

function mapPolygonAgg(r: PolygonAgg): Candle | null {
  return toCandle({
    // Polygon timestamps are epoch MILLISECONDS; Candle.time is seconds.
    time: typeof r.t === 'number' ? Math.floor(r.t / 1000) : NaN,
    open: r.o,
    high: r.h,
    low: r.l,
    close: r.c,
    volume: r.v
  })
}

/** Map a Polygon `results[]` aggregate array to Candles: drop non-finite rows and
 *  sort ascending by time (Polygon returns desc when sort=desc). Pure + exported
 *  for unit tests; the network read lives in the proxy / polygonFetch. */
export function mapPolygonBars(results: PolygonAgg[] | undefined): Candle[] {
  return (results ?? [])
    .map(mapPolygonAgg)
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

interface PolygonAggResponse {
  status?: string
  error?: string
  message?: string
  results?: PolygonAgg[]
}

/** Polygon answers some plan/permission failures with HTTP 200 and an error
 *  status in the JSON body — surface those as thrown errors too. */
function polygonCheckError(res: PolygonAggResponse): void {
  const status = res?.status
  if (status === 'ERROR' || status === 'NOT_AUTHORIZED') {
    throw new Error(res.error || res.message || 'Polygon.io request failed')
  }
}

/** Reach Polygon either browser-direct (flag on) or via the Nitro proxy
 *  (default). Both modes resolve to the SAME Polygon JSON, so callers stay
 *  unchanged. `path` is a Polygon REST path like `/v2/aggs/ticker/AAPL/prev`. */
async function polygonFetch(
  apiKey: string,
  path: string,
  params: Record<string, string | number> = {}
): Promise<PolygonAggResponse> {
  if (connectionDirectEnabled('polygon')) {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (k !== 'apiKey' && k !== 'apikey') qs.set(k, String(v))
    }
    qs.set('apiKey', apiKey)
    try {
      return await $fetch(`${POLYGON_BASE_URL}${path}?${qs}`)
    } catch (err: unknown) {
      const e = err as { data?: { message?: string; error?: string }; message?: string }
      throw new Error(e.data?.message || e.data?.error || e.message || 'Polygon.io request failed')
    }
  }
  // Default: forward through the stateless Nitro proxy.
  return $fetch('/api/connections/polygon', {
    method: 'POST',
    body: { apiKey, path, params }
  })
}

async function polygonCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const ticker = (params.symbol || 'AAPL').trim().toUpperCase()
  const plan = polygonPlanFor(params.interval)
  const to = Date.now()
  // Generous lookback so `limit` bars exist despite weekends/holidays/market hours;
  // sort desc + limit returns the most-recent `limit` bars within the window.
  const from = to - plan.spanMs * limit * 5
  const path = `/v2/aggs/ticker/${encodeURIComponent(ticker)}/range/${plan.multiplier}/${plan.timespan}/${from}/${to}`
  const res = await polygonFetch(conn.apiKey, path, { adjusted: 'true', sort: 'desc', limit })
  polygonCheckError(res)
  // Polygon returned most-recent-first (sort=desc); mapPolygonBars sorts ascending.
  const candles = mapPolygonBars(res.results)
  return limit < candles.length ? candles.slice(-limit) : candles
}

export const polygon: MarketProvider = {
  id: 'polygon_io',
  name: 'Polygon.io',
  description: 'US stocks, options, indices, forex, and crypto candles via the Polygon.io aggregates API.',
  spec: {
    symbolFormat:
      'plain ticker for US stocks (AAPL); asset prefixes for others — crypto X:BTCUSD, forex C:EURUSD, index I:SPX, option O:…',
    symbolExamples: ['AAPL', 'X:BTCUSD', 'C:EURUSD', 'I:SPX'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']
  },
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }) {
    // A cheap authenticated read: the previous day's aggregate for a known ticker.
    // A bad key returns 401/403 (surfaced by polygonFetch / the proxy); a valid
    // key returns status OK/DELAYED even on a non-trading day (results may be []).
    const res = await polygonFetch(apiKey, '/v2/aggs/ticker/AAPL/prev', { adjusted: 'true' })
    polygonCheckError(res)
    if (!res || (res.status !== 'OK' && res.status !== 'DELAYED' && !Array.isArray(res.results))) {
      throw new Error('Polygon.io API key is invalid or lacks market data access')
    }
    return {}
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Polygon.io to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 50000)
    return polygonCandles(conn, params, limit)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect Polygon.io to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await polygonCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: polygonPollMs(params.interval),
      onError
    })
  }
}
