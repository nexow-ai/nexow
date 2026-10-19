// Databento — historical market data (equities, futures, options, and more, one
// dataset per source feed) via the Databento HTTP API at hist.databento.com.
// Data-only provider, PROXY-ONLY at /api/connections/databento: auth is HTTP
// Basic with the API key as the username, and a browser-built Authorization
// header is exactly the credential-in-JS shape the browser-direct experiment
// excludes (Databento also serves no Access-Control-Allow-Origin — probed
// 2026-07-28 — so a direct call could never be read anyway).
//
// Two wire shapes are unusual here. (1) `timeseries.get_range` answers JSON
// LINES — one record per line, not a JSON document — so the transport moves RAW
// TEXT and parseDatabentoJsonl splits it. (2) Prices are fixed-precision int64s
// scaled by 1e-9, serialized as STRINGS in the JSON encoding, with INT64_MAX as
// the "no price" sentinel; databentoPx owns that decode.
//
// Addressing: a bare symbol reads from the default XNAS.ITCH (Nasdaq) dataset;
// `DATASET:SYMBOL` picks any other dataset (GLBX.MDP3:ESZ6 for CME futures).
// The hist API is usage-BILLED per record and trails the live feed (most
// datasets publish minutes to a day behind), so `limit` is clamped tighter than
// other venues, history requests never over-fetch past the lookback window, and
// an out-of-availability window is treated as "no data yet", not an error.

import type { Candle, DataParams } from '~/connections/contract'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection } from './lib/types'

/** Nexow interval -> Databento OHLCV schema. `spanMs` is one bar's nominal
 *  duration, used only to size the history lookback window. */
interface DatabentoPlan {
  schema: 'ohlcv-1m' | 'ohlcv-1h' | 'ohlcv-1d'
  spanMs: number
}

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const PLANS: Record<string, DatabentoPlan> = {
  '1m': { schema: 'ohlcv-1m', spanMs: MIN },
  '1h': { schema: 'ohlcv-1h', spanMs: HOUR },
  '1d': { schema: 'ohlcv-1d', spanMs: DAY }
}

export function databentoPlanFor(interval?: string): DatabentoPlan {
  return PLANS[(interval || '1d').trim()] ?? PLANS['1d']!
}

/** Intraday bars refresh more often than daily; poll accordingly. (The hist API
 *  trails the live feed, so a poll only surfaces a bar once the dataset's
 *  available end has advanced past it.) */
export function databentoPollMs(interval?: string): number {
  return databentoPlanFor(interval).schema === 'ohlcv-1d' ? 60_000 : 30_000
}

const DEFAULT_DATASET = 'XNAS.ITCH'

/** Split `DATASET:SYMBOL` addressing; a bare symbol rides the default Nasdaq
 *  (XNAS.ITCH) dataset. */
export function databentoSymbolFor(raw: string): { dataset: string; symbol: string } {
  const s = (raw || '').trim()
  const idx = s.indexOf(':')
  if (idx > 0) {
    return { dataset: s.slice(0, idx).trim().toUpperCase(), symbol: s.slice(idx + 1).trim().toUpperCase() }
  }
  return { dataset: DEFAULT_DATASET, symbol: (s || 'AAPL').toUpperCase() }
}

/** Parse a JSON-lines body into records, skipping blank and torn lines (a
 *  truncated stream's final line must not sink the whole read). */
export function parseDatabentoJsonl(text: string): unknown[] {
  const out: unknown[] = []
  for (const line of text.split('\n')) {
    const s = line.trim()
    if (!s) continue
    try {
      out.push(JSON.parse(s))
    } catch {
      // torn line — skip
    }
  }
  return out
}

/** Databento prices are fixed-precision int64s scaled by 1e-9, serialized as
 *  strings in the JSON encoding, with INT64_MAX meaning "no price". */
const PX_SCALE = 1e-9
const PX_UNDEF = '9223372036854775807'

export function databentoPx(v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined
  const s = String(v)
  if (s === PX_UNDEF) return undefined
  const n = Number(s)
  return Number.isFinite(n) ? n * PX_SCALE : undefined
}

/** One ohlcv record: `hd.ts_event` is the bar-open time in NANOSECONDS (as a
 *  string); prices are 1e-9-scaled int64 strings; volume is a plain count. */
interface DatabentoOhlcvRecord {
  hd?: { ts_event?: string | number }
  open?: string | number
  high?: string | number
  low?: string | number
  close?: string | number
  volume?: string | number
}

