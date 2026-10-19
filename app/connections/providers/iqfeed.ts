// IQFeed (DTN) — low-latency historical market data for US equities, futures,
// options and indices. Data-only provider.
//
// IQFeed is "local" in the same sense as Interactive Brokers: the user runs DTN's
// IQConnect client on their own machine, which exposes raw TCP sockets on loopback
// (the Lookup / Historical port, default 9100, is the one we use). The browser
// can't open raw sockets, so every call funnels through the Nitro proxy at
// /api/connections/iqfeed, which reaches the local socket server-side (see
// server/utils/iqfeed.ts). There is no browser-direct path — and no API key: the
// connection stores only the IQConnect host (as `apiKey`) and an optional port.
//
// The Historical protocol is line-oriented CSV. Interval data (HIX) comes back as
// `DateTime,High,Low,Open,Close,TotalVolume,PeriodVolume,NumTrades`; daily/weekly/
// monthly (HDX/HWX/HMX) as `Date,High,Low,Open,Close,PeriodVolume,OpenInterest` —
// note IQFeed's High,Low,Open,Close column order. We request newest-to-oldest so
// MaxDatapoints caps to the most recent bars, then sort ascending for charting.
//
// LIVE updates use IQFeed's streaming interval-bar feed (the "Derivative Data"
// port, default 9400) rather than polling: a `BW` watch on that socket pushes the
// forming bar (`BU`) and each completed bar (`BC`) in real time. The browser can't
// hold that socket, so subscribe() opens an SSE stream to /api/connections/iqfeed/
// stream, which holds the socket server-side and forwards each bar line (see
// server/routes/api/connections/iqfeed/stream.get.ts). NOTE: streaming bars use
// Open,High,Low,Close order — the opposite of the historical HLOC layout. Daily+
// intervals (no streaming bar type) and any stream failure fall back to polling.

import type { Candle, DataParams } from '~/connections/contract'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection } from './lib/types'

const DEFAULT_HOST = '127.0.0.1'
const DEFAULT_PORT = 9100
/** IQFeed's streaming interval-bar ("Derivative Data") port. */
const DERIV_PORT = 9400

/** Nexow intraday interval -> IQFeed bar size in seconds (for the HIX command). */
export const INTERVAL_SECONDS: Record<string, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14400
}

/** A built Historical request: the wire command plus whether its rows use the
 *  daily column layout (one volume + open interest) vs the interval layout. */
interface IqfeedCommand {
  command: string
  daily: boolean
}

/** Map a data request to an IQFeed Historical command. Daily/weekly/monthly use
 *  the HDX/HWX/HMX verbs; everything intraday uses HIX with a seconds interval.
 *  DataDirection `0` = newest→oldest, so MaxDatapoints yields the most recent N. */
export function buildCommand(params: DataParams, limit: number, requestId: string): IqfeedCommand {
  const symbol = (params.symbol || 'AAPL').trim().toUpperCase()
  const interval = (params.interval || '1d').trim()
  if (interval === '1d') return { command: `HDX,${symbol},${limit},0,${requestId},`, daily: true }
  if (interval === '1w') return { command: `HWX,${symbol},${limit},0,${requestId},`, daily: true }
  if (interval === '1M') return { command: `HMX,${symbol},${limit},0,${requestId},`, daily: true }
  const secs = INTERVAL_SECONDS[interval] ?? 3600
  return { command: `HIX,${symbol},${secs},${limit},0,${requestId},`, daily: false }
}

/** Parse an IQFeed timestamp ("YYYY-MM-DD HH:MM:SS" or "YYYY-MM-DD") to unix
 *  seconds. IQFeed sends bare Eastern-time stamps; we read them as UTC so the
 *  result is deterministic across server locales (the same pragmatic choice the
 *  Alpha Vantage adapter makes for its tz-less intraday stamps). */
export function parseIqTime(s: string): number {
  const t = (s || '').trim()
  if (!t) return NaN
  const iso = t.includes(' ') ? `${t.replace(' ', 'T')}Z` : `${t}T00:00:00Z`
  return Math.floor(Date.parse(iso) / 1000)
}

