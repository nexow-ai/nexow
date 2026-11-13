// Proving a wallet without signMessage: some wallets can't sign a plain message
// (Phantom's "Unexpected error"; Ledger-backed accounts), so membership can also be
// proven by a NEVER-SENT transaction whose memo is exactly daoLinkMessage. It must be
// that message, for this account, signed by that wallet as the only signer — and carry
// nothing that could move value.

import { describe, expect, it } from 'vitest'
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js'
import { verifyLinkTransaction } from '../../../server/utils/dao/membership'
import { MEMO_PROGRAM_ID, daoLinkMessage } from '../../../app/dao/messages'

const USER = '00000000-0000-4000-8000-000000000001'
const BLOCKHASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'

function proof(signer: Keypair, opts: { memo?: string; feePayer?: Keypair; extra?: TransactionInstruction } = {}): string {
  const wallet = signer.publicKey
  const tx = new Transaction({ feePayer: (opts.feePayer ?? signer).publicKey, recentBlockhash: BLOCKHASH })
  if (opts.extra) tx.add(opts.extra)
  tx.add(new TransactionInstruction({
    programId: new PublicKey(MEMO_PROGRAM_ID),
    keys: [{ pubkey: wallet, isSigner: true, isWritable: false }],
    data: Buffer.from(opts.memo ?? daoLinkMessage(wallet.toBase58(), USER), 'utf8')
  }))
  tx.sign(...[signer, ...(opts.feePayer && opts.feePayer !== signer ? [opts.feePayer] : [])])
  return tx.serialize().toString('base64')
}

describe('a never-sent memo transaction as proof of a wallet', () => {
  it('proves the wallet that signed exactly the membership message', () => {
    const wallet = Keypair.generate()
    const sig = verifyLinkTransaction(wallet.publicKey.toBase58(), USER, proof(wallet))
    expect(sig).toMatch(/^[1-9A-HJ-NP-Za-km-z]{80,90}$/)
  })

  it('tolerates the compute-budget instructions a wallet may add', () => {
    const wallet = Keypair.generate()
    const b64 = proof(wallet, { extra: ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }) })
    expect(verifyLinkTransaction(wallet.publicKey.toBase58(), USER, b64)).not.toBeNull()
  })

  it('refuses a memo for someone else’s account, or any other text', () => {
    const wallet = Keypair.generate()
    const addr = wallet.publicKey.toBase58()
    expect(verifyLinkTransaction(addr, USER, proof(wallet, { memo: daoLinkMessage(addr, '00000000-0000-4000-8000-000000000002') }))).toBeNull()
    expect(verifyLinkTransaction(addr, USER, proof(wallet, { memo: 'hello' }))).toBeNull()
  })

  it('refuses a proof that would move value alongside the memo', () => {
    const wallet = Keypair.generate()
    const transfer = SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 })
    expect(verifyLinkTransaction(wallet.publicKey.toBase58(), USER, proof(wallet, { extra: transfer }))).toBeNull()
  })

  it('refuses a proof claimed for a different wallet, or paid by someone else', () => {
    const wallet = Keypair.generate()
    expect(verifyLinkTransaction(Keypair.generate().publicKey.toBase58(), USER, proof(wallet))).toBeNull()
    const sponsor = Keypair.generate()
    expect(verifyLinkTransaction(wallet.publicKey.toBase58(), USER, proof(wallet, { feePayer: sponsor }))).toBeNull()
  })

  it('refuses garbage', () => {
    expect(verifyLinkTransaction(Keypair.generate().publicKey.toBase58(), USER, 'not base64 at all')).toBeNull()
  })
})
