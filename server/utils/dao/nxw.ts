// NXW on chain: build a mint (the buyer's payment → the DAO treasury and the matching
// NXW → the buyer, in ONE transaction), co-sign and broadcast it, read the mint
// history, and — on devnet only — a test-USDC faucet.
//
// The buyer pays in USDC (1:1, to the treasury's USDC account) or in SOL (at the live
// SOL/USD price, to the treasury's NATIVE account). Either way the same three
// instructions: the payment, the buyer's NXW account (opened idempotently), the mint.
//
// Atomicity is the safety: the server's mint-authority signature and the buyer's
// payment share one transaction, so NXW is never minted without the payment landing,
// and the payment never lands without the NXW. The DAO fee payer pays the fee (and the
// buyer's first NXW account), so a buyer needs only the USDC or SOL they pay with.
//
// The submit side trusts nothing it is handed: the transaction must still carry the
// mint authority's signature over exactly the bytes it built (any change breaks it),
// pay its fee from the DAO fee payer, and be, byte for byte, the mint the server
// re-derives from what it claims — payment into the treasury from the buyer, who is
// never one of the DAO's own keys, and nothing else.

import { PublicKey, SystemInstruction, SystemProgram, Transaction, type TransactionInstruction } from '@solana/web3.js'
import {
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToCheckedInstruction,
  createTransferCheckedInstruction,
  decodeMintToCheckedInstruction,
  decodeTransferCheckedInstruction,
  getAssociatedTokenAddressSync
} from '@solana/spl-token'
import type { DaoSettings } from './settings'
import { USDC_DECIMALS, daoKeys, treasuryAddresses } from './build'
import { feePayerKey, mintAuthorityKey } from './keys'
import { getBalance, getTokenBalance, getTokenSupply, latestBlockhash, recentSignatures, rpcCall, sendAndConfirm } from './chain'
import { daoError, txBytes } from './errors'
import { nxwLamports, nxwPriceSol } from './solPrice'
import { forgetNxwHolders } from './nxwHolders'
import { forgetTreasuryHistory } from './treasuryHistory'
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
/** A plain wallet's rent-exempt minimum: paying in SOL may empty a wallet, but not
 *  leave it with less than this (the runtime refuses the transfer). */
const WALLET_RENT_EXEMPT_LAMPORTS = 890_880n

export type NxwPay = 'usdc' | 'sol'

export function nxwMintKey(settings: DaoSettings): PublicKey {
  if (!settings.nxwMint) daoError(503, 'nxw_not_live')
  return new PublicKey(settings.nxwMint)
}

export async function nxwSupply(settings: DaoSettings): Promise<number> {
  const units = await getTokenSupply(settings.solana, nxwMintKey(settings).toBase58())
  return Number(units) / 10 ** NXW_DECIMALS
}

/** Every account a mint names that is the DAO's, not the buyer's. */
export interface NxwMintAccounts {
  mint: PublicKey
  usdcMint: PublicKey
  treasuryUsdc: PublicKey
  treasuryNative: PublicKey
  feePayer: PublicKey
  authority: PublicKey
}

export type NxwPayment = { pay: 'usdc'; usdcUnits: bigint } | { pay: 'sol'; lamports: bigint }

/** The mint, in order: the buyer's payment into the treasury, the buyer's NXW account,
 *  the NXW itself. Both build and submit derive it here, so they agree to the byte. */
export function nxwMintInstructions(a: NxwMintAccounts, owner: PublicKey, units: bigint, payment: NxwPayment): TransactionInstruction[] {
  const nxwTo = getAssociatedTokenAddressSync(a.mint, owner)
  const pay = payment.pay === 'sol'
    ? SystemProgram.transfer({ fromPubkey: owner, toPubkey: a.treasuryNative, lamports: payment.lamports })
    : createTransferCheckedInstruction(getAssociatedTokenAddressSync(a.usdcMint, owner), a.usdcMint, a.treasuryUsdc, owner, payment.usdcUnits, USDC_DECIMALS)
  return [
    pay,
    createAssociatedTokenAccountIdempotentInstruction(a.feePayer, nxwTo, owner, a.mint),
    createMintToCheckedInstruction(a.mint, nxwTo, a.authority, units, NXW_DECIMALS)
  ]
}

async function mintAccounts(settings: DaoSettings): Promise<NxwMintAccounts> {
  const keys = daoKeys(settings)
  const t = await treasuryAddresses(keys)
  return {
    mint: nxwMintKey(settings),
    usdcMint: keys.usdcMint,
    treasuryUsdc: t.treasuryUsdc,
    treasuryNative: t.treasuryNative,
    feePayer: feePayerKey(settings).publicKey,
    authority: mintAuthorityKey(settings).publicKey
  }
}

