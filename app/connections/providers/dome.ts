// Dome — keyed prediction-market data aggregator (docs.domeapi.io) over
// Polymarket + Kalshi. One REST base (api.domeapi.io/v1), auth via an
// `x-api-key` header (probed live 2026-07-29: keyless → 403 "Authentication
// required", a wrong key → 401 — so the header IS the auth surface).
//
// Routed through the Nitro proxy at /api/connections/dome by DEFAULT (the
// alpha-vantage pattern): the key transits our server per request, never
// persisted. No browser-direct flag is recommended yet — Dome's error responses
// carry `Access-Control-Allow-Origin: *`, but CORS on an AUTHENTICATED success
// can't be proven without a live key, and an unproven direct path is how keys
// get stranded (docs/browser-direct-connectors.md).
//
// What it serves here:
//   - Polymarket CANDLESTICKS (/polymarket/candlesticks/{condition_id}) — real
//     bars per outcome token at 1m/1h/1d, each with volume. The upstream caps
//     the window per granularity (1m→1 week, 1h→1 month, 1d→1 year), so
//     lookbacks clamp to those.
//   - Kalshi MARKET PRICE (/kalshi/market-price/{ticker}) — the live yes-side
//     price, polled into flat candles (Dome has no Kalshi candlestick history;
//     for real Kalshi bars use the kalshi connector, which needs no key).
// Prices are dollars 0–1 (implied probability, the polymarket shape).
//
// NO TRADING through this connector. Dome's order-router places REAL Polymarket
// orders, but linking it requires an on-chain wallet signature — the
// key-downgrade this codebase refuses (polymarket precedent). Data-only.

import type { Candle, DataParams } from '~/connections/contract'
import { num, numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ProviderConnection, ValidateResult } from './lib/types'

// Dome candlestick granularities, in MINUTES, with the upstream's max lookback
// window (SECONDS) per granularity — requests beyond it 400.
const GRANULARITIES: Record<string, { minutes: number; maxWindowSec: number }> = {
  '1m': { minutes: 1, maxWindowSec: 7 * 86400 },
  '1h': { minutes: 60, maxWindowSec: 30 * 86400 },
  '1d': { minutes: 1440, maxWindowSec: 365 * 86400 }
}

export const DOME_INTERVALS = Object.keys(GRANULARITIES)

/** Resolve an interval to Dome's granularity, snapping unsupported ones to the
 *  nearest supported bucket (the kalshi adapter's model — same venue family). */
export function domeGranularity(interval?: string): { minutes: number; maxWindowSec: number } {
  const key = (interval || '1h').trim()
  if (GRANULARITIES[key]) return GRANULARITIES[key]
  const m = key.match(/^(\d+)\s*([mhdw])$/i)
  const mins = m ? Number(m[1]) * ({ m: 1, h: 60, d: 1440, w: 10080 } as Record<string, number>)[m[2]!.toLowerCase()]! : 60
  if (mins <= 1) return GRANULARITIES['1m']!
  if (mins >= 1440) return GRANULARITIES['1d']!
  return GRANULARITIES['1h']!
}

export interface DomeSymbol {
  /** 'polymarket' (candlesticks) or 'kalshi' (live market price only). */
  platform: 'polymarket' | 'kalshi'
  /** Polymarket: a 0x condition id, or a market slug needing resolution. */
  conditionId?: string
  slug?: string
  /** Polymarket outcome selector: a side label ('Yes'/'No'/team) or '#index'. */
  outcome?: string
  /** Kalshi: the market ticker. */
  ticker?: string
}

/** Parse a Dome symbol. Forms: a 0x condition id or Polymarket market slug
 *  (optional ':outcome' / '#index' selector, an explicit 'polymarket:' prefix is
 *  tolerated), or 'kalshi:TICKER' for a Kalshi market. Pure — no network. */
