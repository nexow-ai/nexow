// IQFeed (DTN) — low-latency historical market data for US equities, futures,
// options and indices. Data-only provider.
//
// IQFeed is "local" in the same sense as Interactive Brokers: the user runs DTN's
// IQConnect client on their own machine, which exposes raw TCP sockets on loopback
// (the Lookup / Historical port, default 9100, is the one we use). The browser
// can't open raw sockets, so every call funnels through the Nitro proxy at
// /api/connectors/iqfeed, which reaches the local socket server-side (see
// server/utils/iqfeed.ts). There is no browser-direct path — and no API key: the
// connection stores only the IQConnect host (as `apiKey`) and an optional port.
//
// The Historical protocol is line-oriented CSV. Interval data (HIX) comes back as
// `DateTime,High,Low,Open,Close,TotalVolume,PeriodVolume,NumTrades`; daily/weekly/
// monthly (HDX/HWX/HMX) as `Date,High,Low,Open,Close,PeriodVolume,OpenInterest` —
// note IQFeed's High,Low,Open,Close column order. We request newest-to-oldest so
// MaxDatapoints caps to the most recent bars, then sort ascending for charting.

import type { Candle, DataParams } from '~/connectors/contract'
import { toCandle } from '~/connectors/candles'
import { pollingSubscribe } from '~/connectors/providers/lib/poll'
import type { MarketProvider, ProviderConnection } from './lib/types'

const DEFAULT_HOST = '127.0.0.1'
const DEFAULT_PORT = 9100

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
  const res = (await $fetch('/api/connectors/iqfeed', { method: 'POST', body: opts })) as { rows?: string[] }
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
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await iqfeedCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: iqfeedPollMs(params.interval),
      onError
    })
  }
}