/** Turn IQFeed CSV rows into ascending-time candles. */
export function parseRows(rows: string[], daily: boolean): Candle[] {
  return rows
    .map((row) => {
      const f = row.split(',')
      // Both layouts share [date/time, High, Low, Open, Close, …]; volume is the
      // period volume — field 5 (daily) or field 6 (interval's per-bar volume).
      return toCandle({
        time: parseIqTime(f[0] ?? ''),
        high: f[1],
        low: f[2],
        open: f[3],
        close: f[4],
        volume: daily ? f[5] : f[6]
      })
    })
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

/** Live data refreshes far faster intraday than for daily+ bars; poll to match. */
function iqfeedPollMs(interval?: string): number {
  const i = (interval || '1d').trim()
  if (INTERVAL_SECONDS[i] && INTERVAL_SECONDS[i]! <= 300) return 5_000
  if (INTERVAL_SECONDS[i]) return 15_000
  return 60_000
}

/** The IQConnect endpoint a connection points at (host stored as `apiKey`). */
function endpoint(conn: ProviderConnection): { host: string; port: number } {
  return {
    host: (conn.apiKey || DEFAULT_HOST).trim() || DEFAULT_HOST,
    port: Number(conn.meta?.port) || DEFAULT_PORT
  }
}

/** Run one Historical command through the Nitro proxy to the local IQConnect
 *  Lookup port. Resolves to the data rows (CSV, request-id already stripped). */
async function iqfeedFetch(opts: {
  host: string
  port: number
  command: string
  requestId: string
}): Promise<string[]> {
  const res = (await $fetch<unknown>('/api/connections/iqfeed', { method: 'POST', body: opts })) as { rows?: string[] }
  return res.rows ?? []
}

async function iqfeedCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const { host, port } = endpoint(conn)
  const requestId = 'NEXOW'
  const { command, daily } = buildCommand(params, limit, requestId)
  const rows = await iqfeedFetch({ host, port, command, requestId })
  const candles = parseRows(rows, daily)
  return limit < candles.length ? candles.slice(-limit) : candles
}

// --- Live streaming (interval-bar watch) -----------------------------------

/** Build a `BW` streaming interval-bar watch command (no CR/LF — the server adds
 *  it). Fields per the IQFeed protocol:
 *    BW,Symbol,Interval,BeginDateTime,MaxDays,MaxDatapoints,BeginFilter,
 *       EndFilter,RequestID,IntervalType,Reserved,UpdateInterval
 *  We backfill one bar (so a forming bar appears immediately), watch in seconds,
 *  and refresh the current bar once a second. */
export function buildBarWatchCommand(symbol: string, intervalSeconds: number, requestId: string): string {
  const sym = (symbol || 'AAPL').trim().toUpperCase()
  return `BW,${sym},${intervalSeconds},,,1,,,${requestId},s,,1`
}

/** A parsed streaming bar message. */
export interface ParsedBar {
  /** 'H' history (backfill), 'C' completed bar, 'U' updated (forming) bar. */
  barType: 'H' | 'C' | 'U'
  candle: Candle
}

/** Parse one streaming line from the bar socket. Bar messages are
 *  `[ReqID,]B{H,C,U},Symbol,DateTime,Open,High,Low,Close,TotalVol,PeriodVol,Trades`
 *  — Open,High,Low,Close order (the opposite of the historical HLOC layout) and
 *  the per-bar volume is PeriodVol. `n,SYMBOL` signals an invalid symbol; anything
 *  else (system `S,` lines, blanks) returns null. */
export function parseBarLine(line: string): ParsedBar | { invalid: string } | null {
  const f = line.split(',')
  if (f[0] === 'n') return { invalid: f[1] ?? '' }
  // Bar lines carry the `B{H,C,U}` tag at field 0 (no request id) or field 1.
  const tagIdx = /^B[HCU]$/.test(f[0] ?? '') ? 0 : /^B[HCU]$/.test(f[1] ?? '') ? 1 : -1
  if (tagIdx === -1) return null
  const barType = f[tagIdx]![1] as 'H' | 'C' | 'U'
  const candle = toCandle({
    time: parseIqTime(f[tagIdx + 2] ?? ''),
    open: f[tagIdx + 3],
    high: f[tagIdx + 4],
    low: f[tagIdx + 5],
    close: f[tagIdx + 6],
    volume: f[tagIdx + 8]
  })
  if (!candle || candle.time <= 0) return null
  return { barType, candle }
}

