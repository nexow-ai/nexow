// Curve Finance — stablecoin / pegged-asset DEX. Curve runs genuinely public,
// keyless JSON APIs with `Access-Control-Allow-Origin: *` (probed live
// 2026-07-29 on GETs from our origin), so everything is browser-direct — no key,
// no Nitro proxy (the Polymarket shape). Two hosts:
//   - prices.curve.finance — the documented price/OHLC service (OpenAPI at
//     /feeds-docs). Charts come from here:
//       /v1/usd_price/{chain}/{token}/history?interval=minute|hour|day  — a USD
//         price series for one token (flat candles, the polymarket rendering);
//       /v1/ohlc/{chain}/{pool}?main_token&reference_token&agg_number&agg_units
//         — REAL OHLC (no volume) for a token pair inside one pool.
//   - api.curve.finance — pool/volume/APY catalogs (/api/getPools/{chain}/{type},
//     /api/getVolumes/{chain}). Widgets reach those richer catalogs via
//     ctx.data.http() — this adapter keeps its own surface to candles.
//
// NO ORDER PLACEMENT. A Curve swap is an on-chain transaction signed with the
// wallet's secp256k1 private key — the key-downgrade this codebase refuses
// (polymarket precedent). Data-only; the catalog should mark `trading: false`.

import type { Candle, DataParams } from '~/connections/contract'
import { num } from '~/utils/num'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ValidateResult } from './lib/types'

const PRICES_BASE = 'https://prices.curve.finance'

/** Pool-OHLC aggregation per interval: agg_number × agg_units (the endpoint's
 *  own vocabulary — units enum is minute|hour|day, verified via its OpenAPI). */
const POOL_AGG: Record<string, { n: number; units: 'minute' | 'hour' | 'day' }> = {
  '1m': { n: 1, units: 'minute' },
  '5m': { n: 5, units: 'minute' },
  '15m': { n: 15, units: 'minute' },
  '30m': { n: 30, units: 'minute' },
  '1h': { n: 1, units: 'hour' },
  '4h': { n: 4, units: 'hour' },
  '1d': { n: 1, units: 'day' },
  '1w': { n: 7, units: 'day' }
}

export const CURVE_INTERVALS = Object.keys(POOL_AGG)

/** Resolve an interval to the pool-OHLC aggregation (default 1h). */
export function curvePoolAgg(interval?: string): { n: number; units: 'minute' | 'hour' | 'day' } {
  return POOL_AGG[(interval || '1h').trim()] ?? POOL_AGG['1h']!
}

/** The token price-history endpoint has no multiplier — just minute|hour|day —
 *  so intervals snap to the nearest unit. */
export function curveTokenInterval(interval?: string): 'minute' | 'hour' | 'day' {
  const { units } = curvePoolAgg(interval)
  return units
}

/** One bar's width in seconds — sizes the history window and poll cadence. */
export function curveIntervalSeconds(interval?: string): number {
  const { n, units } = curvePoolAgg(interval)
  return n * (units === 'minute' ? 60 : units === 'hour' ? 3600 : 86400)
}

/** Minute-level series poll fast; the rest at the relaxed cadence. */
export function curvePollMs(interval?: string): number {
  return curveIntervalSeconds(interval) < 3600 ? 15_000 : 30_000
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

export interface CurveSymbol {
  chain: string
  /** Token mode: the token whose USD price history is charted. */
  token?: string
  /** Pool mode: pool + the pair inside it. */
  pool?: string
  mainToken?: string
  referenceToken?: string
}

/** Parse a Curve symbol. Segments split on ':' / '/'; a leading non-address
 *  segment names the chain (default ethereum). One address = a TOKEN (USD price
 *  history, flat candles); three = POOL:MAIN/REF (real pair OHLC inside that
 *  pool). Pure — no network. */
export function parseCurveSymbol(symbol: string): CurveSymbol {
  const raw = (symbol || '').trim()
  if (!raw) {
    throw new Error('Set a Curve symbol: a token address ("[chain:]0xTOKEN") or a pool pair ("[chain:]0xPOOL:0xMAIN/0xREF")')
  }
  const parts = raw.split(/[:/]/).map((s) => s.trim()).filter(Boolean)
  let chain = 'ethereum'
  if (parts.length && !ADDRESS_RE.test(parts[0]!)) chain = parts.shift()!.toLowerCase()
  const bad = parts.find((p) => !ADDRESS_RE.test(p))
  if (bad !== undefined) throw new Error(`"${bad}" is not an address — Curve symbols use 0x… token/pool addresses`)
  if (parts.length === 1) return { chain, token: parts[0]!.toLowerCase() }
  if (parts.length === 3) {
    return { chain, pool: parts[0]!.toLowerCase(), mainToken: parts[1]!.toLowerCase(), referenceToken: parts[2]!.toLowerCase() }
  }
  throw new Error('Curve symbols are "[chain:]0xTOKEN" (USD price) or "[chain:]0xPOOL:0xMAIN/0xREF" (pair OHLC in a pool)')
}

/** One pool-OHLC row: unix-second time, numeric OHLC, no volume. */
export interface CurveOhlcRow {
  time?: number
  open?: number
  high?: number
  low?: number
  close?: number
}

/** Map pool OHLC rows to normalized candles (volume honestly 0). */
export function mapCurveOhlc(rows: CurveOhlcRow[] | undefined): Candle[] {
  return (rows ?? [])
    .map((r) => toCandle({ time: r.time, open: r.open, high: r.high, low: r.low, close: r.close }))
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

/** One token price point: naive-UTC ISO timestamp + USD price. */
export interface CurvePricePoint {
  price?: number
  timestamp?: string
}

/** A price point becomes a flat candle (o=h=l=c) — the series is a sampled USD
 *  price, not OHLC, so a line is the honest rendering (polymarket precedent).
 *  Timestamps are naive UTC (no zone suffix), so 'Z' is appended before parsing. */
export function curvePricePointToCandle(pt: CurvePricePoint): Candle | null {
  const price = num(pt.price)
  if (price === undefined || !pt.timestamp) return null
  const iso = /[zZ]|[+-]\d\d:\d\d$/.test(pt.timestamp) ? pt.timestamp : `${pt.timestamp}Z`
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms) || ms <= 0) return null
  const time = Math.floor(ms / 1000)
  return { time, open: price, high: price, low: price, close: price, volume: 0 }
}

