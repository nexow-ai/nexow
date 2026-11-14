// @vitest-environment node
//
// Minting NXW: one transaction the server builds (payment → treasury, NXW → buyer),
// pre-signed by the mint authority, signed by the buyer, co-signed and broadcast by the
// fee payer. With SOL the payment is a SystemProgram transfer to the treasury's NATIVE
// account at the live price. Submit must take exactly that and nothing else: each
// refusal case forges one property of a real mint and must not reach the chain.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import { Keypair, PublicKey, SystemInstruction, SystemProgram, Transaction, type TransactionInstruction } from '@solana/web3.js'
import { TOKEN_PROGRAM_ID, decodeMintToCheckedInstruction, decodeTransferCheckedInstruction } from '@solana/spl-token'
import {
  buildNxwMint,
  nxwMintCheck,
  nxwMintInstructions,
  submitNxwMint,
  type NxwMintAccounts
} from '../../../server/utils/dao/nxw'
import { daoKeys, treasuryAddresses } from '../../../server/utils/dao/build'
import { __resetSolPriceForTests } from '../../../server/utils/dao/solPrice'
import { NXW_MAX_PER_MINT, NXW_OPEN_MINT_CAP } from '~/dao/nxw'
import {
  BLOCKHASH,
  authority,
  coinbaseBody,
  daoFixtureSettings,
  feePayer,
  hermesBody,
  nxwMint,
  stubNet,
  usdcMint,
  type FakeNet
} from './nxwFixture'

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).createError = createError
})

const settings = daoFixtureSettings()
const buyer = Keypair.generate()
const attacker = Keypair.generate()
/** SOL at $145.23 → 1e9 / 145.23 = 6 885 629.7 lamports per NXW, rounded UP. */
const LAMPORTS_PER_NXW = 6_885_630
const PRICE_SOL = LAMPORTS_PER_NXW / 1e9

let accounts: NxwMintAccounts
let net: FakeNet
let sent: Transaction[]

beforeAll(async () => {
  const t = await treasuryAddresses(daoKeys(settings))
  accounts = {
    mint: nxwMint,
    usdcMint,
    treasuryUsdc: t.treasuryUsdc,
    treasuryNative: t.treasuryNative,
    feePayer: feePayer.publicKey,
    authority: authority.publicKey
  }
})

function chain(over: { supply?: bigint; buyerLamports?: number; usdcUnits?: bigint; sponsorLamports?: number } = {}): FakeNet {
  sent = []
  return stubNet({
    hermes: hermesBody('14523000000', -8),
    rpc: {
      getTokenSupply: () => ({ value: { amount: String(over.supply ?? 0n) } }),
      getBalance: ([address]) => ({ value: address === feePayer.publicKey.toBase58() ? over.sponsorLamports ?? 2_000_000_000 : over.buyerLamports ?? 5_000_000_000 }),
      getTokenAccountBalance: () => ({ value: { amount: String(over.usdcUnits ?? 1_000_000_000n) } }),
      getLatestBlockhash: () => ({ value: { blockhash: BLOCKHASH, lastValidBlockHeight: 1000 } }),
      sendTransaction: ([b64]) => {
        const tx = Transaction.from(Buffer.from(String(b64), 'base64'))
        sent.push(tx)
        return 'sig-' + sent.length
      },
      getSignatureStatuses: () => ({ value: [{ err: null, confirmationStatus: 'confirmed', slot: 7 }] })
    }
  })
}