/** Subscribe to live candles via the server-bridged streaming bar socket, with a
 *  graceful poll fallback. Only intraday intervals have a streaming bar type, so
 *  daily+ (and any stream failure) poll instead. */
function streamSubscribe(
  params: DataParams,
  conn: ProviderConnection,
  cb: (c: Candle) => void,
  onError?: (message: string) => void
): () => void {
  const secs = INTERVAL_SECONDS[(params.interval || '1h').trim()]
  const startPoll = () =>
    pollingSubscribe<Candle>({
      fetchLast: async () => (await iqfeedCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: iqfeedPollMs(params.interval),
      onError
    })

  // Daily/weekly/monthly have no streaming interval bar — poll them.
  if (!secs) return startPoll()

  const { host } = endpoint(conn)
  const port = Number(conn.meta?.streamPort) || DERIV_PORT
  const command = buildBarWatchCommand(params.symbol, secs, 'NEXOWBAR')
  const qs = new URLSearchParams({ host, port: String(port), command })

  let stopped = false
  let es: EventSource | null = null
  let stopPoll: (() => void) | null = null
  const fallBackToPolling = () => {
    if (stopped || stopPoll) return
    es?.close()
    es = null
    stopPoll = startPoll()
  }

  try {
    es = new EventSource(`/api/connections/iqfeed/stream?${qs}`)
  } catch {
    fallBackToPolling()
    return () => {
      stopped = true
      stopPoll?.()
    }
  }

  es.onmessage = (ev: MessageEvent) => {
    if (stopped) return
    const parsed = parseBarLine(String(ev.data))
    if (!parsed) return
    if ('invalid' in parsed) {
      onError?.(`IQFeed has no data for ${parsed.invalid || params.symbol}`)
      es?.close()
      stopped = true
      return
    }
    cb(parsed.candle)
  }
  es.addEventListener('iqerror', () => {
    // A server-side socket failure (e.g. the streaming bar port is unavailable
    // while history still works) — degrade to polling rather than going dark.
    fallBackToPolling()
  })
  es.onerror = () => {
    // A CLOSED stream means the route is unavailable or won't recover — degrade to
    // polling. A CONNECTING state is a transient drop; EventSource auto-reconnects
    // and the server re-establishes the watch, so leave it alone.
    if (!stopped && es?.readyState === EventSource.CLOSED) fallBackToPolling()
  }

  return () => {
    stopped = true
    es?.close()
    stopPoll?.()
  }
}

export const iqfeed: MarketProvider = {
  id: 'iqfeed',
  name: 'IQFeed (DTN)',
  description:
    'Low-latency historical candles for US equities, futures, options and indices via the local IQConnect client.',
  spec: {
    symbolFormat:
      'plain ticker for US equities/ETFs (AAPL); IQFeed codes for futures (@ES#, @NQ#) and indices per DTN symbology',
    symbolExamples: ['AAPL', 'MSFT', 'SPY', '@ES#'],
    intervals: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']
  },
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const host = (apiKey || DEFAULT_HOST).trim() || DEFAULT_HOST
    const port = Number(meta.port) || DEFAULT_PORT
    // A cheap proof the client is up + logged in: one daily AAPL bar. Reaching
    // !ENDMSG! (data or not) means the socket and the IQFeed session are alive;
    // a dead client surfaces as a thrown connection error from the proxy.
    await iqfeedFetch({ host, port, command: 'HDX,AAPL,1,0,NEXOWVAL,', requestId: 'NEXOWVAL' })
    return {}
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect IQFeed to use this data')
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 5000)
    return iqfeedCandles(conn, params, limit)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect IQFeed to use this data')
    return streamSubscribe(params, conn, cb, onError)
  }
}
