// Massive — multi-asset US-centric market data (stocks, options, indices, forex,
// crypto), the 2025 rebrand of Polygon.io. Data-only provider routed through the
// Nitro proxy at /api/connections/massive.
//
// api.massive.com serves the polygon-shaped v2 aggregates API verbatim (probed
// live 2026-07-28: identical `{ status: 'ERROR' }` bodies, `X-Polygon-Edge-*`
// headers in its CORS allow-list), so this adapter rides the Polygon plan /
// mapping helpers — only the host, proxy route, and venue identity differ. It
// stays a SEPARATE venue (not an alias) because the two run distinct auth
// domains: a Polygon key is not a Massive key.
//
// Browser-direct is the same flag-gated experiment as Alpha Vantage / Polygon
// (see connectionDirectEnabled / nexow:massive-direct): Massive's CORS is open
// (ACAO reflects our origin on preflight AND actual responses, verified
// 2026-07-28) and the key rides an `apiKey` query param — a "simple" GET with no
// preflight.

import type { Candle, DataParams } from '~/connections/contract'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import { mapPolygonBars, polygonPlanFor, polygonPollMs } from './polygon'
import { connectionDirectEnabled } from './lib/direct'
import type { MarketProvider, ProviderConnection } from './lib/types'

/** Massive's wire format IS Polygon's — re-export the plan/mapping helpers under
 *  venue-named aliases so tests pin massive.ts to the shapes it actually parses
 *  and any future drift from polygon.ts becomes an explicit edit here. */
export { polygonPlanFor as massivePlanFor, polygonPollMs as massivePollMs, mapPolygonBars as mapMassiveBars } from './polygon'

interface MassiveAggResponse {
  status?: string
  error?: string
  message?: string
  results?: { t?: number; o?: number; h?: number; l?: number; c?: number; v?: number }[]
}

/** Massive answers some plan/permission failures with HTTP 200 and an error
 *  status in the JSON body — surface those as thrown errors too. */
export function massiveCheckError(res: MassiveAggResponse): void {
  const status = res?.status
  if (status === 'ERROR' || status === 'NOT_AUTHORIZED') {
    throw new Error(res.error || res.message || 'Massive request failed')
  }
}

const MASSIVE_BASE_URL = 'https://api.massive.com'

/** Reach Massive either browser-direct (flag on) or via the stateless Nitro
 *  proxy (default). Both modes resolve to the SAME Massive JSON, so callers stay
 *  unchanged. `path` is a Massive REST path like `/v2/aggs/ticker/AAPL/prev`. */
async function massiveFetch(
  apiKey: string,
  path: string,
  params: Record<string, string | number> = {}
): Promise<MassiveAggResponse> {
  if (connectionDirectEnabled('massive')) {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (k !== 'apiKey') qs.set(k, String(v))
    }
    qs.set('apiKey', apiKey)
    return $fetch(`${MASSIVE_BASE_URL}${path}?${qs}`)
  }
  return $fetch('/api/connections/massive', {
    method: 'POST',
    body: { apiKey, path, params }
  })
}

async function massiveCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const ticker = (params.symbol || 'AAPL').trim().toUpperCase()
  const plan = polygonPlanFor(params.interval)
  const to = Date.now()
  // Generous lookback so `limit` bars exist despite weekends/holidays/market hours;
  // sort desc + limit returns the most-recent `limit` bars within the window.
  const from = to - plan.spanMs * limit * 5
  const path = `/v2/aggs/ticker/${encodeURIComponent(ticker)}/range/${plan.multiplier}/${plan.timespan}/${from}/${to}`
  const res = await massiveFetch(conn.apiKey, path, { adjusted: 'true', sort: 'desc', limit })
  massiveCheckError(res)
  // Massive returned most-recent-first (sort=desc); mapPolygonBars sorts ascending.
  const candles = mapPolygonBars(res.results)
  return limit < candles.length ? candles.slice(-limit) : candles
}

export const massive: MarketProvider = {
  id: 'massive',
  name: 'Massive',
  description: 'US stocks, options, indices, forex, and crypto candles via the Massive (formerly Polygon.io) aggregates API.',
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
    // A bad key returns 401/403 (surfaced by the proxy); a valid key returns
    // status OK/DELAYED even on a non-trading day (results may be []).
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
      baseMs: polygonPollMs(params.interval),
      onError
    })
  }
}
