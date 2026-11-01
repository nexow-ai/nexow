// @vitest-environment node
//
// The sponsored-vote co-signer: the fee payer's signature authorises every
// instruction that names it, so the validator is what stands between a member's
// "vote" and the fee wallet. Each case forges one property of a legitimate vote
// (recording the forged message's own hash, so the deeper rules — not just the
// hash match — are what refuse it).

import { describe, expect, it } from 'vitest'
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction } from '@solana/web3.js'
import { buildVoteTx, type DaoKeys } from '../../../server/utils/dao/build'
import { cosignCheck, sha256Hex, VOTE_BUILD_MAX_AGE_MS } from '../../../server/utils/dao/cosign'
import { getTokenOwnerRecordAddress } from '../../../server/utils/dao/sdk'

const PROGRAM = new PublicKey('GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw')
const keys: DaoKeys = {
  programId: PROGRAM,
  realm: Keypair.generate().publicKey,
  communityMint: Keypair.generate().publicKey,
  councilMint: Keypair.generate().publicKey,
  treasuryGovernance: Keypair.generate().publicKey,
  bountyGovernance: Keypair.generate().publicKey,
  usdcMint: Keypair.generate().publicKey
}
const feePayer = Keypair.generate()
const voter = Keypair.generate()
const proposal = Keypair.generate().publicKey
const ownerRecord = Keypair.generate().publicKey
const BLOCKHASH = 'EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k'
const NOW = 1_800_000_000_000

async function voteTx(over: Partial<Parameters<typeof buildVoteTx>[1]> = {}): Promise<Transaction> {
  return buildVoteTx(keys, {
    governance: keys.treasuryGovernance,
    proposal,
    proposalOwnerRecord: ownerRecord,
    voter: voter.publicKey,
    mint: keys.communityMint,
    choice: 'approve',
    payer: feePayer.publicKey,
    recentBlockhash: BLOCKHASH,
    ...over
  })
}

/** Serialize → deserialize, as the route sees it, after the voter signs. */
function signedByVoter(tx: Transaction, signer = voter): Transaction {
  tx.partialSign(signer)
  return Transaction.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false }))
}

async function check(tx: Transaction, over: Partial<Parameters<typeof cosignCheck>[1]> = {}) {
  return cosignCheck(tx, {
    keys,
    feePayer: feePayer.publicKey,
    voter: voter.publicKey,
    proposal,
    proposalOwnerRecord: ownerRecord,
    messageSha256: await sha256Hex(tx.serializeMessage()),
    builtAt: NOW,
    now: NOW + 1000,
    ...over
  })
}

describe('cosignCheck', () => {
  it('accepts the vote the server built, signed by the voter', async () => {
    expect(await check(signedByVoter(await voteTx()))).toEqual({ ok: true })
  })

  it('accepts a bounded priority fee', async () => {
    expect(await check(signedByVoter(await voteTx({ priorityMicroLamports: 5000 })))).toEqual({ ok: true })
  })

  it('refuses bytes that differ from the recorded build', async () => {
    const tx = signedByVoter(await voteTx())
    expect(await check(tx, { messageSha256: 'f'.repeat(64) })).toEqual({ ok: false, reason: 'hash_mismatch' })
  })

  it('refuses a stale build', async () => {
    const tx = signedByVoter(await voteTx())
    expect(await check(tx, { now: NOW + VOTE_BUILD_MAX_AGE_MS + 1 })).toEqual({ ok: false, reason: 'stale_build' })
  })

  it('refuses an extra transfer out of the fee payer', async () => {
    const tx = await voteTx()
    tx.add(SystemProgram.transfer({ fromPubkey: feePayer.publicKey, toPubkey: voter.publicKey, lamports: 1_000_000_000 }))
    const result = await check(signedByVoter(tx))
    expect(result.ok).toBe(false)
  })

  it('refuses a huge priority fee', async () => {
    const tx = await voteTx()
    tx.instructions.unshift(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000_000 }))
    expect(await check(signedByVoter(tx))).toEqual({ ok: false, reason: 'compute_budget' })
  })

  it('refuses a vote on another proposal', async () => {
    const tx = signedByVoter(await voteTx({ proposal: Keypair.generate().publicKey }))
    expect(await check(tx)).toEqual({ ok: false, reason: 'accounts' })
  })

  it('refuses a veto (the council pays for its own)', async () => {
    const tx = signedByVoter(await voteTx({ choice: 'veto' }))
    expect(await check(tx)).toEqual({ ok: false, reason: 'vote_choice' })
  })

  it('refuses when the fee payer is not the transaction fee payer', async () => {
    const tx = await voteTx({ payer: voter.publicKey })
    expect(await check(signedByVoter(tx))).toMatchObject({ ok: false })
  })

  it('refuses a delegate signing for the member (authority must be the member)', async () => {
    const delegate = Keypair.generate()
    const tx = signedByVoter(await voteTx({ voter: delegate.publicKey }), delegate)
    expect(await check(tx)).toEqual({ ok: false, reason: 'voter' })
  })

  it('refuses an unsigned or wrongly signed vote', async () => {
    const unsigned = Transaction.from((await voteTx()).serialize({ requireAllSignatures: false, verifySignatures: false }))
    expect(await check(unsigned)).toEqual({ ok: false, reason: 'voter_signature' })
  })

  it('derives the member token owner record from the community mint', async () => {
    const tx = signedByVoter(await voteTx())
    const tor = await getTokenOwnerRecordAddress(PROGRAM, keys.realm, keys.communityMint, voter.publicKey)
    const vote = tx.instructions.find(ix => ix.programId.equals(PROGRAM))!
    expect(vote.keys[4]!.pubkey.equals(tor)).toBe(true)
  })
})
