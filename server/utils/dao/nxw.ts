// NXW on chain: build a mint (the buyer's USDC → the DAO treasury and the same amount
// of NXW → the buyer, in ONE transaction), co-sign and broadcast it, read the mint
// history, and — on devnet only — a test-USDC faucet.
//
// Atomicity is the safety: the server's mint-authority signature and the buyer's USDC
// transfer share one transaction, so NXW is never minted without the payment landing,
// and the payment never lands without the NXW. The DAO fee payer pays the fee (and the
// buyer's first NXW account), so a buyer needs only USDC.
//
// The submit side trusts nothing it is handed: the transaction must still carry the
// mint authority's signature over exactly the bytes it built (any change breaks it),
// pay its fee from the DAO fee payer, and mint NXW.

import { PublicKey, Transaction } from '@solana/web3.js'
import {
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToCheckedInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync
} from '@solana/spl-token'
import type { DaoSettings } from './settings'
import { USDC_DECIMALS, daoKeys, treasuryAddresses } from './build'
import { feePayerKey, mintAuthorityKey } from './keys'
import { getBalance, getTokenBalance, getTokenSupply, latestBlockhash, recentSignatures, rpcCall, sendAndConfirm } from './chain'
import { daoError, txBytes } from './errors'
import {
  NXW_DECIMALS,
  NXW_FAUCET_USDC,
  NXW_MAX_PER_MINT,
  NXW_OPEN_MINT_CAP,
  NXW_PRICE_USDC,
  nxwUnits,
  type NxwMintEvent
} from '../../../app/dao/nxw'

/** Below this the fee payer stops sponsoring mints (it also funds member votes). */
const MIN_SPONSOR_LAMPORTS = 50_000_000

export function nxwMintKey(settings: DaoSettings): PublicKey {
  if (!settings.nxwMint) daoError(503, 'nxw_not_live')
  return new PublicKey(settings.nxwMint)
}

export async function nxwSupply(settings: DaoSettings): Promise<number> {
  const units = await getTokenSupply(settings.solana, nxwMintKey(settings).toBase58())
  return Number(units) / 10 ** NXW_DECIMALS
}

/** The unsigned-by-the-buyer mint: transfer USDC, open the NXW account, mint NXW. */
export async function buildNxwMint(settings: DaoSettings, wallet: string, amount: number): Promise<{ transaction: string; amount: number; usdc: number }> {
  const mint = nxwMintKey(settings)
  if (!Number.isInteger(amount) || amount < 1 || amount > NXW_MAX_PER_MINT) daoError(400, 'invalid', 'amount')
  let owner: PublicKey
  try {
    owner = new PublicKey(wallet)
  } catch {
    daoError(400, 'invalid', 'wallet')
  }

  const keys = daoKeys(settings)
  const fee = feePayerKey(settings)
  const authority = mintAuthorityKey(settings)
  const units = nxwUnits(amount)
  const usdcUnits = nxwUnits(amount * NXW_PRICE_USDC)
  const usdcFrom = getAssociatedTokenAddressSync(keys.usdcMint, owner)
  const nxwTo = getAssociatedTokenAddressSync(mint, owner)

  const [supply, balance, sponsor, t] = await Promise.all([
    getTokenSupply(settings.solana, mint.toBase58()),
    getTokenBalance(settings.solana, usdcFrom.toBase58()),
    getBalance(settings.solana, fee.publicKey.toBase58()),
    treasuryAddresses(keys)
  ])
  if (supply + units > nxwUnits(NXW_OPEN_MINT_CAP)) daoError(409, 'nxw_cap_reached')
  // Said now, plainly, rather than as a simulation warning inside Phantom.
  if (balance < usdcUnits) daoError(400, 'insufficient_usdc')
  if (sponsor < MIN_SPONSOR_LAMPORTS) daoError(503, 'sponsor_budget')

  const { blockhash, lastValidBlockHeight } = await latestBlockhash(settings.solana)
  const tx = new Transaction({ feePayer: fee.publicKey, blockhash, lastValidBlockHeight })
  tx.add(
    createTransferCheckedInstruction(usdcFrom, keys.usdcMint, t.treasuryUsdc, owner, usdcUnits, USDC_DECIMALS),
    createAssociatedTokenAccountIdempotentInstruction(fee.publicKey, nxwTo, owner, mint),
    createMintToCheckedInstruction(mint, nxwTo, authority.publicKey, units, NXW_DECIMALS)
  )
  tx.partialSign(authority)
  return {
    transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64'),
    amount,
    usdc: amount * NXW_PRICE_USDC
  }
}

