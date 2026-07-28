// Jupiter — Solana's DEX aggregator. Everything here is KEYLESS and browser-direct
// (the Polymarket shape: no key, no Nitro proxy), over two public Jupiter hosts,
// both verified CORS-open for our origin (2026-07-28):
//   - lite-api.jup.ag — the documented free tier: /price/v3 spot prices (USD),
//     /swap/v1/quote route quotes, /ultra/v1/balances wallet holdings (the same
//     endpoints the phantom adapter already trusts). ACAO echoes the origin.
//   - datapi.jup.ag  — the jup.ag frontend's chart API: /v2/charts/{mint} serves
//     real OHLCV history (unix-second times, USD prices, per-bucket volume) at
//     1_MINUTE … 1_MONTH granularities. ACAO echoes the origin. It is NOT in the
//     published docs, so treat it as best-effort: if it ever goes away, history
//     fails with the upstream error while live polling and prices keep working
//     off lite-api. (Verified intervals: 1/5/15/30 min, 1/2/4/8 h, 1 d/w/M.)
//
// NEVER call Solana's raw RPC here — api.mainnet-beta.solana.com 403s many
// networks and rate-limits hard (see the phantom adapter's SOLANA_RPC note).
//
// NO ORDER PLACEMENT. Executing a Jupiter swap means signing a Solana transaction
// with the wallet's ed25519 private key — the key-downgrade this codebase refuses
// (polymarket precedent). A connection optionally carries a PUBLIC wallet address
// (meta.walletAddress) for a read-only balances view via lite-api; the catalog
// should mark `trading: false` to say so honestly.

import type { AccountSummary, Candle, DataParams, Position } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { toCandle } from '~/connections/candles'
import { pollingSubscribe } from '~/connections/providers/lib/poll'
import { shortAddress, walletAccountSummary, walletErr, walletPosition, type WalletHolding } from './lib/wallet'
import {
  WSOL_MINT,
  buildSolanaHoldings,
  chunkMints,
  normalizeSolanaAddress,
  splitJupiterBalances,
  type JupiterBalance,
  type JupiterTokenInfo
} from './phantom'
import type { MarketProvider, ProviderConnection, ValidateResult } from './lib/types'

const LITE_BASE = 'https://lite-api.jup.ag'
const DATAPI_BASE = 'https://datapi.jup.ag'

/** Nexow interval -> datapi chart interval token (also the accepted-interval set).
 *  Verified live against /v2/charts (an unknown token 400s with "Expected union
 *  value", so this map IS the contract). */
const DATAPI_INTERVALS: Record<string, string> = {
  '1m': '1_MINUTE',
  '5m': '5_MINUTE',
  '15m': '15_MINUTE',
  '30m': '30_MINUTE',
  '1h': '1_HOUR',
  '2h': '2_HOUR',
  '4h': '4_HOUR',
  '8h': '8_HOUR',
  '1d': '1_DAY',
  '1w': '1_WEEK',
  '1M': '1_MONTH'
}

export const JUPITER_INTERVALS = Object.keys(DATAPI_INTERVALS)

/** Resolve an interval string to the datapi token (default 1h). */
export function jupiterChartInterval(interval?: string): string {
  return DATAPI_INTERVALS[(interval || '1h').trim()] ?? DATAPI_INTERVALS['1h']!
}

/** One bar's nominal width in seconds — sizes poll cadence decisions. */
export function jupiterIntervalSeconds(interval?: string): number {
  const m = (interval || '1h').trim().match(/^(\d+)([mhdwM])$/)
  if (!m) return 3600
  const n = Number(m[1])
  const unit = m[2]!
  return n * (unit === 'm' ? 60 : unit === 'h' ? 3600 : unit === 'd' ? 86400 : unit === 'w' ? 604800 : 2592000)
}

/** Intraday moves matter more often; poll those faster (the polymarket cadence). */
export function jupiterPollMs(interval?: string): number {
  return jupiterIntervalSeconds(interval) < 3600 ? 15_000 : 30_000
}

/** Resolve a user symbol to an SPL mint address. 'SOL' (any case) maps to the
 *  wrapped-SOL mint — how Jupiter prices native SOL; anything else must be a
 *  base58 mint. Throws with guidance on empty/invalid input. Pure — no network. */
export function jupiterMint(symbol: string): string {
  const raw = (symbol || '').trim()
  if (!raw) throw new Error('Set a Solana token mint address (e.g. the wrapped-SOL mint), or "SOL"')
  if (/^(sol|wsol)$/i.test(raw)) return WSOL_MINT
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw)) {
    throw new Error(`"${raw}" is not a Solana mint address — Jupiter symbols are base58 SPL mints (or "SOL")`)
  }
  return raw
}

/** One bar from datapi /v2/charts: unix-second time, USD OHLC, base-unit volume. */
export interface JupiterChartBar {
  time?: number
  open?: number
  high?: number
  low?: number
  close?: number
  volume?: number
}

/** Map datapi chart bars to normalized candles, dropping malformed rows. */
export function mapJupiterCandles(rows: JupiterChartBar[] | undefined): Candle[] {
  return (rows ?? [])
    .map((r) => toCandle({ time: r.time, open: r.open, high: r.high, low: r.low, close: r.close, volume: r.volume }))
    .filter((c): c is Candle => c !== null && c.time > 0)
    .sort((a, b) => a.time - b.time)
}

// --- Network (browser-direct, keyless) --------------------------------------
// Not unit-tested (live HTTP); the pure mappers above are. Mirrors polymarket.