// --- Network (browser-direct, keyless) --------------------------------------
// Not unit-tested (live HTTP); the pure mappers above are. Mirrors polymarket.

function curveErr(err: unknown, fallback: string): Error {
  const e = err as { data?: { detail?: unknown; message?: string }; statusMessage?: string; message?: string }
  const detail = e.data?.detail
  if (typeof detail === 'string') return new Error(`Curve: ${detail}`)
  return new Error(e.data?.message || e.statusMessage || e.message || fallback)
}

async function curveCandles(symbol: string, interval: string | undefined, limit: number): Promise<Candle[]> {
  const parsed = parseCurveSymbol(symbol)
  const end = Math.floor(Date.now() / 1000)
  const start = end - curveIntervalSeconds(interval) * limit
  if (parsed.token) {
    let res: { data?: CurvePricePoint[] }
    try {
      res = await $fetch<{ data?: CurvePricePoint[] }>(
        `${PRICES_BASE}/v1/usd_price/${encodeURIComponent(parsed.chain)}/${parsed.token}/history`,
        { query: { interval: curveTokenInterval(interval), start, end } }
      )
    } catch (err) {
      throw curveErr(err, 'Curve price-history request failed')
    }
    const candles = (res.data ?? [])
      .map(curvePricePointToCandle)
      .filter((c): c is Candle => c !== null)
      .sort((a, b) => a.time - b.time)
    return limit < candles.length ? candles.slice(-limit) : candles
  }
  const { n, units } = curvePoolAgg(interval)
  let res: { data?: CurveOhlcRow[] }
  try {
    res = await $fetch<{ data?: CurveOhlcRow[] }>(
      `${PRICES_BASE}/v1/ohlc/${encodeURIComponent(parsed.chain)}/${parsed.pool}`,
      {
        query: {
          main_token: parsed.mainToken!,
          reference_token: parsed.referenceToken!,
          agg_number: n,
          agg_units: units,
          start,
          end
        }
      }
    )
  } catch (err) {
    throw curveErr(err, 'Curve pool-OHLC request failed')
  }
  const candles = mapCurveOhlc(res.data)
  return limit < candles.length ? candles.slice(-limit) : candles
}

/** DAI on Ethereum — the cheapest stable probe target for validate. */
const DAI = '0x6b175474e89094c44da98b954eedeac495271d0f'

export const curveFinance: MarketProvider = {
  id: 'curve_finance',
  name: 'Curve Finance',
  description:
    'Curve pool and token prices, keyless and browser-direct: USD price history for any Curve-tracked token, and pair OHLC inside a chosen pool. Pool/volume/APY catalogs on api.curve.finance are one ctx.data.http() call away. Data-only: swaps need an on-chain signature Nexow deliberately never holds keys for.',
  spec: {
    symbolFormat:
      'token address "[chain:]0xTOKEN" for USD price history (flat candles), or "[chain:]0xPOOL:0xMAIN/0xREF" for pair OHLC inside one pool (chain defaults to ethereum; addresses from /api/getPools on api.curve.finance)',
    symbolExamples: [
      DAI,
      '0xbebc44782c7db0a1a60cb6fe97d0b483032ff1c7:0x6b175474e89094c44da98b954eedeac495271d0f/0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
      'arbitrum:0xaf88d065e77c8cc2239327c5edb3a432268e5831'
    ],
    intervals: CURVE_INTERVALS
  },
  requiresKey: false,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate(): Promise<ValidateResult> {
    // Keyless: prove the prices service is reachable with the cheapest real read.
    await $fetch<unknown>(`${PRICES_BASE}/v1/usd_price/ethereum/${DAI}`).catch((err: unknown) => {
      throw curveErr(err, 'Could not reach prices.curve.finance')
    })
    return {}
  },
  async fetchHistory(params: DataParams) {
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 1000)
    return curveCandles(params.symbol, params.interval, limit)
  },
  subscribe(params, _conn, cb, onError) {
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await curveCandles(params.symbol, params.interval, 2)).at(-1),
      onValue: cb,
      baseMs: curvePollMs(params.interval),
      onError
    })
  }
}