/** Co-sign a buyer-signed mint as the fee payer and broadcast it. */
export async function submitNxwMint(settings: DaoSettings, base64: unknown): Promise<string> {
  const mint = nxwMintKey(settings)
  const tx = Transaction.from(txBytes(base64))
  const fee = feePayerKey(settings)
  const authority = mintAuthorityKey(settings)

  if (!tx.feePayer?.equals(fee.publicKey)) daoError(400, 'cosign_refused', 'fee payer')
  const authSig = tx.signatures.find(s => s.publicKey.equals(authority.publicKey))
  if (!authSig?.signature) daoError(400, 'cosign_refused', 'not built here')
  const mintsNxw = tx.instructions.some(ix => ix.programId.equals(TOKEN_PROGRAM_ID) && ix.keys[0]?.pubkey.equals(mint))
  if (!mintsNxw) daoError(400, 'cosign_refused', 'not an NXW mint')

  tx.partialSign(fee)
  // Every signature, the mint authority's included, over the bytes as they are now:
  // a transaction edited after it was built fails here.
  if (!tx.verifySignatures()) daoError(400, 'signature_invalid')

  const { signature, outcome } = await sendAndConfirm(settings.solana, tx)
  if (!outcome.ok) daoError(502, 'submit_failed', outcome.reason)
  historyCache = null
  return signature
}

/** Devnet only: 100 test USDC to a wallet, so testers can mint. */
export async function nxwFaucet(settings: DaoSettings, wallet: string): Promise<string> {
  if (settings.solana.cluster !== 'devnet') daoError(403, 'faucet_unavailable')
  let owner: PublicKey
  try {
    owner = new PublicKey(wallet)
  } catch {
    daoError(400, 'invalid', 'wallet')
  }
  const keys = daoKeys(settings)
  const fee = feePayerKey(settings)
  const authority = mintAuthorityKey(settings)
  const ata = getAssociatedTokenAddressSync(keys.usdcMint, owner)
  const { blockhash, lastValidBlockHeight } = await latestBlockhash(settings.solana)
  const tx = new Transaction({ feePayer: fee.publicKey, blockhash, lastValidBlockHeight })
  tx.add(
    createAssociatedTokenAccountIdempotentInstruction(fee.publicKey, ata, owner, keys.usdcMint),
    createMintToCheckedInstruction(keys.usdcMint, ata, authority.publicKey, nxwUnits(NXW_FAUCET_USDC), USDC_DECIMALS)
  )
  tx.sign(fee, authority)
  try {
    const { signature, outcome } = await sendAndConfirm(settings.solana, tx)
    if (!outcome.ok) daoError(502, 'faucet_unavailable', outcome.reason)
    return signature
  } catch (err) {
    // The deployment's USDC mint isn't ours to mint (Circle's devnet USDC, say).
    if ((err as { statusCode?: number }).statusCode) throw err
    daoError(502, 'faucet_unavailable')
  }
}

// --- history ---------------------------------------------------------------------

interface ParsedIx { program?: string; parsed?: { type?: string; info?: Record<string, unknown> } }
interface ParsedTx {
  blockTime: number | null
  meta: { err: unknown; postTokenBalances?: { accountIndex: number; mint: string; owner?: string }[]; innerInstructions?: { instructions: ParsedIx[] }[] } | null
  transaction: { message: { instructions: ParsedIx[]; accountKeys: { pubkey: string }[] } }
}

let historyCache: { mint: string; at: number; events: NxwMintEvent[] } | null = null
const HISTORY_TTL_MS = 60_000
const HISTORY_LIMIT = 60

/** The latest mints of NXW, oldest first, read from the chain (cached a minute). */
export async function nxwHistory(settings: DaoSettings): Promise<NxwMintEvent[]> {
  const mint = nxwMintKey(settings).toBase58()
  if (historyCache && historyCache.mint === mint && Date.now() - historyCache.at < HISTORY_TTL_MS) return historyCache.events
  const sigs = (await recentSignatures(settings.solana, mint, HISTORY_LIMIT)).filter(s => !s.err)
  const events: NxwMintEvent[] = []
  for (let i = 0; i < sigs.length; i += 8) {
    const batch = sigs.slice(i, i + 8)
    const txs = await Promise.all(batch.map(s => rpcCall<ParsedTx | null>(settings.solana, 'getTransaction', [
      s.signature,
      { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }
    ]).catch(() => null)))
    txs.forEach((tx, j) => {
      if (!tx || tx.meta?.err) return
      const ixs = [...tx.transaction.message.instructions, ...(tx.meta?.innerInstructions ?? []).flatMap(x => x.instructions)]
      let raw = 0n
      for (const ix of ixs) {
        const type = ix.parsed?.type
        const info = ix.parsed?.info
        if (ix.program !== 'spl-token' || (type !== 'mintTo' && type !== 'mintToChecked') || info?.mint !== mint) continue
        const amount = typeof info.amount === 'string' ? info.amount : (info.tokenAmount as { amount?: string } | undefined)?.amount
        if (amount) raw += BigInt(amount)
      }
      if (!raw) return
      const owner = tx.meta?.postTokenBalances?.find(b => b.mint === mint)?.owner ?? null
      events.push({
        signature: batch[j]!.signature,
        t: (tx.blockTime ?? batch[j]!.blockTime ?? Math.floor(Date.now() / 1000)) * 1000,
        amount: Number(raw) / 10 ** NXW_DECIMALS,
        wallet: owner
      })
    })
  }
  events.sort((a, b) => a.t - b.t)
  historyCache = { mint, at: Date.now(), events }
  return events
}