function jupiterErr(err: unknown, fallback: string): Error {
  const e = err as { data?: { message?: string; error?: string }; statusMessage?: string; message?: string }
  return new Error(e.data?.message || e.data?.error || e.statusMessage || e.message || fallback)
}

/** Fetch up to `limit` candles ending now from the datapi chart endpoint. */
async function jupiterCandles(symbol: string, interval: string | undefined, limit: number): Promise<Candle[]> {
  const mint = jupiterMint(symbol)
  let res: { candles?: JupiterChartBar[] }
  try {
    // `to` is epoch MILLISECONDS; `candles` caps the returned bar count.
    res = await $fetch<{ candles?: JupiterChartBar[] }>(`${DATAPI_BASE}/v2/charts/${encodeURIComponent(mint)}`, {
      query: { interval: jupiterChartInterval(interval), to: Date.now(), candles: limit, type: 'price' }
    })
  } catch (err) {
    throw jupiterErr(err, 'Jupiter chart request failed')
  }
  const candles = mapJupiterCandles(res.candles)
  return limit < candles.length ? candles.slice(-limit) : candles
}

/** Fetch the lite-api USD spot price for one mint (used by validate as the
 *  cheapest possible keyless liveness check). */
async function jupiterSpotPrice(mint: string): Promise<number | undefined> {
  try {
    const res = await $fetch<Record<string, { usdPrice?: number }>>(`${LITE_BASE}/price/v3`, {
      query: { ids: mint }
    })
    return res?.[mint]?.usdPrice
  } catch (err) {
    throw jupiterErr(err, 'Jupiter price request failed')
  }
}

/** Read-only holdings for a PUBLIC wallet address, via the same lite-api
 *  endpoints (and pure mappers) the phantom adapter uses. */
async function fetchJupiterHoldings(address: string): Promise<WalletHolding[]> {
  let balances: Record<string, JupiterBalance>
  try {
    balances = await $fetch<Record<string, JupiterBalance>>(`${LITE_BASE}/ultra/v1/balances/${address}`)
  } catch (err) {
    throw walletErr(err, 'Solana balances request (Jupiter) failed')
  }
  const { sol, tokens } = splitJupiterBalances(balances)
  const info = new Map<string, JupiterTokenInfo>()
  const results = await Promise.allSettled(
    chunkMints([WSOL_MINT, ...tokens.map((t) => t.mint)]).map((chunk) =>
      $fetch<JupiterTokenInfo[]>(`${LITE_BASE}/tokens/v2/search`, { query: { query: chunk.join(',') } })
    )
  )
  for (const r of results) {
    if (r.status !== 'fulfilled' || !Array.isArray(r.value)) continue
    for (const t of r.value) {
      if (t?.id) info.set(t.id, t)
    }
  }
  return buildSolanaHoldings(sol, tokens, info)
}

/** The wallet address a portfolio read targets — the optional meta.walletAddress
 *  (the connect form field), or the chosen account id. Throws with guidance. */
function jupiterWalletAddress(conn: ProviderConnection | null): string {
  const candidate = conn?.meta?.walletAddress || conn?.apiKey || conn?.meta?.accountId
  if (!candidate) {
    throw new Error('Add a Solana wallet address to this Jupiter connection to read its balances (charts need none)')
  }
  return normalizeSolanaAddress(candidate)
}

export const jupiter: MarketProvider = {
  id: 'jupiter',
  name: 'Jupiter',
  description:
    'Solana token prices and OHLC charts from Jupiter public APIs — keyless and browser-direct — plus an optional read-only balances view for any wallet address. Data-only: swaps need an on-chain signature Nexow deliberately never holds keys for.',
  spec: {
    symbolFormat: 'SPL token mint address (base58); "SOL" is accepted for wrapped SOL. Prices are in USD.',
    symbolExamples: [
      'SOL',
      'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    ],
    intervals: JUPITER_INTERVALS
  },
  // Charts are keyless; a connection only adds an optional PUBLIC wallet address
  // (meta.walletAddress) for the read-only balances view.
  requiresKey: false,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }): Promise<ValidateResult> {
    const address = (meta.walletAddress || apiKey || '').trim()
    if (address) {
      const normalized = normalizeSolanaAddress(address)
      // lite-api answers for any valid address (empty balances for unseen ones)
      // and 400s malformed input, so this doubles as an on-chain shape check.
      await fetchJupiterHoldings(normalized)
      const accounts: ConnectionAccount[] = [{ id: normalized, label: shortAddress(normalized), currency: 'USD' }]
      return { accounts }
    }
    // No wallet — just prove the keyless data path is reachable.
    await jupiterSpotPrice(WSOL_MINT)
    return {}
  },
  async fetchHistory(params: DataParams) {
    const limit = Math.min(Math.max(params.limit ?? 300, 1), 1000)
    return jupiterCandles(params.symbol, params.interval, limit)
  },
  subscribe(params, _conn, cb, onError) {
    return pollingSubscribe<Candle>({
      fetchLast: async () => (await jupiterCandles(params.symbol, params.interval, 2)).at(-1),
      onValue: cb,
      baseMs: jupiterPollMs(params.interval),
      onError
    })
  },
  async fetchAccount(conn: ProviderConnection | null): Promise<AccountSummary> {
    const address = jupiterWalletAddress(conn)
    return walletAccountSummary('jupiter', address, await fetchJupiterHoldings(address))
  },
  async fetchPositions(conn: ProviderConnection | null): Promise<Position[]> {
    const address = jupiterWalletAddress(conn)
    return (await fetchJupiterHoldings(address)).map((h) => walletPosition('jupiter', h))
  }
}
