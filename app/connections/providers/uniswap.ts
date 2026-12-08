// Uniswap — the v3 liquidity positions held by a PUBLIC address, read on-chain.
// Keyless and watch-only, like the wallet connectors: a connection is one 0x
// address and nothing is ever signed. Two public, CORS-open sources, called
// browser-direct (verified live 2026-12-08):
//   - publicnode JSON-RPC (eth_call) on Ethereum, Arbitrum, OP Mainnet,
//     Polygon and Base: the NonfungiblePositionManager enumerates the address's
//     position NFTs and returns each one's pool, range and liquidity; the
//     factory gives the pool and its slot0 the current price;
//   - DefiLlama coins API: symbol, decimals and USD price of every token.
// Token amounts follow the Uniswap v3 liquidity formulas from the current
// sqrtPrice and the position's tick range, so they are exact up to float
// precision. Uncollected fees beyond `tokensOwed` (which needs fee-growth
// accounting) are not included.
//
// ctx.data.account() / positions() give the underlying tokens as holdings;
// ctx.data.venueGet({ provider: 'uniswap', path: '/positions' }) gives each LP
// position (pair, fee tier, range, in range or not, amounts, USD).

import type { AccountSummary, Position, VenueRestParams } from '~/connections/contract'
import type { ConnectionAccount } from '~/connections/connectionTypes'
import { noCandles } from './lib/accountOnly'
import { normalizeEvmAddress } from './lib/evmWallet'
import { shortAddress, sortHoldings, walletAccountSummary, walletPosition, type WalletHolding } from './lib/wallet'
import type { MarketProvider, ProviderConnection, ValidateResult } from './lib/types'

export interface UniswapChain {
  id: string
  label: string
  rpc: string
  /** DefiLlama coins chain key. */
  llama: string
  positionManager: string
  factory: string
}

const NPM = '0xC36442b4a4522E871399CD717aBDD847Ab11FE88'
const FACTORY = '0x1F98431c8aD98523631AE4a59f267346ea31F984'

/** Uniswap v3 deployments (addresses from docs.uniswap.org). */
export const UNISWAP_CHAINS: Record<string, UniswapChain> = {
  ethereum: { id: 'ethereum', label: 'Ethereum', rpc: 'https://ethereum-rpc.publicnode.com', llama: 'ethereum', positionManager: NPM, factory: FACTORY },
  arbitrum: { id: 'arbitrum', label: 'Arbitrum One', rpc: 'https://arbitrum-one-rpc.publicnode.com', llama: 'arbitrum', positionManager: NPM, factory: FACTORY },
  optimism: { id: 'optimism', label: 'OP Mainnet', rpc: 'https://optimism-rpc.publicnode.com', llama: 'optimism', positionManager: NPM, factory: FACTORY },
  polygon: { id: 'polygon', label: 'Polygon', rpc: 'https://polygon-bor-rpc.publicnode.com', llama: 'polygon', positionManager: NPM, factory: FACTORY },
  base: {
    id: 'base',
    label: 'Base',
    rpc: 'https://base-rpc.publicnode.com',
    llama: 'base',
    positionManager: '0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1',
    factory: '0x33128a8fC17869897dcE68Ed026d694621f6FDfD'
  }
}

/** Positions read per chain; a wallet with more is capped (largest first after valuation). */
const MAX_POSITIONS_PER_CHAIN = 50
const LLAMA_PRICES = 'https://coins.llama.fi/prices/current/'

// --- ABI helpers -----------------------------------------------------------

const SEL = {
  balanceOf: '0x70a08231',
  tokenOfOwnerByIndex: '0x2f745c59',
  positions: '0x99fbab88',
  getPool: '0x1698ee82',
  slot0: '0x3850c7bd',
  decimals: '0x313ce567',
  symbol: '0x95d89b41'
}

const word = (hex: string) => hex.toLowerCase().replace(/^0x/, '').padStart(64, '0')
export const encAddress = (a: string) => word(a)
export const encUint = (n: bigint | number) => BigInt(n).toString(16).padStart(64, '0')

/** Split an eth_call result into 32-byte words. */
export function words(result: string): string[] {
  const hex = (result || '0x').replace(/^0x/, '')
  const out: string[] = []
  for (let i = 0; i + 64 <= hex.length; i += 64) out.push(hex.slice(i, i + 64))
  return out
}

const uint = (w: string | undefined) => BigInt(`0x${w || '0'}`)
const int = (w: string | undefined) => BigInt.asIntN(256, uint(w))
const addr = (w: string | undefined) => `0x${(w ?? '').slice(24)}`

/** An ABI-encoded `string` return (or a bytes32 one, for old tokens). */
export function decodeAbiString(result: string): string {
  const w = words(result)
  if (w.length >= 3) {
    const len = Number(uint(w[1]))
    const hex = w.slice(2).join('').slice(0, len * 2)
    return new TextDecoder().decode(Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16))).replace(/\0/g, '')
  }
  if (w.length === 1) {
    return new TextDecoder().decode(Uint8Array.from(w[0]!.match(/../g) ?? [], (b) => parseInt(b, 16))).replace(/\0/g, '')
  }
  return ''
}