/** Map parsed ohlcv records to Candles: decode the 1e-9 price scale, floor the
 *  nanosecond timestamps to unix seconds, drop non-finite rows, sort ascending.
 *  Pure + exported for unit tests; the network read lives in the proxy. */
export function mapDatabentoBars(records: unknown[]): Candle[] {
  return records
    .map((r) => {
      const rec = (r ?? {}) as DatabentoOhlcvRecord
      const ns = Number(rec.hd?.ts_event)
      return toCandle({
        time: Number.isFinite(ns) && ns > 0 ? Math.floor(ns / 1e9) : NaN,
        open: databentoPx(rec.open),
        high: databentoPx(rec.high),
        low: databentoPx(rec.low),
        close: databentoPx(rec.close),
        volume: rec.volume
      })
    })
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

function errStatus(err: unknown): number | undefined {
  const e = err as { statusCode?: number; status?: number; response?: { status?: number } }
  return e.statusCode ?? e.status ?? e.response?.status
}

/** Reach Databento through the stateless Nitro proxy (which holds the Basic-auth
 *  header). Returns the RAW response text — get_range bodies are JSON lines, so
 *  parsing belongs to the caller. */
async function databentoFetch(
  apiKey: string,
  path: string,
  params: Record<string, string | number> = {}
): Promise<string> {
  return $fetch<string>('/api/connections/databento', {
    method: 'POST',
    body: { apiKey, path, params },
    responseType: 'text'
  })
}

async function databentoCandles(conn: ProviderConnection, params: DataParams, limit: number): Promise<Candle[]> {
  const { dataset, symbol } = databentoSymbolFor(params.symbol || 'AAPL')
  const plan = databentoPlanFor(params.interval)
  const end = Date.now()
  // Lookback sized like the other venues (weekends/holidays/market hours), but
  // WITHOUT get_range's `limit` param: that truncates from the START of the
  // range, which would pin the read to the oldest bars instead of the newest.
  // `end` is omitted so the venue serves up to its available end — a hist
  // dataset's end trails now, and overshooting it is an error, not a clamp.
  const start = end - plan.spanMs * limit * 5
  let text: string
  try {
    text = await databentoFetch(conn.apiKey, '/v0/timeseries.get_range', {
      dataset,
      schema: plan.schema,
      symbols: symbol,
      start: new Date(start).toISOString(),
      encoding: 'json'
    })
  } catch (err) {
    // 422 = the window falls outside the dataset's available range (e.g. a tight
    // poll window while the feed lags). That's "no data yet", not a failure.
    if (errStatus(err) === 422) return []
    throw err
  }
  const candles = mapDatabentoBars(parseDatabentoJsonl(text))
  return limit < candles.length ? candles.slice(-limit) : candles
}

export const databento: MarketProvider = {
  id: 'databento',
  name: 'Databento',
  description: 'Historical equity, futures, and options candles from exchange feeds via the Databento timeseries API.',
  spec: {
    symbolFormat: 'raw venue symbol, optionally prefixed by dataset — DATASET:SYMBOL (defaults to XNAS.ITCH; CME futures via GLBX.MDP3)',
    symbolExamples: ['AAPL', 'XNAS.ITCH:MSFT', 'GLBX.MDP3:ESZ6', 'DBEQ.BASIC:TSLA'],
    intervals: ['1m', '1h', '1d']
  },
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }) {
    // The cheapest authenticated read Databento has: the dataset listing (a
    // metadata call, not billed as data usage). A bad key gets HTTP 401.
    let text: string
    try {
      text = await databentoFetch(apiKey, '/v0/metadata.list_datasets', {})
    } catch (err) {
      const status = errStatus(err)
      if (status === 401 || status === 403) {
        throw new Error('Databento rejected this API key — keys start with "db-" and need historical data access')
      }
      throw err
    }
    let datasets: unknown = null
    try {
      datasets = JSON.parse(text)
    } catch {
      // fall through to the shape check below
    }
    if (!Array.isArray(datasets) || datasets.length === 0) {
      throw new Error('Databento answered without any datasets — check the API key’s entitlements')
    }
    return {}
  },
  async fetchHistory(params, conn) {
    if (!conn) throw new Error('Connect Databento to use this data')
    // Tighter cap than other venues — every record returned is billed usage.
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 2000)
    return databentoCandles(conn, params, limit)
  },
  subscribe(params, conn, cb, onError) {
    if (!conn) throw new Error('Connect Databento to use this data')
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await databentoCandles(conn, params, 2)).at(-1),
      onValue: cb,
      baseMs: databentoPollMs(params.interval),
      onError
    })
  }
}