/** The DAO's own keys never buy: the fee payer co-signs every mint, so a "buyer" that IS
 *  the fee payer would have the DAO pay for someone's NXW. */
function isDaoKey(a: NxwMintAccounts, owner: PublicKey): boolean {
  return owner.equals(a.feePayer) || owner.equals(a.authority) || owner.equals(a.treasuryNative) || owner.equals(a.treasuryUsdc)
}

export type NxwBuilt =
  | { transaction: string; amount: number; usdc: number }
  | { transaction: string; amount: number; lamports: number; priceSol: number }

/** The unsigned-by-the-buyer mint: the payment, open the NXW account, mint NXW. */
export async function buildNxwMint(settings: DaoSettings, wallet: string, amount: number, pay: NxwPay = 'usdc'): Promise<NxwBuilt> {
  const mint = nxwMintKey(settings)
  if (!Number.isInteger(amount) || amount < 1 || amount > NXW_MAX_PER_MINT) daoError(400, 'invalid', 'amount')
  if (pay !== 'usdc' && pay !== 'sol') daoError(400, 'invalid', 'pay')
  let owner: PublicKey
  try {
    owner = new PublicKey(wallet)
  } catch {
    daoError(400, 'invalid', 'wallet')
  }
  // A program address can't sign for its payment (and has no NXW account to open).
  if (!PublicKey.isOnCurve(owner.toBytes())) daoError(400, 'invalid', 'wallet')

  const fee = feePayerKey(settings)
  const authority = mintAuthorityKey(settings)
  const accounts = await mintAccounts(settings)
  if (isDaoKey(accounts, owner)) daoError(400, 'invalid', 'wallet')
  const units = nxwUnits(amount)
  const capUnits = nxwUnits(NXW_OPEN_MINT_CAP)

  let payment: NxwPayment
  let quote: { usdc: number } | { lamports: number; priceSol: number }
  if (pay === 'sol') {
    const [supply, balance, sponsor, priceSol] = await Promise.all([
      getTokenSupply(settings.solana, mint.toBase58()),
      getBalance(settings.solana, owner.toBase58()),
      getBalance(settings.solana, fee.publicKey.toBase58()),
      nxwPriceSol()
    ])
    if (priceSol == null) daoError(503, 'price_unavailable')
    if (supply + units > capUnits) daoError(409, 'nxw_cap_reached')
    const lamports = nxwLamports(amount, priceSol)
    const left = BigInt(balance) - lamports
    if (left < 0n || (left > 0n && left < WALLET_RENT_EXEMPT_LAMPORTS)) daoError(400, 'insufficient_sol')
    if (sponsor < MIN_SPONSOR_LAMPORTS) daoError(503, 'sponsor_budget')
    payment = { pay: 'sol', lamports }
    quote = { lamports: Number(lamports), priceSol }
  } else {
    const usdcUnits = nxwUnits(amount * NXW_PRICE_USDC)
    const usdcFrom = getAssociatedTokenAddressSync(accounts.usdcMint, owner)
    const [supply, balance, sponsor] = await Promise.all([
      getTokenSupply(settings.solana, mint.toBase58()),
      getTokenBalance(settings.solana, usdcFrom.toBase58()),
      getBalance(settings.solana, fee.publicKey.toBase58())
    ])
    if (supply + units > capUnits) daoError(409, 'nxw_cap_reached')
    // Said now, plainly, rather than as a simulation warning inside Phantom.
    if (balance < usdcUnits) daoError(400, 'insufficient_usdc')
    if (sponsor < MIN_SPONSOR_LAMPORTS) daoError(503, 'sponsor_budget')
    payment = { pay: 'usdc', usdcUnits }
    quote = { usdc: amount * NXW_PRICE_USDC }
  }

  const { blockhash, lastValidBlockHeight } = await latestBlockhash(settings.solana)
  const tx = new Transaction({ feePayer: fee.publicKey, blockhash, lastValidBlockHeight })
  tx.add(...nxwMintInstructions(accounts, owner, units, payment))
  tx.partialSign(authority)
  return {
    transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64'),
    amount,
    ...quote
  }
}

/**
 * Is `tx` exactly a mint this server builds? null when it is, else why not (the
 * `detail` of the refusal). Reads the payment and the amount the transaction claims,
 * checks each against the DAO's accounts and limits, then re-derives the whole message
 * from them and requires the same bytes — so no instruction, account, signer or flag
 * can be added, dropped or swapped. What re-deriving can't pin (the lamports a SOL
 * quote came to) is pinned by the mint authority's signature, checked on submit.
 */