// --- Math ------------------------------------------------------------------

/** Raw token amounts (before decimals) in a v3 position, from its liquidity,
 *  tick range and the pool's current sqrtPriceX96. */
export function positionAmounts(liquidity: bigint, tickLower: number, tickUpper: number, sqrtPriceX96: bigint): { amount0: number; amount1: number; inRange: boolean } {
  const L = Number(liquidity)
  const sp = Number(sqrtPriceX96) / 2 ** 96
  const sa = Math.pow(1.0001, tickLower / 2)
  const sb = Math.pow(1.0001, tickUpper / 2)
  if (sp <= sa) return { amount0: (L * (sb - sa)) / (sa * sb), amount1: 0, inRange: false }
  if (sp >= sb) return { amount0: 0, amount1: L * (sb - sa), inRange: false }
  return { amount0: (L * (sb - sp)) / (sp * sb), amount1: L * (sp - sa), inRange: true }
}

// --- Reads -----------------------------------------------------------------

async function ethCall(chain: UniswapChain, to: string, data: string): Promise<string> {
  const res = await $fetch<{ result?: string; error?: { message?: string } }>(chain.rpc, {
    method: 'POST',
    body: { jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to, data }, 'latest'] },
    timeout: 15_000
  })
  if (res?.error) throw new Error(`${chain.label} RPC: ${res.error.message ?? 'eth_call failed'}`)
  return res?.result ?? '0x'
}

export interface UniswapPosition {
  chain: string
  tokenId: string
  pair: string
  feeTier: number
  token0: { address: string; symbol: string; amount: number; price: number }
  token1: { address: string; symbol: string; amount: number; price: number }
  tickLower: number
  tickUpper: number
  inRange: boolean
  usd: number
}

interface TokenInfo {
  symbol: string
  decimals: number
  price: number
}

async function tokenInfo(chain: UniswapChain, tokens: string[]): Promise<Record<string, TokenInfo>> {
  const out: Record<string, TokenInfo> = {}
  if (!tokens.length) return out
  try {
    const keys = tokens.map((t) => `${chain.llama}:${t}`).join(',')
    const res = await $fetch<{ coins?: Record<string, { symbol?: string; decimals?: number; price?: number }> }>(`${LLAMA_PRICES}${keys}`, { timeout: 15_000 })
    for (const [k, v] of Object.entries(res?.coins ?? {})) {
      const t = k.split(':')[1]!.toLowerCase()
      if (typeof v.decimals === 'number') out[t] = { symbol: v.symbol ?? shortAddress(t), decimals: v.decimals, price: v.price ?? 0 }
    }
  } catch {
    // Prices are best effort: unpriced tokens still show their amounts.
  }
  // Tokens DefiLlama does not know: read symbol/decimals on-chain, unpriced.
  await Promise.all(
    tokens
      .filter((t) => !out[t])
      .map(async (t) => {
        const [d, s] = await Promise.all([ethCall(chain, t, SEL.decimals), ethCall(chain, t, SEL.symbol).catch(() => '0x')])
        out[t] = { symbol: decodeAbiString(s) || shortAddress(t), decimals: Number(uint(words(d)[0])), price: 0 }
      })
  )
  return out
}

