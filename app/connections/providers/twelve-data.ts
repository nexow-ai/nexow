// Twelve Data — multi-asset market data (stocks, ETFs, indices, forex, crypto)
// via the Twelve Data /time_series API. Data-only provider routed through the
// Nitro proxy at /api/connections/twelve-data by default.
//
// Browser-direct is the same flag-gated experiment as Alpha Vantage / Polygon
// (docs/browser-direct-connectors.md), and the simple case: Twelve Data serves
// `ACAO: *` on both preflight and actual responses (verified 2026-07-28) and
// every call is a plain GET with the key as an `apikey` query param and NO custom
// headers — a "simple" CORS request with no preflight. The venue has no
// DIRECT_FLAG_KEYS entry yet, so the flag is read through a local literal that
// MUST equal directFlagStorageKey('td') once the registry merge adds the key.
//
// Two Twelve Data quirks the adapter owns: failures arrive EMBEDDED as
// `{ code, message, status: 'error' }` JSON with HTTP 200 (like Alpha Vantage's
// notes — tdCheckError), and `datetime` strings are zone-less exchange-local time
// by default, so every request pins `timezone=UTC` and parseTdDatetime never
// guesses a zone.

import type { Candle, DataParams } from '~/connections/contract'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection } from './lib/types'

const TD_BASE_URL = 'https://api.twelvedata.com'

/** Nexow interval -> Twelve Data `interval` string. `intraday` picks the poll
 *  cadence; no lookback math is needed because /time_series takes `outputsize`
 *  (a bar COUNT ending at the most recent bar) directly. */
interface TdPlan {
  interval: string
  intraday: boolean
}

const PLANS: Record<string, TdPlan> = {
  '1m': { interval: '1min', intraday: true },
  '5m': { interval: '5min', intraday: true },
  '15m': { interval: '15min', intraday: true },
  '30m': { interval: '30min', intraday: true },
  '1h': { interval: '1h', intraday: true },
  '4h': { interval: '4h', intraday: true },
  '1d': { interval: '1day', intraday: false },
  '1w': { interval: '1week', intraday: false },
  '1M': { interval: '1month', intraday: false }
}

export function tdPlanFor(interval?: string): TdPlan {
  return PLANS[(interval || '1d').trim()] ?? PLANS['1d']!
}

/** Longer intraday cadence than most venues — the free tier is credit-metered
 *  per minute, and every poll spends a credit. */
export function tdPollMs(interval?: string): number {
  return tdPlanFor(interval).intraday ? 30_000 : 60_000
}

/** Detect Twelve Data's embedded `{ code, message, status: 'error' }` failures
 *  (bad key, bad symbol, out of credits) that arrive with HTTP 200. */
export function tdCheckError(res: unknown): void {
  const r = res as { status?: unknown; message?: unknown } | null | undefined
  if (r && r.status === 'error') {
    throw new Error(String(r.message || 'Twelve Data request failed'))
  }
}

/** Parse a Twelve Data `datetime` to unix seconds. With `timezone=UTC` requested
 *  the values are UTC but zone-less (`2026-07-28` daily, `2026-07-28 15:30:00`
 *  intraday); normalize so they're never reinterpreted as local time. Date-only
 *  strings already parse as UTC midnight, so the 'Z' is only appended when a time
 *  part is present. NaN when unparseable. */
export function parseTdDatetime(raw: unknown): number {
  if (typeof raw !== 'string') return NaN
  const s = raw.trim().replace(' ', 'T')
  const zoned = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)
  const iso = zoned || !s.includes('T') ? s : `${s}Z`
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : NaN
}

/** One /time_series row: OHLCV as decimal STRINGS. Forex rows carry no volume —
 *  toCandle defaults it to 0. */
interface TdValue {
  datetime?: string
  open?: string
  high?: string
  low?: string
  close?: string
  volume?: string
}

/** Map a Twelve Data `values[]` array to Candles: drop non-finite rows and sort
 *  ascending by time (Twelve Data returns most-recent-first). Pure + exported for
 *  unit tests; the network read lives in the proxy / tdFetch. */
export function mapTdValues(values: TdValue[] | undefined): Candle[] {
  return (values ?? [])
    .map((v) =>
      toCandle({
        time: parseTdDatetime(v.datetime),
        open: v.open,
        high: v.high,
        low: v.low,
        close: v.close,
        volume: v.volume
      })
    )
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

/** The flag-gated browser-direct switch. Twelve Data isn't in DIRECT_FLAG_KEYS
 *  yet, so this reads the exact `nexow:<key>-direct` localStorage slot that
 *  directFlagStorageKey('td') will resolve once the key is registered — keeping
 *  the UI toggle a one-line registry change away. */
function tdDirectEnabled(): boolean {
  if (!import.meta.client) return false
  try {
    return localStorage.getItem('nexow:td-direct') === '1'
  } catch {
    return false
  }
}

/** Reach Twelve Data either browser-direct (flag on) or via the Nitro proxy
 *  (default). Both modes resolve to the SAME Twelve Data JSON, so callers stay
 *  unchanged. `path` is a Twelve Data REST path like `/time_series`. */
async function tdFetch(
  apiKey: string,
  path: string,
  params: Record<string, string | number> = {}
): Promise<unknown> {
  if (tdDirectEnabled()) {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (k !== 'apikey') qs.set(k, String(v))
    }
    qs.set('apikey', apiKey)
    return $fetch(`${TD_BASE_URL}${path}?${qs}`)
  }
  // Default: forward through the stateless Nitro proxy.
  return $fetch('/api/connections/twelve-data', {
    method: 'POST',
    body: { apiKey, path, params }
  })
}

async function tdCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const plan = tdPlanFor(params.interval)
  const res = await tdFetch(conn.apiKey, '/time_series', {
    symbol: (params.symbol || 'AAPL').trim().toUpperCase(),
    interval: plan.interval,
    outputsize: limit,
    timezone: 'UTC'
  })
  tdCheckError(res)
  const candles = mapTdValues((res as { values?: TdValue[] } | null)?.values)
  return limit < candles.length ? candles.slice(-limit) : candles
}

export const twelveData: MarketProvider = {
  id: 'twelve_data',
  name: 'Twelve Data',
  description: 'Stock, ETF, index, forex, and crypto candles via the Twelve Data time series API.',
  spec: {
    symbolFormat: 'plain ticker for stocks/ETFs/indices (AAPL); BASE/QUOTE slash pairs for forex and crypto (EUR/USD, BTC/USD)',
    symbolExamples: ['AAPL', 'MSFT', 'EUR/USD', 'BTC/USD'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']
  },
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }) {
    // A cheap authenticated read: one daily bar for a known ticker. Twelve Data
    // answers a bad key with HTTP 200 + an embedded { status: 'error' } body, so
    // the checks below do the rejecting — a short message for auth codes, the
    // venue's own wording for everything else (credits, plan limits).
    const res = await tdFetch(apiKey, '/time_series', { symbol: 'AAPL', interval: '1day', outputsize: 1 })
    const r = res as { status?: unknown; code?: unknown } | null
    if (r?.status === 'error' && (r.code === 401 || r.code === 403)) {
      throw new Error('Twelve Data rejected this API key — check the key and try again')
    }
    tdCheckError(res)
    if (!Array.isArray((res as { values?: unknown } | null)?.values)) {
      throw new Error('Twelve Data API key is invalid or out of credits — try again shortly')
    }
    return {}
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Twelve Data to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 5000)
    return tdCandles(conn, params, limit)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect Twelve Data to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await tdCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: tdPollMs(params.interval),
      onError
    })
  }
}
