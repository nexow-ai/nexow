// The money primitives of the paid marketplace: USDC amounts, Solana addresses and
// the memo that ties an on-chain transfer back to an order.
//
// Pure and dependency-free on purpose — the browser wallet code, the server
// verifier and the UI all agree on these rules, and all three are easier to trust
// when the arithmetic lives in one tested place.
//
// USDC is a 6-decimal SPL token, so every amount crosses the wire as an INTEGER of
// base units (20 USDC = 20_000_000). Nothing here uses floating point for that
// conversion: 0.1 + 0.2 problems are annoying in a chart and unacceptable in a
// payment, so the parser walks the decimal string.

/** USDC's on-chain precision. */
export const USDC_DECIMALS = 6

/** Mainnet USDC (Circle). Overridable per deployment for devnet testing. */
export const USDC_MINT_MAINNET = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

/** Devnet USDC, for a staging deployment that shouldn't move real money. */
export const USDC_MINT_DEVNET = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'

/** Highest price a listing may carry (mirrors the DB check constraint). */
export const MAX_PRICE_USDC = 100000

/** Solana's Memo program — how an order id rides along with the transfer. */
export const MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'

/**
 * A price as the user typed it, normalized to at most 2 decimals, or null when it
 * isn't a usable price. Zero is a valid answer (it means "free") — callers decide
 * whether that's allowed in their context.
 */
export function parsePrice(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined) return null
  const raw = String(input).trim().replace(',', '.')
  if (!raw) return null
  if (!/^\d{1,7}(\.\d{0,6})?$/.test(raw)) return null
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0 || value > MAX_PRICE_USDC) return null
  return Math.round(value * 100) / 100
}

/**
 * Decimal USDC → integer base units, without going through binary floating point.
 * Throws on anything that isn't a clean non-negative decimal, because a wrong
 * amount here is money.
 */
export function toBaseUnits(amount: number | string, decimals = USDC_DECIMALS): bigint {
  const raw = String(amount).trim()
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new Error(`not a decimal amount: ${raw}`)
  const [whole = '0', fraction = ''] = raw.split('.')
  if (fraction.length > decimals) {
    // More precision than the token has: refuse rather than silently truncate.
    if (/[1-9]/.test(fraction.slice(decimals))) {
      throw new Error(`amount has more than ${decimals} decimals: ${raw}`)
    }
  }
  const padded = fraction.slice(0, decimals).padEnd(decimals, '0')
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(padded || '0')
}

/** Integer base units → a decimal number (for display and comparison). */
export function fromBaseUnits(units: bigint | number | string, decimals = USDC_DECIMALS): number {
  const value = typeof units === 'bigint' ? units : BigInt(String(units).split('.')[0] || '0')
  const divisor = 10n ** BigInt(decimals)
  const whole = value / divisor
  const rest = value % divisor
  return Number(whole) + Number(rest) / Number(divisor)
}

/** `20` → `"20 USDC"`, `19.5` → `"19.50 USDC"`. Whole prices read cleaner without
 *  trailing zeros; anything with cents keeps both digits so it reads as money. */
export function formatUsdc(amount: number): string {
  const rounded = Math.round(amount * 100) / 100
  return `${Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2)} USDC`
}

/** Shape check for a base58 Solana address (32 bytes → 32-44 base58 chars). Cheap
 *  and offline: the authoritative test is whether a transfer to it lands. */
export function isSolanaAddress(value: string | null | undefined): boolean {
  const raw = (value ?? '').trim()
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw)
}

/** `7xKX…9pQr` — an address short enough for a card without losing its identity. */
export function shortAddress(value: string, lead = 4, tail = 4): string {
  const raw = (value ?? '').trim()
  return raw.length <= lead + tail + 1 ? raw : `${raw.slice(0, lead)}…${raw.slice(-tail)}`
}

/**
 * The memo a payment carries so the verifier can prove WHICH order a transfer
 * settles. Short, unambiguous, and cheap to match in a transaction's logs.
 */
export function orderMemo(orderId: string): string {
  return `nexow:${orderId}`
}

/** True when a transaction's memo text settles this order. Memo programs surface
 *  the text in several shapes (raw, or wrapped in `Program log: Memo (len N): "…"`),
 *  so match on containment rather than equality. */
export function memoMatchesOrder(memo: string | null | undefined, orderId: string): boolean {
  if (!memo || !orderId) return false
  return memo.includes(orderMemo(orderId))
}

// ---------------------------------------------------------------------------------
// The split
// ---------------------------------------------------------------------------------

/** Highest royalty an author may attach to what they publish (basis points). */
export const MAX_ROYALTY_BPS = 3000

