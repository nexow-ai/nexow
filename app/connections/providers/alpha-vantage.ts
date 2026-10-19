// Alpha Vantage — multi-asset market data (stocks, forex, crypto, commodities).
// Data-only provider routed through the Nitro proxy at /api/connections/alpha-vantage
// by default.
//
// Browser-direct is the same flag-gated experiment as OANDA/Alpaca (see ./direct
// and connectionDirectEnabled / nexow:av-direct), and the simplest case: AV serves
// `ACAO: *` and the call is a plain GET with the key as a query param and NO
// custom headers, so it's a "simple" request with no CORS preflight at all.

import type { Candle, DataParams } from '~/connections/contract'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import { connectionDirectEnabled } from './lib/direct'
import type { MarketProvider, ProviderConnection } from './lib/types'

/** Nexow interval -> { avFunction, avInterval }. Intraday uses TIME_SERIES_INTRADAY
 *  with an interval param; daily+ use their own function with no interval param. */
function avFunctionForInterval(interval?: string): { fn: string; interval?: string } {
  const i = (interval || '1d').trim()
  const intraday: Record<string, string> = {
    '1m': '1min', '5m': '5min', '15m': '15min', '30m': '30min', '1h': '60min'
  }
  if (intraday[i]) return { fn: 'TIME_SERIES_INTRADAY', interval: intraday[i] }
  if (i === '1w') return { fn: 'TIME_SERIES_WEEKLY' }
  if (i === '1M') return { fn: 'TIME_SERIES_MONTHLY' }
  return { fn: 'TIME_SERIES_DAILY' }
}

/** Longer poll cadence than other providers — AV free tier is very rate-limited. */
function avPollMs(interval?: string): number {
  const { fn } = avFunctionForInterval(interval)
  if (fn === 'TIME_SERIES_INTRADAY') return 30_000
  return 60_000
}

/** The top-level key AV nests the time series under varies by function/interval. */
function avTimeSeriesKey(fn: string, interval?: string): string {
  if (fn === 'TIME_SERIES_INTRADAY') return `Time Series (${interval})`
  if (fn === 'TIME_SERIES_DAILY') return 'Time Series (Daily)'
  if (fn === 'TIME_SERIES_WEEKLY') return 'Weekly Time Series'
  if (fn === 'TIME_SERIES_MONTHLY') return 'Monthly Time Series'
  return 'Time Series (Daily)'
}

interface AvOhlcv {
  '1. open': string
  '2. high': string
  '3. low': string
  '4. close': string
  '5. volume'?: string
}

/** Parse Alpha Vantage's date-keyed { "1. open": "...", ... } into Candle[]. */
function mapAvCandles(series: Record<string, AvOhlcv> | undefined): Candle[] {
  if (!series) return []
  return Object.entries(series)
    .map(([dateStr, bar]) =>
      toCandle({
        time: Math.floor(Date.parse(dateStr) / 1000),
        open: bar['1. open'],
        high: bar['2. high'],
        low: bar['3. low'],
        close: bar['4. close'],
        volume: bar['5. volume']
      })
    )
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

const AV_BASE_URL = 'https://www.alphavantage.co/query'

/** Reach Alpha Vantage either browser-direct (flag on) or via the Nitro proxy
 *  (default). Both modes resolve to the SAME AV JSON, so callers stay unchanged. */
async function avFetch(apiKey: string, fn: string, params: Record<string, string | number>): Promise<unknown> {
  if (connectionDirectEnabled('av')) {
    // The proxy's allow-list of function names is a server-side guard; here the
    // function only ever comes from our own code, not user input. The proxy's
    // User-Agent header is a browser-forbidden header we neither can nor need.
    const qs = new URLSearchParams()
    qs.set('function', fn.trim().toUpperCase())
    qs.set('apikey', apiKey)
    for (const [k, v] of Object.entries(params)) {
      if (k !== 'function' && k !== 'apikey') qs.set(k, String(v))
    }
    return $fetch<unknown>(`${AV_BASE_URL}?${qs}`)
  }
  // Default: forward through the stateless Nitro proxy.
  return $fetch<unknown>('/api/connections/alpha-vantage', {
    method: 'POST',
    body: { apiKey, function: fn, params }
  })
}

/** Read from Alpha Vantage. */
async function avProxy(
  conn: ProviderConnection,
  fn: string,
  params: Record<string, string | number>
): Promise<unknown> {
  return avFetch(conn.apiKey, fn, params)
}

/** Detect AV rate-limit / error messages embedded in the JSON response. */
function avCheckError(res: Record<string, unknown>): void {
  const note = res['Note'] || res['Information']
  if (note) throw new Error(String(note))
  const errMsg = res['Error Message']
  if (errMsg) throw new Error(String(errMsg))
}

/** Whether an Alpha Vantage note is the "that's a premium feature" refusal
 *  (rather than a rate limit). AV answers HTTP 200 with an `Information` note
 *  in both cases, so the wording is the only signal. */
export function avIsPremiumNote(message: string): boolean {
  return /premium/i.test(message)
}

async function avCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const { fn, interval: avInterval } = avFunctionForInterval(params.interval)
  const symbol = (params.symbol || 'IBM').trim().toUpperCase()
  const seriesKey = avTimeSeriesKey(fn, avInterval)

  const request = async (outputsize: 'full' | 'compact'): Promise<Candle[]> => {
    const reqParams: Record<string, string | number> = { symbol, outputsize }
    if (avInterval) reqParams.interval = avInterval
    const res = (await avProxy(conn, fn, reqParams)) as Record<string, unknown>
    avCheckError(res)
    return mapAvCandles(res[seriesKey] as Record<string, AvOhlcv> | undefined)
  }

  // `full` is a PREMIUM-only output size on Alpha Vantage. `limit` defaults to
  // 300, so the plainest possible call — history() with no limit — asked for
  // `full`, got AV's premium note, threw, and drew an EMPTY chart for every
  // free-key user on their first widget. Fall back to `compact` (the most
  // recent 100 bars) instead: fewer bars than asked for, but real ones.
  const wantsFull = limit > 100
  let candles: Candle[]
  if (!wantsFull) {
    candles = await request('compact')
  } else {
    try {
      candles = await request('full')
    } catch (err) {
      if (!avIsPremiumNote(err instanceof Error ? err.message : String(err))) throw err
      candles = await request('compact')
    }
  }
  return limit < candles.length ? candles.slice(-limit) : candles
}

export const alphaVantage: MarketProvider = {
  id: 'alpha_vantage',
  name: 'Alpha Vantage',
  description: 'Stocks, forex, crypto, and commodity candles via the Alpha Vantage API.',
  spec: {
    symbolFormat: 'plain ticker for US stocks; exchange suffix for international (e.g. TSCO.LON)',
    symbolExamples: ['AAPL', 'MSFT', 'TSCO.LON', 'SHOP.TRT'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '1d', '1w', '1M']
  },
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }) {
    const res = (await avFetch(apiKey, 'GLOBAL_QUOTE', { symbol: 'IBM' })) as Record<string, unknown>
    avCheckError(res)
    const quote = res['Global Quote'] as Record<string, string> | undefined
    if (!quote || !quote['01. symbol']) {
      throw new Error('Alpha Vantage API key is invalid or rate-limited — try again shortly')
    }
    return {}
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Alpha Vantage to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 5000)
    return avCandles(conn, params, limit)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect Alpha Vantage to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await avCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: avPollMs(params.interval),
      onError
    })
  }
}
