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
