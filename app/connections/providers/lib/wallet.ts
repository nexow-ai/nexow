// Shared shapes for the watch-only WALLET connectors (MetaMask, Phantom). A
// wallet "connection" is one PUBLIC address — no key, no signing, no transfers —
// so the whole surface is read-only account/positions. Chains differ in how
// balances are fetched (Blockscout for EVM, Jupiter for Solana), but a fetched
// holding maps to the normalized AccountSummary / Position shapes identically,
// so that mapping lives here instead of being duplicated per adapter.

import type { AccountSummary, Position } from '~/connections/contract'

/** One asset held by a wallet, normalized across chains. */
export interface WalletHolding {
  /** Ticker symbol (or a shortened mint/contract for unknown tokens). */
  symbol: string
  /** Token units held. */
  units: number
  /** USD price per unit — 0 when no public price is available. */
  price: number
  /** USD value of the holding (units × price). */
  usd: number
  /** True for the chain's native coin (ETH / SOL / POL …). */
  native?: boolean
}

/** A short 0x1234…abcd / Ab3f…9kQz label for an address. */
export function shortAddress(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a
}

/** Largest-first (by USD value, then units for unpriced tokens), capped. The cap
 *  keeps airdrop-dusted wallets from turning the positions list into noise. */
export function sortHoldings(holdings: WalletHolding[], cap: number): WalletHolding[] {
  return [...holdings].sort((a, b) => b.usd - a.usd || b.units - a.units).slice(0, Math.max(cap, 1))
}

/** Wallet holdings → the normalized account summary. On-chain data has no cost
 *  basis, so P/L is honestly 0 rather than a guess; `balance` is the native-coin
 *  sleeve and `nav` the whole portfolio's USD value. Margin does not apply.
 *
 *  `balance` SUMS every native row, because an all-chains EVM read merges into
 *  several of them (ETH + POL + xDAI — only same-symbol rows merge). This used
 *  to be a `.find()`, which silently reported just the largest one: the same
 *  wallet answered a different balance through ctx.data.account() than through
 *  the bots' fetchEvmWalletSnapshot, which always summed. The sum is the
 *  intended meaning — see the matching comment in lib/evmWallet.ts. */
export function walletAccountSummary(provider: string, address: string, holdings: WalletHolding[]): AccountSummary {
  const nav = holdings.reduce((s, h) => s + h.usd, 0)
  const nativeUsd = holdings.filter((h) => h.native).reduce((s, h) => s + h.usd, 0)
  return {
    provider,
    accountId: address,
    currency: 'USD',
    balance: nativeUsd,
    nav,
    unrealizedPL: 0,
    realizedPL: 0,
    marginUsed: 0,
    marginAvailable: 0,
    openPositionCount: holdings.length,
    openTradeCount: holdings.length
  }
}

/** One holding → a normalized position. Wallets only hold assets (no shorts), so
 *  side is long; `averagePrice` carries the CURRENT price (cost basis unknown
 *  on-chain) and `marginUsed` the capital at work, mirroring polymarket. */
export function walletPosition(provider: string, h: WalletHolding): Position {
  return {
    provider,
    symbol: h.symbol,
    units: h.units,
    side: h.units > 0 ? 'long' : 'flat',
    averagePrice: h.price,
    unrealizedPL: 0,
    realizedPL: 0,
    marginUsed: h.usd
  }
}

/** Normalize an upstream fetch failure to a human-readable Error. */
export function walletErr(err: unknown, fallback: string): Error {
  const e = err as { data?: { message?: string; error?: string }; statusMessage?: string; message?: string }
  return new Error(e.data?.message || e.data?.error || e.statusMessage || e.message || fallback)
}
