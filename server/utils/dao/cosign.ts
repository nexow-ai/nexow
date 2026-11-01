// The co-sign validator: may the server's fee payer sign this vote transaction?
//
// Sponsored voting means a member hands the server a transaction they signed and the
// server adds the fee payer's signature and pays. A fee payer signature authorises
// EVERY instruction that names that key as a signer, so a careless co-signer is a
// wallet-drainer: a "vote" with an extra SystemProgram.transfer from the fee payer
// would empty it. The rules below are therefore defence in depth around one core
// rule — the server only signs bytes it BUILT ITSELF:
//
//   1. the message hash equals the one recorded when /api/dao/votes/build made it,
//      and the build is recent (a stale build cannot be replayed later);
//   2. re-parsed anyway: exactly two signers [fee payer, member's linked wallet];
//      only ComputeBudget (bounded) and ONE governance CastVote; Approve or Deny only
//      (a veto is the council's, and the council pays for its own);
//   3. every CastVote account is re-derived and must match: realm, the Treasury
//      governance, the proposal and its owner record, the member's TokenOwnerRecord,
//      VoteRecord, mint, payer = fee payer, system program, realm config;
//   4. the fee payer appears in no other account slot of any instruction;
//   5. the member's signature verifies over the message.
//
// Pure (no RPC, no DB) so it can be tested exhaustively with forged transactions;
// the route adds the simulation-spend check on top.

import nacl from 'tweetnacl'
import { SystemProgram, type PublicKey, type Transaction } from '@solana/web3.js'
import type { DaoKeys } from './build'
import { getRealmConfigAddress, getTokenOwnerRecordAddress, getVoteRecordAddress } from './sdk'

export const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111'
export const CAST_VOTE_DISCRIMINATOR = 13
/** Builds older than this are refused: the member had their chance to sign. */
export const VOTE_BUILD_MAX_AGE_MS = 90_000
export const MAX_COMPUTE_UNITS = 60_000
export const MAX_PRIORITY_MICRO_LAMPORTS = 1_000_000

export type CosignFailure =
  | 'hash_mismatch'
  | 'stale_build'
  | 'signers'
  | 'fee_payer'
  | 'voter'
  | 'program'
  | 'instruction_count'
  | 'compute_budget'
  | 'not_cast_vote'
  | 'vote_choice'
  | 'accounts'
  | 'fee_payer_reused'
  | 'voter_signature'

export type CosignResult = { ok: true } | { ok: false; reason: CosignFailure }