/** Most legs one payment may carry (mirrors marketplace_royalty_chain's cap plus the
 *  seller, plus the DAO treasury leg from 0180). Bounded because every leg costs
 *  transaction bytes and can cost the buyer an account rent. */
export const MAX_PAYOUT_LEGS = 6

/**
 * One recipient of one payment, exactly as create_marketplace_order quoted it.
 *
 * The client never computes a split — it renders and pays one. The amounts come from
 * the server, the verifier re-reads them from the same rows, and the buyer's single
 * transaction has to satisfy every leg or the order does not settle.
 */
export interface PayoutLeg {
  /** 'seller' is the remainder; 'royalty' is an upstream author's claim; 'dao' is the
   *  marketplace fee the DAO voted for, paid to the on-chain treasury ON TOP of the
   *  price (0180) — the seller and royalties are computed from the price unchanged. */
  kind: 'seller' | 'royalty' | 'dao'
  wallet: string
  /** Display name of the recipient (may be empty for an account with no username). */
  username: string
  amountUsdc: number
  /** Basis points this leg represents. 0 for the seller — it is a remainder, not a rate. */
  bps: number
  /** Distance up the lineage: 1 is the immediate parent. 0 for the seller. */
  depth: number
}

/** Percent, for display: 1000 bps → 10. */
export function bpsToPercent(bps: number): number {
  return Math.round((bps / 100) * 100) / 100
}

export function percentToBps(percent: number): number {
  return Math.max(0, Math.min(MAX_ROYALTY_BPS, Math.round(percent * 100)))
}

/**
 * Read the `payouts` array off an order quote, dropping anything unusable.
 *
 * Defensive because this is the one place a malformed or truncated quote could turn
 * into a transaction that pays the wrong person (or nobody). A leg without a valid
 * address or a positive amount is not a leg, and a quote that survives with no seller
 * leg at all is rejected by the caller rather than silently paid.
 */
export function parsePayouts(value: unknown): PayoutLeg[] {
  if (!Array.isArray(value)) return []
  const out: PayoutLeg[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const kind = r.kind === 'royalty' ? 'royalty' : r.kind === 'seller' ? 'seller' : r.kind === 'dao' ? 'dao' : null
    const wallet = typeof r.wallet === 'string' ? r.wallet.trim() : ''
    const amountUsdc = Number(r.amountUsdc ?? 0)
    if (!kind || !isSolanaAddress(wallet)) continue
    if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) continue
    out.push({
      kind,
      wallet,
      username: typeof r.username === 'string' ? r.username : '',
      amountUsdc: Math.round(amountUsdc * 100) / 100,
      bps: Number.isFinite(Number(r.bps)) ? Number(r.bps) : 0,
      depth: Number.isFinite(Number(r.depth)) ? Number(r.depth) : 0
    })
    if (out.length >= MAX_PAYOUT_LEGS) break
  }
  return out
}

/**
 * COMBINE legs that pay the same address, in base units.
 *
 * Two recipients can legitimately share a wallet — the same person publishing under
 * one payout address at two points in a lineage, or an author who is also an ancestor
 * through a different branch. On chain those are one balance, so a verifier checking
 * each leg separately against "how much did this address gain" would count the same
 * credit twice and pass a payment that was short. Folding first is what makes the
 * check mean what it says.
 */
export function mergeLegsByWallet(legs: PayoutLeg[]): { wallet: string; units: bigint }[] {
  const byWallet = new Map<string, bigint>()
  for (const leg of legs) {
    byWallet.set(leg.wallet, (byWallet.get(leg.wallet) ?? 0n) + toBaseUnits(leg.amountUsdc))
  }
  return [...byWallet].map(([wallet, units]) => ({ wallet, units }))
}

/** Total of every leg, in base units — what the buyer actually spends. */
export function payoutTotalUnits(legs: PayoutLeg[]): bigint {
  return legs.reduce((sum, leg) => sum + toBaseUnits(leg.amountUsdc), 0n)
}

/** Solana explorer link for a settled payment (cluster query only off mainnet). */
export function explorerTxUrl(signature: string, cluster: 'mainnet-beta' | 'devnet' = 'mainnet-beta'): string {
  const suffix = cluster === 'mainnet-beta' ? '' : `?cluster=${cluster}`
  return `https://solscan.io/tx/${signature}${suffix}`
}

/** Explorer link for a WALLET. A listing page names the address a purchase pays;
 *  being able to look it up is what makes that claim checkable rather than a
 *  string on a page. */
export function explorerAddressUrl(
  address: string,
  cluster: 'mainnet-beta' | 'devnet' = 'mainnet-beta'
): string {
  const suffix = cluster === 'mainnet-beta' ? '' : `?cluster=${cluster}`
  return `https://solscan.io/account/${address}${suffix}`
}