export function parseDomeSymbol(symbol: string): DomeSymbol {
  let raw = (symbol || '').trim()
  if (!raw) throw new Error('Set a Dome symbol: a Polymarket condition id / slug (e.g. "0x…:Yes"), or "kalshi:TICKER"')
  if (/^kalshi:/i.test(raw)) {
    const ticker = raw.slice('kalshi:'.length).trim().toUpperCase()
    if (!ticker) throw new Error('Set a Kalshi market ticker after "kalshi:" (e.g. "kalshi:KXBTCD-25JUN3017-T100000")')
    return { platform: 'kalshi', ticker }
  }
  raw = raw.replace(/^polymarket:/i, '')
  const m = raw.match(/^(.*?)[:#]([^:#]+)$/)
  const base = (m ? m[1]! : raw).trim()
  const outcome = m ? m[2]!.trim() : undefined
  if (/^0x[0-9a-fA-F]{64}$/.test(base)) return { platform: 'polymarket', conditionId: base.toLowerCase(), outcome }
  return { platform: 'polymarket', slug: base.toLowerCase(), outcome }
}

/** One OHLC side of a Dome candlestick. The `*_dollars` strings are the precise
 *  form; the bare numbers can arrive floored to 0 for sub-cent prices (seen in
 *  Dome's own docs examples), so dollars win when both exist. */
export interface DomeOhlcSide {
  open?: number
  high?: number
  low?: number
  close?: number
  open_dollars?: string
  high_dollars?: string
  low_dollars?: string
  close_dollars?: string
}

export interface DomeCandle {
  end_period_ts?: number
  price?: DomeOhlcSide | null
  yes_bid?: DomeOhlcSide | null
  yes_ask?: DomeOhlcSide | null
  volume?: number | null
}

type OhlcField = 'open' | 'high' | 'low' | 'close'

/** Resolve one OHLC field: the traded price (dollars string first, then the bare
 *  number), else the yes bid/ask midpoint (or whichever side quotes). */
function domeCandleField(c: DomeCandle, field: OhlcField): number | undefined {
  const dollars = num(c.price?.[`${field}_dollars`])
  if (dollars !== undefined) return dollars
  const traded = num(c.price?.[field])
  if (traded !== undefined && traded > 0) return traded
  const bid = num(c.yes_bid?.[`${field}_dollars`]) ?? num(c.yes_bid?.[field])
  const ask = num(c.yes_ask?.[`${field}_dollars`]) ?? num(c.yes_ask?.[field])
  if (bid !== undefined && ask !== undefined) return (bid + ask) / 2
  return bid ?? ask ?? traded
}

/** Map Dome candlesticks to normalized candles, dropping periods where nothing
 *  traded or quoted. `end_period_ts` is unix seconds; volume is contract count. */
export function mapDomeCandles(rows: DomeCandle[] | undefined): Candle[] {
  return (rows ?? [])
    .map((c) =>
      toCandle({
        time: c.end_period_ts,
        open: domeCandleField(c, 'open'),
        high: domeCandleField(c, 'high'),
        low: domeCandleField(c, 'low'),
        close: domeCandleField(c, 'close'),
        volume: c.volume
      })
    )
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

/** One [candles, token-meta] tuple from the candlesticks response. */
export type DomeCandleTuple = [DomeCandle[], { token_id?: string; side?: string }]

/** Pick one outcome's candle series off the response tuples: '#n' / a bare
 *  number selects by index, text matches the side label case-insensitively
 *  (with the usual yes→0 / no→1 fallback); no selector picks the first tuple. */
export function pickDomeTuple(tuples: DomeCandleTuple[] | undefined, selector?: string): DomeCandle[] {
  const list = (tuples ?? []).filter((t) => Array.isArray(t) && Array.isArray(t[0]))
  if (!list.length) throw new Error('Dome returned no candlesticks for that market')
  const sel = selector?.trim()
  if (!sel) return list[0]![0]
  if (/^\d+$/.test(sel)) {
    const byIndex = list[Number(sel)]
    if (!byIndex) throw new Error(`Market has no outcome #${sel}`)
    return byIndex[0]
  }
  const bySide = list.find((t) => t[1]?.side?.toLowerCase() === sel.toLowerCase())
  if (bySide) return bySide[0]
  if (/^y(es)?$/i.test(sel) && list[0]) return list[0][0]
  if (/^n(o)?$/i.test(sel) && list[1]) return list[1][0]
  const sides = list.map((t) => t[1]?.side || '?')
  throw new Error(`Market has no "${sel}" outcome (has: ${sides.join(', ')})`)
}

/** Live prices poll at half the venue-family cadence; daily bars far slower. */
export function domePollMs(interval?: string): number {
  return domeGranularity(interval).minutes <= 1 ? 15_000 : 60_000
}

// --- Network (proxy-only transport) ------------------------------------------
// Not unit-tested (live HTTP); the pure mappers above are.

function domeErr(err: unknown, fallback: string): Error {
  const e = err as { data?: { message?: string; error?: string }; statusMessage?: string; message?: string }
  return new Error(e.data?.message || e.data?.error || e.statusMessage || e.message || fallback)
}

async function domeProxy<T>(conn: ProviderConnection | null, path: string, query: Record<string, string | number> = {}): Promise<T> {
  if (!conn?.apiKey) throw new Error('Connect Dome with an API key first (dashboard.domeapi.io)')
  try {
    return (await $fetch<unknown>('/api/connections/dome', {
      method: 'POST',
      body: { apiKey: conn.apiKey, path, query }
    })) as T
  } catch (err) {
    throw domeErr(err, 'Dome request failed')
  }
}

// Slug → condition-id resolution is stable for a market's lifetime; cache it
// briefly so slug charts don't re-hit /polymarket/markets on every poll.
const RESOLVE_TTL_MS = 5 * 60_000
const conditionCache = new Map<string, { at: number; conditionId: string }>()

async function resolveConditionId(conn: ProviderConnection | null, parsed: DomeSymbol): Promise<string> {
  if (parsed.conditionId) return parsed.conditionId
  const slug = parsed.slug!
  const hit = conditionCache.get(slug)
  if (hit && Date.now() - hit.at < RESOLVE_TTL_MS) return hit.conditionId
  const res = await domeProxy<{ markets?: { condition_id?: string }[] }>(conn, '/polymarket/markets', {
    market_slug: slug,
    limit: 1
  })
  const conditionId = res.markets?.[0]?.condition_id
  if (!conditionId) throw new Error(`Dome found no Polymarket market for slug "${slug}"`)
  conditionCache.set(slug, { at: Date.now(), conditionId })
  return conditionId
}

async function domeCandlesticks(conn: ProviderConnection | null, params: DataParams, limit: number): Promise<Candle[]> {
  const parsed = parseDomeSymbol(params.symbol)
  if (parsed.platform === 'kalshi') {
    throw new Error(
      'Dome serves candlesticks for Polymarket markets only — subscribe for the live Kalshi price, or use the kalshi connector (keyless) for real Kalshi bars.'
    )
  }
  const conditionId = await resolveConditionId(conn, parsed)
  const { minutes, maxWindowSec } = domeGranularity(params.interval)
  const end = Math.floor(Date.now() / 1000)
  const start = end - Math.min(minutes * 60 * limit, maxWindowSec)
  const res = await domeProxy<{ candlesticks?: DomeCandleTuple[] }>(conn, `/polymarket/candlesticks/${conditionId}`, {
    start_time: start,
    end_time: end,
    interval: minutes
  })
  return mapDomeCandles(pickDomeTuple(res.candlesticks, parsed.outcome)).slice(-limit)
}

/** The live Kalshi yes-price as one flat candle on the interval bucket. */
async function domeKalshiLast(conn: ProviderConnection | null, ticker: string, interval?: string): Promise<Candle | undefined> {
  const res = await domeProxy<{ yes?: { price?: number; at_time?: number } }>(conn, `/kalshi/market-price/${ticker}`)
  const price = num(res.yes?.price)
  if (price === undefined) return undefined
  const intervalSec = domeGranularity(interval).minutes * 60
  const at = numOr(res.yes?.at_time, Math.floor(Date.now() / 1000))
  const time = Math.floor(at / intervalSec) * intervalSec
  return { time, open: price, high: price, low: price, close: price, volume: 0 }
}

export const dome: MarketProvider = {
  id: 'dome',
  name: 'Dome',
  description:
    'Cross-platform prediction-market data via the Dome API: Polymarket candlesticks (with volume) plus live Kalshi prices, one key for both. Prices are dollars 0–1 (implied probability). Data-only: order routing needs an on-chain wallet signature Nexow deliberately never holds keys for.',
  spec: {
    symbolFormat:
      'Polymarket: 0x condition id or market slug, optional outcome — "0x…", "slug:Yes", "slug#1" (candles). Kalshi: "kalshi:TICKER" (live price only — real Kalshi bars live on the kalshi connector).',
    symbolExamples: ['presidential-election-winner-2028:Yes', '0x6876ac2b6174778c973c118aac287c49057c4d5360f896729209fe985a2c07fb', 'kalshi:KXBTCD-25JUN3017-T100000'],
    intervals: DOME_INTERVALS
  },
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey }): Promise<ValidateResult> {
    if (!apiKey) throw new Error('Dome API key is required (get one at dashboard.domeapi.io)')
    // The cheapest authenticated read proves the key: one market, one row.
    await domeProxy({ providerId: 'dome', apiKey }, '/polymarket/markets', { limit: 1 })
    return {}
  },
  async fetchHistory(params, conn) {
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 5000)
    return domeCandlesticks(conn, params, limit)
  },
  subscribe(params, conn, cb, onError) {
    const parsed = parseDomeSymbol(params.symbol)
    return pollingSubscribe<Candle>({
      fetchLast: async () =>
        parsed.platform === 'kalshi'
          ? domeKalshiLast(conn, parsed.ticker!, params.interval)
          : (await domeCandlesticks(conn, { ...params, limit: 2 }, 2)).at(-1),
      onValue: cb,
      baseMs: domePollMs(params.interval),
      onError
    })
  }
}
