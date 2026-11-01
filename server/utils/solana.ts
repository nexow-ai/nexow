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

/** Solana's own public endpoints (api.mainnet-beta / api.devnet / api.testnet). */
export function isPublicSolanaRpc(rpcUrl: string): boolean {
  try {
    return /^api\.[a-z-]+\.solana\.com$/i.test(new URL(rpcUrl).host)
  } catch {
    return false
  }
}

/**
 * Cluster + endpoint + mint for this deployment. Defaults to mainnet with Circle's
 * USDC; a staging environment sets NEXOW_SOLANA_CLUSTER=devnet to move play money.
 * NEXOW_SOLANA_RPC_URL points at whichever paid RPC provider the deployment uses —
 * the public endpoints below are a last resort and are aggressively rate-limited.
 *
 * ON CLOUDFLARE WORKERS THE PUBLIC ENDPOINTS DO NOT WORK AT ALL: Cloudflare adds a
 * `CF-Worker` header to every outbound fetch, and api.{mainnet-beta,devnet}.solana.com
 * answer any request carrying it with 403 "Your IP or provider is blocked from this
 * endpoint" (verified 2026-11-01 under workerd). A deployed Worker needs
 * NEXOW_SOLANA_RPC_URL; bun scripts and `nuxt dev` (Node) can use the public ones.
 */
export function solanaSettings(event: H3Event): SolanaSettings {
  return solanaSettingsFrom(name => readEventEnv(event, name))
}

/** The same settings from any env reader — for scheduled tasks, which have no request
 *  event (the DAO sync reads the Workers bag from globalThis.__env__). */
export function solanaSettingsFrom(read: (name: string) => string | undefined): SolanaSettings {
  const cluster: SolanaCluster =
    (read('NEXOW_SOLANA_CLUSTER') || '').trim().toLowerCase() === 'devnet'
      ? 'devnet'
      : 'mainnet-beta'
  return {
    cluster,
    rpcUrl:
      read('NEXOW_SOLANA_RPC_URL')
      || (cluster === 'devnet' ? DEVNET_RPC : MAINNET_RPC),
    usdcMint:
      read('NEXOW_USDC_MINT')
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
    const blocked = response.status === 403 && /blocked/i.test(await response.text().catch(() => ''))
    throw createError({
      statusCode: 502,
      statusMessage: blocked
        ? 'Solana RPC 403: the endpoint blocks this server (public Solana RPCs refuse Cloudflare Workers); set NEXOW_SOLANA_RPC_URL'
        : `Solana RPC ${response.status}`
    })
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
  /** The seller was paid but an upstream author owed a royalty was not. Distinct from
   *  `underpaid` because the buyer's money DID move and the shortfall is a specific
   *  recipient — the message has to be able to say which. */
  | 'royaltyUnpaid'

export type VerifyResult =
  | { ok: true; amountPaid: string; slot: number | null }
  | { ok: false; reason: VerifyFailure; recipient?: string }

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
  input: {
    signature: string
    orderId: string
    sellerWallet: string
    amount: number | string
    /**
     * The ROYALTY legs this order quoted, read back from marketplace_order_payouts —
     * never from the client. `amount` is the seller's own leg.
     *
     * Each is checked independently, because the buyer's transaction is only the
     * payment it was quoted as if every recipient actually got their share. A
     * transaction that pays the seller in full and skips an upstream author is not a
     * partial success to be waved through: it is a payment that did not do what it said,
     * and settling it would hand over the asset while quietly cancelling the royalty.
     */
    royalties?: { wallet: string; amount: number | string }[]
  }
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

  // FOLD BY ADDRESS before comparing. Two legs can name the same wallet (one account
  // appearing twice in a lineage, or a seller who is also an ancestor), and on chain
  // that is a single balance — so checking each leg separately against "how much did
  // this address gain" would count one credit twice and pass a payment that was short.
  const owed = new Map<string, bigint>()
  const add = (wallet: string, amount: number | string) => {
    owed.set(wallet, (owed.get(wallet) ?? 0n) + toBaseUnits(amount))
  }
  add(input.sellerWallet, input.amount)
  for (const leg of input.royalties ?? []) add(leg.wallet, leg.amount)

  let total = 0n
  for (const [wallet, expected] of owed) {
    const credited = creditedAmount(result, wallet, settings.usdcMint)
    if (credited <= 0n) {
      // Nothing of OUR mint reached them. Distinguish "paid the wrong token" from
      // "paid the wrong person" so the message can be useful, and name the recipient
      // when it is an upstream author rather than the seller.
      const anyMint = (result.meta?.postTokenBalances ?? []).some((b) => b.owner === wallet)
      if (wallet === input.sellerWallet) {
        return { ok: false, reason: anyMint ? 'wrongMint' : 'wrongRecipient', recipient: wallet }
      }
      return { ok: false, reason: anyMint ? 'wrongMint' : 'royaltyUnpaid', recipient: wallet }
    }
    if (credited < expected) {
      return {
        ok: false,
        reason: wallet === input.sellerWallet ? 'underpaid' : 'royaltyUnpaid',
        recipient: wallet
      }
    }
    total += credited
  }

  return { ok: true, amountPaid: total.toString(), slot: result.slot ?? null }
}
