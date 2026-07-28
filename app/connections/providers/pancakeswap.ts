// PancakeSwap — token prices + OHLC via the PancakeSwap explorer API
// (explorer.pancakeswap.com/api/cached/*), the backend of pancakeswap.finance's
// own info pages. Probed live 2026-07-29: KEYLESS, and CORS echoes our origin on
// both plain GETs and OPTIONS preflights, so it's called straight from the
// browser — no key, no Nitro proxy (the Polymarket shape). The legacy public
// info API (api.pancakeswap.info) is dead (HTTP 500, subgraph gone) and
// open-api.pancakeswap.finance no longer resolves, so the explorer API is the
// one honest keyless path; it is public but UNDOCUMENTED, so upstream errors
// surface verbatim rather than being papered over.
//
// Chart shape (verified live): GET
//   /api/cached/tokens/chart/{chain}/{address}/{protocol}/price?period=P
// returns [{ bucket: ISO time, open, high, low, close }] — USD prices as strings,
// NO volume — where the endpoint picks the bucket width per period:
// 1H→1m, 1D→5m, 1W→1h, 1M→4h, 1Y→1d (4H/ALL are rejected). A bogus segment
// fails with a `{"type":"validation"}` echo, which is how the segment order
// {chainName}/{address}/{protocol} was pinned down.
//
// NO ORDER PLACEMENT. A PancakeSwap swap is an on-chain transaction signed with
// the wallet's secp256k1 private key — the key-downgrade this codebase refuses
// (polymarket precedent). Data-only; the catalog should mark `trading: false`.

import type { Candle, DataParams } from '~/connections/contract'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import type { MarketProvider, ValidateResult } from './lib/types'

const EXPLORER_BASE = 'https://explorer.pancakeswap.com/api/cached'

/** Protocol segments the chart endpoint accepts (verified live; `stable` answers
 *  [] for tokens with no stable-pool liquidity rather than erroring). */
export const PANCAKESWAP_PROTOCOLS = ['v2', 'v3', 'stable', 'infinityCl', 'infinityBin']

/** Nexow interval -> chart period. The endpoint picks the bucket width per
 *  period (see header), so an interval selects the CLOSEST bucket. */
const PERIOD_FOR_INTERVAL: Record<string, string> = {
  '1m': '1H', // 1-minute buckets over the last hour
  '5m': '1D', // 5-minute buckets over the last day
  '15m': '1D',
  '30m': '1D',
  '1h': '1W', // 1-hour buckets over the last week
  '4h': '1M', // 4-hour buckets over the last month
  '1d': '1Y' // 1-day buckets over the last year
}

export const PANCAKESWAP_INTERVALS = Object.keys(PERIOD_FOR_INTERVAL)

/** Resolve an interval string to a chart period (default 1h → 1W). */
export function pancakeswapPeriod(interval?: string): string {
  return PERIOD_FOR_INTERVAL[(interval || '1h').trim()] ?? '1W'
}

/** Intraday periods poll faster (the polymarket cadence). */
export function pancakeswapPollMs(interval?: string): number {
  const p = pancakeswapPeriod(interval)
  return p === '1H' || p === '1D' ? 15_000 : 30_000
}

export interface PancakeswapSymbol {
  chain: string
  address: string
  protocol: string
}

/** Parse `[chain:]0xTOKEN[@protocol]` into { chain, address, protocol }. Chain
 *  defaults to bsc (PancakeSwap's home), protocol to v3 (deepest liquidity).
 *  Chain names pass through lower-cased — the endpoint validates them — but a
 *  protocol outside the verified set fails fast here with the full list.
 *  Pure — no network. */
export function parsePancakeswapSymbol(symbol: string): PancakeswapSymbol {
  const raw = (symbol || '').trim()
  if (!raw) throw new Error('Set a token address (e.g. CAKE "0x0E09…cE82"), optionally like "ethereum:0x…@v2"')
  const at = raw.match(/^(.*?)@([a-zA-Z0-9]+)$/)
  const body = (at ? at[1]! : raw).trim()
  const protocol = at ? at[2]! : 'v3'
  if (!PANCAKESWAP_PROTOCOLS.includes(protocol)) {
    throw new Error(`"${protocol}" is not a PancakeSwap protocol (use one of: ${PANCAKESWAP_PROTOCOLS.join(', ')})`)
  }
  const m = body.match(/^([a-zA-Z-]+):(.+)$/)
  const chain = m ? m[1]!.toLowerCase() : 'bsc'
  const address = (m ? m[2]! : body).trim()
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new Error(`"${address}" is not a token address — PancakeSwap symbols are 0x… token addresses (native coins chart via their wrapped token)`)
  }
  return { chain, address: address.toLowerCase(), protocol }
}

