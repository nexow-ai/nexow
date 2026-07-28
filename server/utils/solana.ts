// Server-side Solana access: which cluster this deployment settles on, and the
// verification that turns a transaction signature into "yes, this order was paid".
//
// The trust boundary lives here. A buyer's browser tells us "I sent signature X for
// order Y", and NOTHING in that claim is taken at face value — the chain is asked
// what actually happened, and the answer has to satisfy four things at once:
//
//   1. the transaction succeeded (meta.err is null) and is confirmed
//   2. it carries the order's memo, so it settles THIS order and not another
//      payment to the same seller
//   3. the seller's USDC balance went UP by at least the quoted amount
//   4. the mint moved is the USDC this deployment recognises
//
// (3) is read from the transaction's own pre/post token balances rather than from
// instruction decoding, which makes it robust to however the wallet chose to build
// the transfer — token-2022, multiple hops, an ATA created in the same transaction.

import type { H3Event } from 'h3'
import { readEventEnv } from './runtimeEnv'
import { USDC_MINT_DEVNET, USDC_MINT_MAINNET, memoMatchesOrder, toBaseUnits } from '../../app/marketplace/usdc'

export type SolanaCluster = 'mainnet-beta' | 'devnet'

export interface SolanaSettings {
  cluster: SolanaCluster
  rpcUrl: string
  usdcMint: string
}

const MAINNET_RPC = 'https://api.mainnet-beta.solana.com'
const DEVNET_RPC = 'https://api.devnet.solana.com'

/**
 * Cluster + endpoint + mint for this deployment. Defaults to mainnet with Circle's
 * USDC; a staging environment sets NEXOW_SOLANA_CLUSTER=devnet to move play money.
 * NEXOW_SOLANA_RPC_URL points at whichever paid RPC provider the deployment uses —
 * the public endpoints below are a last resort and are aggressively rate-limited.
 */
export function solanaSettings(event: H3Event): SolanaSettings {
  const cluster: SolanaCluster =
    (readEventEnv(event, 'NEXOW_SOLANA_CLUSTER') || '').trim().toLowerCase() === 'devnet'
      ? 'devnet'
      : 'mainnet-beta'
  return {
    cluster,
    rpcUrl:
      readEventEnv(event, 'NEXOW_SOLANA_RPC_URL')
      || (cluster === 'devnet' ? DEVNET_RPC : MAINNET_RPC),
    usdcMint:
      readEventEnv(event, 'NEXOW_USDC_MINT')
      || (cluster === 'devnet' ? USDC_MINT_DEVNET : USDC_MINT_MAINNET)
  }
}

/** One JSON-RPC round trip. Throws on transport failure; RPC-level errors come back
 *  in the `error` field for the caller to interpret. */
export async function solanaRpc<T = unknown>(
  settings: SolanaSettings,
  method: string,
  params: unknown[]
): Promise<{ result?: T; error?: { code: number; message: string } }> {
  const response = await fetch(settings.rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
  if (!response.ok) {
    throw createError({ statusCode: 502, statusMessage: `Solana RPC ${response.status}` })
  }
  return (await response.json()) as { result?: T; error?: { code: number; message: string } }
}

interface TokenBalance {
  accountIndex: number
  mint: string
  owner?: string
  uiTokenAmount: { amount: string; decimals: number }
}

interface ParsedTransaction {
  meta?: {
    err: unknown
    logMessages?: string[]
    preTokenBalances?: TokenBalance[]
    postTokenBalances?: TokenBalance[]
  } | null
  transaction?: {
    message?: {
      instructions?: { program?: string; programId?: string; parsed?: unknown }[]
      accountKeys?: { pubkey: string }[]
    }
  }
  blockTime?: number | null
  slot?: number
}

/** Why a verification came back negative, in codes the client can translate. */
export type VerifyFailure =
  | 'notFound'
  | 'failedOnChain'
  | 'memoMismatch'
  | 'wrongMint'
  | 'underpaid'
  | 'wrongRecipient'

export type VerifyResult =
  | { ok: true; amountPaid: string; slot: number | null }
  | { ok: false; reason: VerifyFailure }

/** Every memo this transaction carried, from both the parsed instructions and the
 *  log lines (wallets and RPC providers disagree about which one is populated). */
function memosOf(tx: ParsedTransaction): string {
  const parts: string[] = []
  for (const log of tx.meta?.logMessages ?? []) {
    if (log.includes('Memo')) parts.push(log)
  }
  for (const ix of tx.transaction?.message?.instructions ?? []) {
    if (ix.program === 'spl-memo' && typeof ix.parsed === 'string') parts.push(ix.parsed)
  }
  return parts.join('\n')
}

/** How much of `mint` the account owned by `owner` gained in this transaction. */
export function creditedAmount(tx: ParsedTransaction, owner: string, mint: string): bigint {
  const key = (b: TokenBalance) => `${b.accountIndex}`
  const before = new Map<string, bigint>()
  for (const b of tx.meta?.preTokenBalances ?? []) {
    if (b.mint !== mint || b.owner !== owner) continue
    before.set(key(b), BigInt(b.uiTokenAmount.amount || '0'))
  }
  let gained = 0n
  for (const b of tx.meta?.postTokenBalances ?? []) {
    if (b.mint !== mint || b.owner !== owner) continue
    gained += BigInt(b.uiTokenAmount.amount || '0') - (before.get(key(b)) ?? 0n)
  }
  return gained
}

/**
 * Ask the chain whether `signature` settles this order. Returns a reason instead of
 * throwing for every "no", so the caller can tell a buyer what to do about it.
 *
 * `finalized` is deliberately NOT required: a confirmed transaction on Solana is
 * already economically settled, and making a buyer stare at a spinner for another
 * ~13 seconds to unlock a download they have paid for is worse than the vanishingly
 * small fork risk on a payment this size.
 */
export async function verifyUsdcPayment(
  settings: SolanaSettings,
  input: { signature: string; orderId: string; sellerWallet: string; amount: number | string }
): Promise<VerifyResult> {
  const { result } = await solanaRpc<ParsedTransaction | null>(settings, 'getTransaction', [
    input.signature,
    { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }
  ])
  if (!result) return { ok: false, reason: 'notFound' }
  if (result.meta?.err) return { ok: false, reason: 'failedOnChain' }

  if (!memoMatchesOrder(memosOf(result), input.orderId)) {
    return { ok: false, reason: 'memoMismatch' }
  }

  const expected = toBaseUnits(input.amount)
  const credited = creditedAmount(result, input.sellerWallet, settings.usdcMint)
  if (credited <= 0n) {
    // Nothing of OUR mint reached the seller. Distinguish "paid the wrong token" from
    // "paid the wrong person" so the message can be useful.
    const anyMint = (result.meta?.postTokenBalances ?? []).some((b) => b.owner === input.sellerWallet)
    return { ok: false, reason: anyMint ? 'wrongMint' : 'wrongRecipient' }
  }
  if (credited < expected) return { ok: false, reason: 'underpaid' }

  return { ok: true, amountPaid: credited.toString(), slot: result.slot ?? null }
}
