// Voting power: from Nexow reputation to soulbound NXREP on chain.
//
// For each member the server computes a TARGET weight (app/dao/weight.ts over the
// server-recomputed reputation level) and moves the on-chain deposit to it. The chain
// is re-read before every change and the delta is computed against what is actually
// deposited, so a retry, a crash between send and DB write, or two syncs racing
// can only ever produce a no-op — never a double mint.
//
// A member whose account was deleted (user_id null) or who unlinked their wallet
// targets 0: their weight is revoked, not left on chain.

import { PublicKey, type Transaction } from '@solana/web3.js'
import type { DaoSettings } from './settings'
import { daoKeys, memberTokenOwnerRecord, serverTx, weightSyncInstructions, type DaoKeys } from './build'
import { decodeGovernance, getAccounts, latestBlockhash, sendAndConfirm } from './chain'
import { feePayerKey, mintAuthorityKey } from './keys'
import { TokenOwnerRecord } from './sdk'
import type { Db, DaoMemberRow } from './db'
import { serverReputation } from '../reputation'
import { DAO_MAX_MEMBER_WEIGHT, daoWeightFor, type DaoWeight } from '../../../app/dao/weight'

export interface MemberTarget extends DaoWeight {
  points: number
  level: string
}

/** What this member's weight SHOULD be right now. */
export async function memberTarget(db: Db, settings: DaoSettings, member: DaoMemberRow, now = Date.now()): Promise<MemberTarget> {
  if (!member.user_id || member.unlinked_at) {
    return { weight: 0, reason: 'unknown', eligibleAt: null, points: member.reputation_points, level: member.level }
  }
  if (member.weight_eligible_at && Date.parse(member.weight_eligible_at) > now) {
    return { weight: 0, reason: 'too_new', eligibleAt: member.weight_eligible_at, points: member.reputation_points, level: member.level }
  }
  const override = settings.devnetWeights?.[member.user_id.toLowerCase()]
  const { summary, createdAt } = await serverReputation(db, member.user_id)
  if (override !== undefined) {
    return { weight: override, reason: 'ok', eligibleAt: null, points: summary.points, level: summary.level.id }
  }
  const weight = daoWeightFor({ level: summary.level.id, accountCreatedAt: createdAt, now })
  return { ...weight, weight: Math.min(weight.weight, DAO_MAX_MEMBER_WEIGHT), points: summary.points, level: summary.level.id }
}

/** NXREP currently deposited for each wallet (null = no TokenOwnerRecord yet). */
export async function depositedWeights(settings: DaoSettings, keys: DaoKeys, wallets: string[]): Promise<Map<string, { tor: string; deposited: bigint | null }>> {
  const tors = await Promise.all(wallets.map(w => memberTokenOwnerRecord(keys, new PublicKey(w))))
  const accounts = await getAccounts(settings.solana, tors.map(t => t.toBase58()))
  const out = new Map<string, { tor: string; deposited: bigint | null }>()
  wallets.forEach((wallet, i) => {
    const raw = accounts[i]
    if (!raw) {
      out.set(wallet, { tor: tors[i]!.toBase58(), deposited: null })
      return
    }
    const record = decodeGovernance<{ governingTokenDepositAmount: { toString(): string } }>(TokenOwnerRecord, raw, settings.programId)
    out.set(wallet, { tor: tors[i]!.toBase58(), deposited: BigInt(record.governingTokenDepositAmount.toString()) })
  })
  return out
}

export interface SyncOutcome {
  memberId: string
  wallet: string
  target: number
  minted: number
  changed: boolean
  signature?: string
  error?: string
}

/** Members per transaction: create-record + deposit is two instructions (~300 B). */
const MEMBERS_PER_TX = 3

/**
 * Bring `members` to their target weights on chain. Sends at most
 * ceil(n / MEMBERS_PER_TX) transactions; each batch is confirmed before its rows are
 * written. Returns one outcome per member.
 */
export async function syncMemberWeights(db: Db, settings: DaoSettings, members: DaoMemberRow[], now = Date.now()): Promise<SyncOutcome[]> {
  if (members.length === 0) return []
  const keys = daoKeys(settings)
  const feePayer = feePayerKey(settings)
  const mintAuthority = mintAuthorityKey(settings)

  const targets = new Map<string, MemberTarget>()
  for (const member of members) {
    try {
      targets.set(member.id, await memberTarget(db, settings, member, now))
    } catch (err) {
      console.warn('[dao] could not compute target weight', member.id, err)
    }
  }
  const onChain = await depositedWeights(settings, keys, members.map(m => m.wallet))

  const outcomes: SyncOutcome[] = []
  const pending: { member: DaoMemberRow; target: MemberTarget; deposited: bigint | null; tor: string; ixs: Awaited<ReturnType<typeof weightSyncInstructions>> }[] = []
  for (const member of members) {
    const target = targets.get(member.id)
    const chain = onChain.get(member.wallet)!
    if (!target) {
      outcomes.push({ memberId: member.id, wallet: member.wallet, target: member.target_weight, minted: Number(chain.deposited ?? 0), changed: false, error: 'target_unavailable' })
      continue
    }
    const ixs = await weightSyncInstructions(keys, { wallet: member.wallet, deposited: chain.deposited, target: target.weight }, mintAuthority.publicKey, feePayer.publicKey)
    if (ixs.length === 0) {
      outcomes.push({ memberId: member.id, wallet: member.wallet, target: target.weight, minted: Number(chain.deposited ?? 0), changed: false })
      await writeMember(db, member, target, Number(chain.deposited ?? 0), chain.tor, null)
      continue
    }
    pending.push({ member, target, deposited: chain.deposited, tor: chain.tor, ixs })
  }

  for (let i = 0; i < pending.length; i += MEMBERS_PER_TX) {
    const batch = pending.slice(i, i + MEMBERS_PER_TX)
    const { blockhash } = await latestBlockhash(settings.solana)
    const tx: Transaction = serverTx(batch.flatMap(b => b.ixs), feePayer.publicKey, blockhash)
    tx.sign(feePayer, mintAuthority)
    let signature: string | undefined
    let error: string | undefined
    try {
      const sent = await sendAndConfirm(settings.solana, tx)
      signature = sent.signature
      if (!sent.outcome.ok) error = `tx_${sent.outcome.reason}`
    } catch (err) {
      error = String((err as Error).message ?? err).slice(0, 300)
    }
    for (const b of batch) {
      const minted = error ? Number(b.deposited ?? 0) : b.target.weight
      await writeMember(db, b.member, b.target, minted, b.tor, error ?? null)
      outcomes.push({ memberId: b.member.id, wallet: b.member.wallet, target: b.target.weight, minted, changed: !error, signature, error })
    }
  }
  return outcomes
}

async function writeMember(db: Db, member: DaoMemberRow, target: MemberTarget, minted: number, tor: string, error: string | null): Promise<void> {
  const { error: dbError } = await db
    .from('dao_members')
    .update({
      target_weight: target.weight,
      minted_weight: minted,
      reputation_points: target.points,
      level: target.level,
      token_owner_record: tor,
      last_synced_at: new Date().toISOString(),
      sync_error: error,
      updated_at: new Date().toISOString()
    })
    .eq('id', member.id)
  if (dbError) console.error('[dao] could not record member sync', member.id, dbError)
}