export function nxwMintCheck(tx: Transaction, a: NxwMintAccounts): string | null {
  const ixs = tx.instructions
  const last = ixs[ixs.length - 1]
  if (!last || !tx.recentBlockhash) return 'not an NXW mint'
  let units: bigint
  try {
    const m = decodeMintToCheckedInstruction(last, TOKEN_PROGRAM_ID)
    if (!m.keys.mint.pubkey.equals(a.mint) || !m.keys.authority.pubkey.equals(a.authority) || m.data.decimals !== NXW_DECIMALS) return 'not an NXW mint'
    units = m.data.amount
  } catch {
    return 'not an NXW mint'
  }
  if (ixs.length !== 3) return 'instructions'
  const one = 10n ** BigInt(NXW_DECIMALS)
  const whole = units / one
  if (units % one !== 0n || whole < 1n || whole > BigInt(NXW_MAX_PER_MINT)) return 'amount'

  const payIx = ixs[0]!
  let owner: PublicKey
  let payment: NxwPayment
  if (payIx.programId.equals(SystemProgram.programId)) {
    try {
      if (SystemInstruction.decodeInstructionType(payIx) !== 'Transfer') return 'payment'
      const t = SystemInstruction.decodeTransfer(payIx)
      if (!t.toPubkey.equals(a.treasuryNative)) return 'destination'
      owner = t.fromPubkey
      payment = { pay: 'sol', lamports: BigInt(t.lamports) }
    } catch {
      return 'payment'
    }
    if (payment.lamports <= 0n) return 'payment'
  } else if (payIx.programId.equals(TOKEN_PROGRAM_ID)) {
    try {
      const t = decodeTransferCheckedInstruction(payIx, TOKEN_PROGRAM_ID)
      if (!t.keys.destination.pubkey.equals(a.treasuryUsdc)) return 'destination'
      if (!t.keys.mint.pubkey.equals(a.usdcMint) || t.data.decimals !== USDC_DECIMALS) return 'payment'
      owner = t.keys.owner.pubkey
      payment = { pay: 'usdc', usdcUnits: t.data.amount }
    } catch {
      return 'payment'
    }
    if (payment.usdcUnits !== nxwUnits(Number(whole) * NXW_PRICE_USDC)) return 'payment'
  } else {
    return 'payment'
  }
  if (isDaoKey(a, owner)) return 'payer'

  let expected: Buffer
  try {
    const rebuilt = new Transaction()
    rebuilt.feePayer = a.feePayer
    rebuilt.recentBlockhash = tx.recentBlockhash
    rebuilt.add(...nxwMintInstructions(a, owner, units, payment))
    expected = rebuilt.serializeMessage()
  } catch {
    return 'instructions'
  }
  if (!expected.equals(tx.serializeMessage())) return 'instructions'
  // The payer is the buyer, and the buyer signed: the one signature the server can't make.
  if (!tx.signatures.find(s => s.publicKey.equals(owner))?.signature) return 'payer'
  return null
}

/** Co-sign a buyer-signed mint as the fee payer and broadcast it. */
export async function submitNxwMint(settings: DaoSettings, base64: unknown): Promise<string> {
  nxwMintKey(settings)
  const bytes = txBytes(base64)
  let tx: Transaction
  try {
    tx = Transaction.from(bytes)
  } catch {
    daoError(400, 'invalid', 'transaction')
  }
  const fee = feePayerKey(settings)
  const authority = mintAuthorityKey(settings)

  if (!tx.feePayer?.equals(fee.publicKey)) daoError(400, 'cosign_refused', 'fee payer')
  const authSig = tx.signatures.find(s => s.publicKey.equals(authority.publicKey))
  if (!authSig?.signature) daoError(400, 'cosign_refused', 'not built here')
  const refused = nxwMintCheck(tx, await mintAccounts(settings))
  if (refused) daoError(400, 'cosign_refused', refused)

  tx.partialSign(fee)
  // Every signature, the mint authority's included, over the bytes as they are now:
  // a transaction edited after it was built fails here.
  if (!tx.verifySignatures()) daoError(400, 'signature_invalid')

  const { signature, outcome } = await sendAndConfirm(settings.solana, tx)
  if (!outcome.ok) daoError(502, 'submit_failed', outcome.reason)
  historyCache = null
  forgetNxwHolders()
  forgetTreasuryHistory()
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