export interface CosignExpectation {
  keys: DaoKeys
  feePayer: PublicKey
  voter: PublicKey
  proposal: PublicKey
  proposalOwnerRecord: PublicKey
  /** sha256 hex of the message bytes recorded at build time. */
  messageSha256: string
  builtAt: number
  now?: number
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** The vote kind byte of a v3 CastVote: data = [13, Vote enum tag, ...]. Approve is
 *  tag 0, Deny tag 1, Abstain 2, Veto 3. */
function voteTag(data: Uint8Array): number | null {
  return data.length >= 2 ? data[1]! : null
}

export async function validateSponsoredVote(tx: Transaction, expect: CosignExpectation): Promise<CosignResult> {
  const message = tx.serializeMessage()
  if ((await sha256Hex(message)) !== expect.messageSha256) return { ok: false, reason: 'hash_mismatch' }
  const now = expect.now ?? Date.now()
  if (now - expect.builtAt > VOTE_BUILD_MAX_AGE_MS || now < expect.builtAt - 5_000) return { ok: false, reason: 'stale_build' }

  // Signers: exactly [fee payer, voter], fee payer first (it is the fee payer).
  if (tx.signatures.length !== 2) return { ok: false, reason: 'signers' }
  if (!tx.feePayer?.equals(expect.feePayer) || !tx.signatures[0]!.publicKey.equals(expect.feePayer)) {
    return { ok: false, reason: 'fee_payer' }
  }
  if (!tx.signatures[1]!.publicKey.equals(expect.voter)) return { ok: false, reason: 'voter' }

  const programId = expect.keys.programId
  const castVotes = tx.instructions.filter(ix => ix.programId.equals(programId))
  for (const ix of tx.instructions) {
    const pid = ix.programId.toBase58()
    if (pid !== COMPUTE_BUDGET_PROGRAM && !ix.programId.equals(programId)) return { ok: false, reason: 'program' }
    if (pid === COMPUTE_BUDGET_PROGRAM) {
      const tag = ix.data[0]
      if (tag === 2) {
        if (ix.data.length < 5 || ix.data.readUInt32LE(1) > MAX_COMPUTE_UNITS) return { ok: false, reason: 'compute_budget' }
      } else if (tag === 3) {
        if (ix.data.length < 9 || ix.data.readBigUInt64LE(1) > BigInt(MAX_PRIORITY_MICRO_LAMPORTS)) {
          return { ok: false, reason: 'compute_budget' }
        }
      } else {
        return { ok: false, reason: 'compute_budget' }
      }
      if (ix.keys.length !== 0) return { ok: false, reason: 'compute_budget' }
    }
  }
  if (castVotes.length !== 1 || tx.instructions.length > 3) return { ok: false, reason: 'instruction_count' }
  const vote = castVotes[0]!
  if (vote.data[0] !== CAST_VOTE_DISCRIMINATOR) return { ok: false, reason: 'not_cast_vote' }
  const tag = voteTag(vote.data)
  if (tag !== 0 && tag !== 1) return { ok: false, reason: 'vote_choice' }

  // Re-derive every account the CastVote must name, in the program's order.
  const tor = await getTokenOwnerRecordAddress(programId, expect.keys.realm, expect.keys.communityMint, expect.voter)
  const voteRecord = await getVoteRecordAddress(programId, expect.proposal, tor)
  const realmConfig = await getRealmConfigAddress(programId, expect.keys.realm)
  const expected: { key: PublicKey; signer: boolean; writable: boolean }[] = [
    { key: expect.keys.realm, signer: false, writable: true },
    { key: expect.keys.treasuryGovernance, signer: false, writable: true },
    { key: expect.proposal, signer: false, writable: true },
    { key: expect.proposalOwnerRecord, signer: false, writable: true },
    { key: tor, signer: false, writable: true },
    { key: expect.voter, signer: true, writable: false },
    { key: voteRecord, signer: false, writable: true },
    { key: expect.keys.communityMint, signer: false, writable: false },
    { key: expect.feePayer, signer: true, writable: true },
    { key: SystemProgram.programId, signer: false, writable: false },
    { key: realmConfig, signer: false, writable: false }
  ]
  if (vote.keys.length !== expected.length) return { ok: false, reason: 'accounts' }
  for (let i = 0; i < expected.length; i++) {
    const got = vote.keys[i]!
    const want = expected[i]!
    if (!got.pubkey.equals(want.key) || got.isSigner !== want.signer || got.isWritable !== want.writable) {
      return { ok: false, reason: 'accounts' }
    }
  }

  // The fee payer may appear ONLY as the CastVote payer (slot 8).
  for (const ix of tx.instructions) {
    ix.keys.forEach((meta, index) => {
      if (meta.pubkey.equals(expect.feePayer) && !(ix === vote && index === 8)) {
        throw Object.assign(new Error('fee payer reused'), { cosign: true })
      }
    })
  }

  const voterSig = tx.signatures[1]!.signature
  if (!voterSig || !nacl.sign.detached.verify(message, voterSig, expect.voter.toBytes())) {
    return { ok: false, reason: 'voter_signature' }
  }
  return { ok: true }
}

/** validateSponsoredVote, with the internal "fee payer reused" throw folded into a
 *  result. */
export async function cosignCheck(tx: Transaction, expect: CosignExpectation): Promise<CosignResult> {
  try {
    return await validateSponsoredVote(tx, expect)
  } catch (err) {
    if ((err as { cosign?: boolean }).cosign) return { ok: false, reason: 'fee_payer_reused' }
    throw err
  }
}