beforeEach(() => {
  __resetSolPriceForTests()
  net = chain()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const fromB64 = (b64: string) => Transaction.from(Buffer.from(b64, 'base64'))
const toB64 = (tx: Transaction) => tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64')

/** What the wallet does: sign (not send), hand the bytes back. */
function signedByBuyer(b64: string, signer = buyer): string {
  const tx = fromB64(b64)
  tx.partialSign(signer)
  return toB64(tx)
}

/** A forged mint: `ixs` on the real fee payer and blockhash, carrying the authority's
 *  signature from a real build (as an attacker forwarding it would), signed by `signer`. */
function forged(realB64: string, ixs: TransactionInstruction[], signer: Keypair = buyer): string {
  const real = fromB64(realB64)
  const authSig = real.signatures.find(s => s.publicKey.equals(authority.publicKey))!.signature!
  const tx = new Transaction()
  tx.feePayer = real.feePayer
  tx.recentBlockhash = real.recentBlockhash
  tx.add(...ixs)
  tx.addSignature(authority.publicKey, authSig)
  tx.partialSign(signer)
  return toB64(tx)
}

async function buildSol(amount = 25, wallet = buyer.publicKey.toBase58()) {
  return buildNxwMint(settings, wallet, amount, 'sol') as Promise<{ transaction: string; amount: number; lamports: number; priceSol: number }>
}

describe('buildNxwMint with SOL', () => {
  it('quotes ceil(amount × priceSol × 1e9) lamports and builds transfer → treasury native + the same NXW mint', async () => {
    const built = await buildSol(25)
    expect(built).toEqual({ transaction: expect.any(String), amount: 25, lamports: 25 * LAMPORTS_PER_NXW, priceSol: PRICE_SOL })
    expect(built).not.toHaveProperty('usdc')

    const tx = fromB64(built.transaction)
    expect(tx.feePayer?.equals(feePayer.publicKey)).toBe(true)
    expect(tx.instructions).toHaveLength(3)
    const [pay, , mintIx] = tx.instructions
    expect(pay!.programId.equals(SystemProgram.programId)).toBe(true)
    const transfer = SystemInstruction.decodeTransfer(pay!)
    expect(transfer.fromPubkey.equals(buyer.publicKey)).toBe(true)
    expect(transfer.toPubkey.equals(accounts.treasuryNative)).toBe(true)
    expect(BigInt(transfer.lamports)).toBe(BigInt(25 * LAMPORTS_PER_NXW))
    const minted = decodeMintToCheckedInstruction(mintIx!, TOKEN_PROGRAM_ID)
    expect(minted.keys.mint.pubkey.equals(nxwMint)).toBe(true)
    expect(minted.data.amount).toBe(25_000_000n)
    // Pre-signed by the mint authority only; the buyer and the fee payer sign later.
    expect(tx.signatures.find(s => s.publicKey.equals(authority.publicKey))?.signature).toBeTruthy()
    expect(tx.signatures.find(s => s.publicKey.equals(buyer.publicKey))?.signature).toBeNull()
    expect(tx.verifySignatures(false)).toBe(true)
    expect(nxwMintCheck(tx, accounts)).toBe('payer') // structurally right, just not signed yet
  })

  it('leaves the USDC mint as it was (the default)', async () => {
    const built = await buildNxwMint(settings, buyer.publicKey.toBase58(), 25)
    expect(built).toEqual({ transaction: expect.any(String), amount: 25, usdc: 25 })
    const pay = fromB64(built.transaction).instructions[0]!
    const transfer = decodeTransferCheckedInstruction(pay, TOKEN_PROGRAM_ID)
    expect(transfer.keys.destination.pubkey.equals(accounts.treasuryUsdc)).toBe(true)
    expect(transfer.data.amount).toBe(25_000_000n)
    // No price is fetched for a USDC mint.
    expect(net.priceCalls).toEqual([])
  })

  it('falls back to Coinbase when Pyth does not answer', async () => {
    __resetSolPriceForTests()
    net.hermes = null
    net.coinbase = coinbaseBody('145.23')
    expect((await buildSol(1)).lamports).toBe(LAMPORTS_PER_NXW)
  })

  it('answers price_unavailable when no price feed answers', async () => {
    net.hermes = null
    net.coinbase = null
    await expect(buildSol()).rejects.toMatchObject({ statusCode: 503, data: { code: 'price_unavailable' } })
  })

  it('keeps the cap and the per-mint limit', async () => {
    net = chain({ supply: BigInt(NXW_OPEN_MINT_CAP) * 1_000_000n - 10_000_000n })
    await expect(buildSol(11)).rejects.toMatchObject({ statusCode: 409, data: { code: 'nxw_cap_reached' } })
    await expect(buildSol(NXW_MAX_PER_MINT + 1)).rejects.toMatchObject({ statusCode: 400, data: { code: 'invalid', detail: 'amount' } })
    await expect(buildSol(1.5)).rejects.toMatchObject({ data: { code: 'invalid', detail: 'amount' } })
  })

  it('says insufficient_sol up front (also for a payment that would strand the wallet below rent)', async () => {
    net = chain({ buyerLamports: 25 * LAMPORTS_PER_NXW - 1 })
    await expect(buildSol(25)).rejects.toMatchObject({ statusCode: 400, data: { code: 'insufficient_sol' } })
    net = chain({ buyerLamports: 25 * LAMPORTS_PER_NXW + 1000 })
    await expect(buildSol(25)).rejects.toMatchObject({ data: { code: 'insufficient_sol' } })
    net = chain({ buyerLamports: 25 * LAMPORTS_PER_NXW })
    await expect(buildSol(25)).resolves.toMatchObject({ lamports: 25 * LAMPORTS_PER_NXW })
  })

  it('refuses the DAO’s own keys as the buyer, and an unknown way to pay', async () => {
    await expect(buildSol(1, feePayer.publicKey.toBase58())).rejects.toMatchObject({ data: { code: 'invalid', detail: 'wallet' } })
    await expect(buildSol(1, authority.publicKey.toBase58())).rejects.toMatchObject({ data: { code: 'invalid', detail: 'wallet' } })
    await expect(buildSol(1, accounts.treasuryNative.toBase58())).rejects.toMatchObject({ data: { code: 'invalid', detail: 'wallet' } })
    await expect(buildNxwMint(settings, buyer.publicKey.toBase58(), 1, 'btc' as never)).rejects.toMatchObject({ data: { code: 'invalid', detail: 'pay' } })
  })

  it('is not live without a mint, whatever the payment', async () => {
    await expect(buildNxwMint(daoFixtureSettings({ nxwMint: '' }), buyer.publicKey.toBase58(), 1, 'sol')).rejects.toMatchObject({ statusCode: 503, data: { code: 'nxw_not_live' } })
  })
})

describe('submitNxwMint', () => {
  it('co-signs and broadcasts the SOL mint it built, signed by the buyer', async () => {
    const built = await buildSol(25)
    expect(await submitNxwMint(settings, signedByBuyer(built.transaction))).toBe('sig-1')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.verifySignatures()).toBe(true)
    expect(SystemInstruction.decodeTransfer(sent[0]!.instructions[0]!).toPubkey.equals(accounts.treasuryNative)).toBe(true)
  })

  it('still co-signs the USDC mint', async () => {
    const built = await buildNxwMint(settings, buyer.publicKey.toBase58(), 3)
    expect(await submitNxwMint(settings, signedByBuyer(built.transaction))).toBe('sig-1')
    expect(sent[0]!.verifySignatures()).toBe(true)
  })

  it('refuses a SOL payment redirected away from the treasury', async () => {
    const built = await buildSol(25)
    const ixs = nxwMintInstructions({ ...accounts, treasuryNative: attacker.publicKey }, buyer.publicKey, 25_000_000n, { pay: 'sol', lamports: BigInt(built.lamports) })
    await expect(submitNxwMint(settings, forged(built.transaction, ixs))).rejects.toMatchObject({ statusCode: 400, data: { code: 'cosign_refused', detail: 'destination' } })
    expect(sent).toHaveLength(0)
  })

  it('refuses a SOL payment cut below the quote (the authority signed the quoted lamports)', async () => {
    const built = await buildSol(25)
    const ixs = nxwMintInstructions(accounts, buyer.publicKey, 25_000_000n, { pay: 'sol', lamports: 1n })
    // Structurally a mint the server could have built — only the signature knows the quote.
    expect(nxwMintCheck(fromB64(forged(built.transaction, ixs)), accounts)).toBeNull()
    await expect(submitNxwMint(settings, forged(built.transaction, ixs))).rejects.toMatchObject({ statusCode: 400, data: { code: 'signature_invalid' } })
    expect(sent).toHaveLength(0)
  })

  it('refuses more NXW than was paid for', async () => {
    const built = await buildSol(1)
    const ixs = nxwMintInstructions(accounts, buyer.publicKey, 10_000_000_000n, { pay: 'sol', lamports: BigInt(built.lamports) })
    await expect(submitNxwMint(settings, forged(built.transaction, ixs))).rejects.toMatchObject({ data: { code: 'signature_invalid' } })
    expect(sent).toHaveLength(0)
  })

  it('refuses an extra instruction riding along (a transfer out of the fee payer)', async () => {
    const built = await buildSol(25)
    const real = fromB64(built.transaction).instructions
    const drain = SystemProgram.transfer({ fromPubkey: feePayer.publicKey, toPubkey: attacker.publicKey, lamports: 1_000_000_000 })
    await expect(submitNxwMint(settings, forged(built.transaction, [real[0]!, drain, real[1]!, real[2]!]))).rejects.toMatchObject({ data: { code: 'cosign_refused', detail: 'instructions' } })
    await expect(submitNxwMint(settings, forged(built.transaction, [...real, drain]))).rejects.toMatchObject({ data: { code: 'cosign_refused', detail: 'not an NXW mint' } })
    expect(sent).toHaveLength(0)
  })

  it('refuses paying from one wallet and minting to another', async () => {
    const built = await buildSol(25)
    const friend = Keypair.generate().publicKey
    const ixs = nxwMintInstructions(accounts, friend, 25_000_000n, { pay: 'sol', lamports: BigInt(built.lamports) })
    ixs[0] = SystemProgram.transfer({ fromPubkey: buyer.publicKey, toPubkey: accounts.treasuryNative, lamports: built.lamports })
    await expect(submitNxwMint(settings, forged(built.transaction, ixs))).rejects.toMatchObject({ data: { code: 'cosign_refused', detail: 'instructions' } })
    expect(sent).toHaveLength(0)
  })

  it('refuses a payment by the fee payer (the DAO would pay for the buyer’s NXW)', async () => {
    const built = await buildSol(25)
    const ixs = nxwMintInstructions(accounts, feePayer.publicKey, 25_000_000n, { pay: 'sol', lamports: BigInt(built.lamports) })
    const tx = new Transaction()
    tx.feePayer = feePayer.publicKey
    tx.recentBlockhash = BLOCKHASH
    tx.add(...ixs)
    tx.addSignature(authority.publicKey, fromB64(built.transaction).signatures.find(s => s.publicKey.equals(authority.publicKey))!.signature!)
    await expect(submitNxwMint(settings, toB64(tx))).rejects.toMatchObject({ data: { code: 'cosign_refused', detail: 'payer' } })
    expect(sent).toHaveLength(0)
  })

  it('refuses a mint the buyer did not sign, and one not built here', async () => {
    const built = await buildSol(25)
    await expect(submitNxwMint(settings, built.transaction)).rejects.toMatchObject({ data: { code: 'cosign_refused', detail: 'payer' } })

    const ixs = nxwMintInstructions(accounts, buyer.publicKey, 25_000_000n, { pay: 'sol', lamports: BigInt(built.lamports) })
    const unsignedByAuthority = new Transaction()
    unsignedByAuthority.feePayer = feePayer.publicKey
    unsignedByAuthority.recentBlockhash = BLOCKHASH
    unsignedByAuthority.add(...ixs)
    unsignedByAuthority.partialSign(buyer)
    await expect(submitNxwMint(settings, toB64(unsignedByAuthority))).rejects.toMatchObject({ data: { code: 'cosign_refused', detail: 'not built here' } })
    expect(sent).toHaveLength(0)
  })

  it('refuses a mint whose fee payer is not the DAO’s', async () => {
    const built = await buildSol(25)
    const real = fromB64(built.transaction)
    const tx = new Transaction()
    tx.feePayer = buyer.publicKey
    tx.recentBlockhash = real.recentBlockhash
    tx.add(...nxwMintInstructions(accounts, buyer.publicKey, 25_000_000n, { pay: 'sol', lamports: BigInt(built.lamports) }))
    tx.partialSign(buyer)
    await expect(submitNxwMint(settings, toB64(tx))).rejects.toMatchObject({ data: { code: 'cosign_refused', detail: 'fee payer' } })
  })

  it('refuses a USDC payment redirected away from the treasury, or short of the price', async () => {
    const built = await buildNxwMint(settings, buyer.publicKey.toBase58(), 5)
    const away = nxwMintInstructions({ ...accounts, treasuryUsdc: attacker.publicKey }, buyer.publicKey, 5_000_000n, { pay: 'usdc', usdcUnits: 5_000_000n })
    await expect(submitNxwMint(settings, forged(built.transaction, away))).rejects.toMatchObject({ data: { code: 'cosign_refused', detail: 'destination' } })
    const short = nxwMintInstructions(accounts, buyer.publicKey, 5_000_000n, { pay: 'usdc', usdcUnits: 1n })
    await expect(submitNxwMint(settings, forged(built.transaction, short))).rejects.toMatchObject({ data: { code: 'cosign_refused', detail: 'payment' } })
    expect(sent).toHaveLength(0)
  })

  it('refuses bytes that are not a transaction', async () => {
    await expect(submitNxwMint(settings, Buffer.from('not a transaction').toString('base64'))).rejects.toMatchObject({ statusCode: 400, data: { code: 'invalid' } })
  })
})

describe('nxwMintCheck', () => {
  it('names the payment program it does not know', () => {
    const tx = new Transaction()
    tx.feePayer = feePayer.publicKey
    tx.recentBlockhash = BLOCKHASH
    const ixs = nxwMintInstructions(accounts, buyer.publicKey, 1_000_000n, { pay: 'sol', lamports: 1n })
    ixs[0] = { ...ixs[0]!, programId: new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr') } as TransactionInstruction
    tx.add(...ixs)
    expect(nxwMintCheck(tx, accounts)).toBe('payment')
  })
})