/** One chart bucket: ISO-8601 `bucket` time, USD OHLC as strings. */
export interface PancakeswapBucket {
  bucket?: string
  open?: string | number
  high?: string | number
  low?: string | number
  close?: string | number
}

/** Map chart buckets to normalized candles. Times parse from ISO to unix
 *  seconds; the endpoint serves no volume, so candles carry 0. */
export function mapPancakeswapBuckets(rows: PancakeswapBucket[] | undefined): Candle[] {
  return (rows ?? [])
    .map((r) => {
      const ms = r.bucket ? Date.parse(r.bucket) : NaN
      return toCandle({
        time: Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined,
        open: r.open,
        high: r.high,
        low: r.low,
        close: r.close
      })
    })
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

// --- Network (browser-direct, keyless) --------------------------------------
// Not unit-tested (live HTTP); the pure mappers above are. Mirrors polymarket.

async function pancakeswapCandles(symbol: string, interval: string | undefined, limit: number): Promise<Candle[]> {
  const { chain, address, protocol } = parsePancakeswapSymbol(symbol)
  let rows: PancakeswapBucket[]
  try {
    rows = await $fetch<PancakeswapBucket[]>(
      `${EXPLORER_BASE}/tokens/chart/${encodeURIComponent(chain)}/${address}/${encodeURIComponent(protocol)}/price`,
      { query: { period: pancakeswapPeriod(interval) } }
    )
  } catch (err) {
    const e = err as { data?: { type?: string; message?: string }; statusMessage?: string; message?: string }
    // The explorer's validation errors are terse ({"type":"validation"}); translate
    // the common case (an unindexed chain segment) into something actionable.
    if (e.data?.type === 'validation') {
      throw new Error(`PancakeSwap does not recognize "${chain}" / "${address}" / "${protocol}" — check the chain name and token address`)
    }
    throw new Error(e.data?.message || e.statusMessage || e.message || 'PancakeSwap chart request failed')
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`PancakeSwap has no ${protocol} price data for ${address} on ${chain} — try another protocol (e.g. "@v2")`)
  }
  const candles = mapPancakeswapBuckets(rows)
  return limit < candles.length ? candles.slice(-limit) : candles
}

const CAKE_BSC = '0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82'

export const pancakeswap: MarketProvider = {
  id: 'pancakeswap',
  name: 'PancakeSwap',
  description:
    'Token prices and OHLC charts across PancakeSwap-indexed chains (BNB Chain, Ethereum, Base, …) via the keyless PancakeSwap explorer API. Data-only: swaps need an on-chain signature Nexow deliberately never holds keys for.',
  spec: {
    symbolFormat:
      'token address with optional chain prefix and protocol suffix — "0xTOKEN", "chain:0xTOKEN" (default bsc), "0xTOKEN@v2" (default v3; protocols: v2, v3, stable, infinityCl, infinityBin). Prices are in USD.',
    symbolExamples: [CAKE_BSC, 'ethereum:0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', `${CAKE_BSC}@v2`],
    intervals: PANCAKESWAP_INTERVALS
  },
  requiresKey: false,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate(): Promise<ValidateResult> {
    // Keyless: prove the explorer API is reachable with the cheapest real chart (CAKE).
    await pancakeswapCandles(CAKE_BSC, '1d', 1)
    return {}
  },
  async fetchHistory(params: DataParams) {
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 2000)
    return pancakeswapCandles(params.symbol, params.interval, limit)
  },
  subscribe(params, _conn, cb, onError) {
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await pancakeswapCandles(params.symbol, params.interval, 2)).at(-1),
      onValue: cb,
      baseMs: pancakeswapPollMs(params.interval),
      onError
    })
  }
}