export async function fetchUniswapPositions(chain: UniswapChain, owner: string): Promise<UniswapPosition[]> {
  const count = Number(uint(words(await ethCall(chain, chain.positionManager, SEL.balanceOf + encAddress(owner)))[0]))
  const n = Math.min(count, MAX_POSITIONS_PER_CHAIN)
  if (!n) return []
  const ids = await Promise.all(
    Array.from({ length: n }, (_, i) =>
      ethCall(chain, chain.positionManager, SEL.tokenOfOwnerByIndex + encAddress(owner) + encUint(i)).then((r) => uint(words(r)[0]))
    )
  )
  const raw = await Promise.all(
    ids.map(async (id) => {
      const w = words(await ethCall(chain, chain.positionManager, SEL.positions + encUint(id)))
      return {
        id,
        token0: addr(w[2]).toLowerCase(),
        token1: addr(w[3]).toLowerCase(),
        fee: Number(uint(w[4])),
        tickLower: Number(int(w[5])),
        tickUpper: Number(int(w[6])),
        liquidity: uint(w[7]),
        owed0: uint(w[10]),
        owed1: uint(w[11])
      }
    })
  )
  // Closed positions (no liquidity, nothing owed) are history, not holdings.
  const open = raw.filter((p) => p.liquidity > 0n || p.owed0 > 0n || p.owed1 > 0n)
  if (!open.length) return []

  const poolKey = (p: (typeof open)[number]) => `${p.token0}-${p.token1}-${p.fee}`
  const pools = new Map<string, bigint>()
  await Promise.all(
    [...new Set(open.map(poolKey))].map(async (key) => {
      const p = open.find((x) => poolKey(x) === key)!
      const pool = addr(words(await ethCall(chain, chain.factory, SEL.getPool + encAddress(p.token0) + encAddress(p.token1) + encUint(p.fee)))[0])
      pools.set(key, uint(words(await ethCall(chain, pool, SEL.slot0))[0]))
    })
  )
  const info = await tokenInfo(chain, [...new Set(open.flatMap((p) => [p.token0, p.token1]))])

  return open.map((p) => {
    const t0 = info[p.token0]!
    const t1 = info[p.token1]!
    const { amount0, amount1, inRange } = positionAmounts(p.liquidity, p.tickLower, p.tickUpper, pools.get(poolKey(p)) ?? 0n)
    const a0 = (amount0 + Number(p.owed0)) / 10 ** t0.decimals
    const a1 = (amount1 + Number(p.owed1)) / 10 ** t1.decimals
    return {
      chain: chain.id,
      tokenId: p.id.toString(),
      pair: `${t0.symbol}/${t1.symbol}`,
      feeTier: p.fee / 10_000,
      token0: { address: p.token0, symbol: t0.symbol, amount: a0, price: t0.price },
      token1: { address: p.token1, symbol: t1.symbol, amount: a1, price: t1.price },
      tickLower: p.tickLower,
      tickUpper: p.tickUpper,
      inRange,
      usd: a0 * t0.price + a1 * t1.price
    }
  })
}

/** The chains a connection reads: one, or all five ('all', the default). */
export function uniswapChains(meta?: Record<string, string> | null): UniswapChain[] {
  const c = (meta?.chain ?? 'all').trim()
  if (c === 'all' || !c) return Object.values(UNISWAP_CHAINS)
  const one = UNISWAP_CHAINS[c]
  if (!one) throw new Error(`Uniswap: unsupported network '${c}'`)
  return [one]
}

async function allPositions(conn: ProviderConnection | null): Promise<UniswapPosition[]> {
  const owner = normalizeEvmAddress(conn?.apiKey || conn?.meta?.accountId || '')
  const settled = await Promise.allSettled(uniswapChains(conn?.meta).map((c) => fetchUniswapPositions(c, owner)))
  const ok = settled.flatMap((s) => (s.status === 'fulfilled' ? s.value : []))
  const failed = settled.filter((s) => s.status === 'rejected')
  if (failed.length === settled.length) throw (failed[0] as PromiseRejectedResult).reason
  return ok.sort((a, b) => b.usd - a.usd)
}

/** LP positions → per-token holdings (same token across positions merged). */
export function uniswapHoldings(positions: UniswapPosition[]): WalletHolding[] {
  const by = new Map<string, WalletHolding>()
  for (const p of positions) {
    for (const t of [p.token0, p.token1]) {
      const h = by.get(t.symbol) ?? { symbol: t.symbol, units: 0, price: t.price, usd: 0 }
      h.units += t.amount
      h.usd += t.amount * t.price
      by.set(t.symbol, h)
    }
  }
  return sortHoldings([...by.values()], 100)
}

export const uniswap: MarketProvider = {
  id: 'uniswap',
  name: 'Uniswap',
  description:
    "Uniswap v3 liquidity positions of a public address (watch-only, keyless; Ethereum, Arbitrum, OP Mainnet, Polygon, Base). ctx.data.venueGet({ provider: 'uniswap', path: '/positions' }) → [{ chain, tokenId, pair, feeTier, token0 { symbol, amount, price }, token1, tickLower, tickUpper, inRange, usd }]. ctx.data.account() / positions() give the underlying tokens as USD-valued holdings. Nothing can be swapped or withdrawn.",
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  ...noCandles('Uniswap'),
  async validate({ apiKey }): Promise<ValidateResult> {
    const address = normalizeEvmAddress(apiKey)
    // One cheap read proves the RPC answers for this address.
    await ethCall(UNISWAP_CHAINS.ethereum!, NPM, SEL.balanceOf + encAddress(address))
    const accounts: ConnectionAccount[] = [{ id: address, label: shortAddress(address), currency: 'USD' }]
    return { accounts }
  },
  async fetchAccount(conn): Promise<AccountSummary> {
    const owner = normalizeEvmAddress(conn?.apiKey || conn?.meta?.accountId || '')
    return walletAccountSummary('uniswap', owner, uniswapHoldings(await allPositions(conn)))
  },
  async fetchPositions(conn): Promise<Position[]> {
    return uniswapHoldings(await allPositions(conn)).map((h) => walletPosition('uniswap', h))
  },
  async restGet(params: VenueRestParams, conn): Promise<unknown> {
    if ((params.path || '').replace(/\/+$/, '') !== '/positions') throw new Error("Uniswap supports path '/positions'")
    return allPositions(conn)
  }
}
