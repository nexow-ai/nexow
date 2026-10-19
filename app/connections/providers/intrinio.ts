// Intrinio — US equities & indices market data (fundamentals-grade prices,
// real-time/delayed quotes, options). Data-only provider routed through the Nitro
// proxy at /api/connections/intrinio by default.
//
// Browser-direct is the same flag-gated experiment as OANDA/Alpaca/Alpha Vantage
// (see ./lib/direct and connectionDirectEnabled / nexow:intrinio-direct), and the
// simplest case: Intrinio serves `ACAO: *` and every call is a plain GET with the
// key as an `api_key` query param and NO custom headers, so it's a "simple"
// request with no CORS preflight at all.

import type { Candle, DataParams } from '~/connections/contract'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import { connectionDirectEnabled } from './lib/direct'
import type { MarketProvider, ProviderConnection } from './lib/types'

const INTRINIO_BASE_URL = 'https://api-v2.intrinio.com'

/** Nexow interval -> Intrinio request plan. Intraday intervals hit the
 *  `prices/intervals` endpoint with an `interval_size`; daily and up use the EOD
 *  `prices` endpoint with a `frequency`. */
type IntrinioPlan =
  | { kind: 'intervals'; size: string }
  | { kind: 'eod'; frequency: string }

function intrinioPlanFor(interval?: string): IntrinioPlan {
  const i = (interval || '1d').trim()
  const intraday: Record<string, string> = {
    '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h'
  }
  if (intraday[i]) return { kind: 'intervals', size: intraday[i] }
  if (i === '1w') return { kind: 'eod', frequency: 'weekly' }
  if (i === '1M') return { kind: 'eod', frequency: 'monthly' }
  return { kind: 'eod', frequency: 'daily' }
}

/** Intraday data refreshes far more often than EOD bars; poll accordingly. */
function intrinioPollMs(interval?: string): number {
  return intrinioPlanFor(interval).kind === 'intervals' ? 15_000 : 60_000
}

/** Pick the first defined value among candidate keys — Intrinio's interval rows
 *  have shifted field names across versions (time vs open_time, open vs
 *  open_price), so we read tolerantly rather than pin one shape. */
function pick(row: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) if (row[k] !== undefined && row[k] !== null) return row[k]
  return undefined
}

/** Map an Intrinio EOD `stock_prices[]` row ({ date, open, high, low, close,
 *  volume }) or an intraday `intervals[]` row into a Candle. */
function mapIntrinioRow(row: Record<string, unknown>): Candle | null {
  const ts = pick(row, ['date', 'time', 'open_time'])
  const time = typeof ts === 'string' ? Math.floor(Date.parse(ts) / 1000) : NaN
  return toCandle({
    time,
    open: pick(row, ['open', 'open_price']),
    high: pick(row, ['high', 'high_price']),
    low: pick(row, ['low', 'low_price']),
    close: pick(row, ['close', 'close_price', 'last_price']),
    volume: pick(row, ['volume'])
  })
}

/** Reach Intrinio either browser-direct (flag on) or via the Nitro proxy
 *  (default). Both modes resolve to the SAME Intrinio JSON, so callers stay
 *  unchanged. `path` is an Intrinio REST path like `/securities/AAPL/prices`. */
async function intrinioFetch(
  apiKey: string,
  path: string,
  params: Record<string, string | number> = {}
): Promise<unknown> {
  if (connectionDirectEnabled('intrinio')) {
    const qs = new URLSearchParams()
    qs.set('api_key', apiKey)
    for (const [k, v] of Object.entries(params)) if (k !== 'api_key') qs.set(k, String(v))
    try {
      return await $fetch<unknown>(`${INTRINIO_BASE_URL}${path}?${qs}`)
    } catch (err: unknown) {
      const e = err as { data?: { message?: string; error?: string }; message?: string }
      throw new Error(e.data?.message || e.data?.error || e.message || 'Intrinio request failed')
    }
  }
  // Default: forward through the stateless Nitro proxy.
  return $fetch<unknown>('/api/connections/intrinio', {
    method: 'POST',
    body: { apiKey, path, params }
  })
}

async function intrinioCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const symbol = (params.symbol || 'AAPL').trim().toUpperCase()
  const plan = intrinioPlanFor(params.interval)
  let rows: Record<string, unknown>[]
  if (plan.kind === 'intervals') {
    const res = (await intrinioFetch(conn.apiKey, `/securities/${symbol}/prices/intervals`, {
      interval_size: plan.size,
      page_size: limit
    })) as { intervals?: Record<string, unknown>[] }
    rows = res.intervals ?? []
  } else {
    const res = (await intrinioFetch(conn.apiKey, `/securities/${symbol}/prices`, {
      frequency: plan.frequency,
      page_size: limit
    })) as { stock_prices?: Record<string, unknown>[] }
    rows = res.stock_prices ?? []
  }
  const candles = rows
    .map(mapIntrinioRow)
    .filter((c): c is Candle => c !== null && c.time > 0)
    // Intrinio returns most-recent-first; charts want ascending time.
    .sort((a, b) => a.time - b.time)
  return limit < candles.length ? candles.slice(-limit) : candles
}

export const intrinio: MarketProvider = {
  id: 'intrinio',
  name: 'Intrinio',
  description: 'US equity and index candles (intraday + EOD) via the Intrinio financial data API.',
  spec: {
    symbolFormat: 'plain ticker for US equities; ETFs by ticker (e.g. AAPL, SPY)',
    symbolExamples: ['AAPL', 'MSFT', 'SPY', 'NVDA'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '1d', '1w', '1M']
  },
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }) {
    // A cheap authenticated read: one daily bar for a known ticker. A bad key
    // returns 401 (surfaced as a thrown message by intrinioFetch / the proxy).
    const res = (await intrinioFetch(apiKey, '/securities/AAPL/prices', {
      frequency: 'daily',
      page_size: 1
    })) as { stock_prices?: unknown[] }
    if (!res || !Array.isArray(res.stock_prices)) {
      throw new Error('Intrinio API key is invalid or lacks access to US equity prices')
    }
    return {}
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Intrinio to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 10000)
    return intrinioCandles(conn, params, limit)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect Intrinio to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await intrinioCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: intrinioPollMs(params.interval),
      onError
    })
  }
}
