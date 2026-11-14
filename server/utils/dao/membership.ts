// Membership reads/writes shared by the /api/dao/members/* routes.

import { ComputeBudgetProgram, PublicKey, Transaction } from '@solana/web3.js'
import nacl from 'tweetnacl'
import type { DaoSettings } from './settings'
import { decodeGovernance, getAccount } from './chain'
import { Governance } from './sdk'
import { memberTarget, syncMemberWeights } from './members'
import { activeMember, failOn, type Db, type DaoMemberRow } from './db'
import { daoError } from './errors'
import { serverReputation } from '../reputation'
import { base58DecodeExact, base58Encode } from '../../../app/marketplace/base58'
import { DAO_LINK_VERSION, MEMO_PROGRAM_ID, daoLinkMessage } from '../../../app/dao/messages'
import { canPropose, daoWeightFor } from '../../../app/dao/weight'
import type { DaoMembership } from '../../../app/dao/types'

export async function treasuryTiming(settings: DaoSettings): Promise<{ baseVotingTime: number; votingCoolOffTime: number }> {
  const raw = await getAccount(settings.solana, settings.treasuryGovernance)
  if (!raw) return { baseVotingTime: 3 * 86_400, votingCoolOffTime: 86_400 }
  const gov = decodeGovernance<{ config: { baseVotingTime: number; votingCoolOffTime: number } }>(Governance, raw, settings.programId)
  return { baseVotingTime: gov.config.baseVotingTime, votingCoolOffTime: gov.config.votingCoolOffTime }
}

export function verifyLinkSignature(wallet: string, userId: string, signature: string): boolean {
  const key = base58DecodeExact(wallet, 32)
  const sig = base58DecodeExact(signature, 64)
  if (!key || !sig) return false
  try {
    return nacl.sign.detached.verify(new TextEncoder().encode(daoLinkMessage(wallet, userId, DAO_LINK_VERSION)), sig, key)
  } catch {
    return false
  }
}

/**
 * The other proof of a wallet: a transaction signed by it (fee payer and only signer)
 * whose memo is EXACTLY daoLinkMessage(wallet, userId), for wallets that can't sign a
 * plain message. Never broadcast — it proves the key, nothing else. Compute-budget
 * instructions a wallet may add are tolerated; anything else is refused. Returns the
 * wallet's signature (base58) to record, or null.
 */
export function verifyLinkTransaction(wallet: string, userId: string, base64: string): string | null {
  if (typeof base64 !== 'string' || base64.length > 4096) return null
  let tx: Transaction
  try {
    tx = Transaction.from(Buffer.from(base64, 'base64'))
  } catch {
    return null
  }
  if (tx.feePayer?.toBase58() !== wallet) return null
  const memo = new PublicKey(MEMO_PROGRAM_ID)
  const memos = tx.instructions.filter(ix => ix.programId.equals(memo))
  const others = tx.instructions.filter(ix => !ix.programId.equals(memo) && !ix.programId.equals(ComputeBudgetProgram.programId))
  if (memos.length !== 1 || others.length) return null
  if (Buffer.from(memos[0]!.data).toString('utf8') !== daoLinkMessage(wallet, userId, DAO_LINK_VERSION)) return null
  if (tx.signatures.length !== 1) return null
  try {
    if (!tx.verifySignatures()) return null
  } catch {
    return null
  }
  const sig = tx.signatures[0]!.signature
  return sig ? base58Encode(sig) : null
}

async function activeProposalOf(db: Db, userId: string): Promise<string | null> {
  const { data } = await db
    .from('dao_proposals')
    .select('id')
    .eq('author_id', userId)
    .in('state', ['submitting', 'voting', 'cooloff'])
    .limit(1)
    .maybeSingle()
  return data?.id ?? null
}

export async function membershipView(db: Db, settings: DaoSettings, userId: string, member?: DaoMemberRow | null): Promise<DaoMembership> {
  const row = member === undefined ? await activeMember(db, userId) : member
  const activeProposalId = await activeProposalOf(db, userId)
  if (!row) {
    // Not linked: show what they WOULD have, so the Join card can say so.
    const { summary, createdAt } = await serverReputation(db, userId)
    const override = settings.devnetWeights?.[userId.toLowerCase()]
    const w = override !== undefined
      ? { weight: override, reason: 'ok' as const, eligibleAt: null }
      : daoWeightFor({ level: summary.level.id, accountCreatedAt: createdAt })
    return {
      linked: false,
      wallet: null,
      isCouncil: false,
      mintedWeight: 0,
      targetWeight: w.weight,
      level: summary.level.id,
      points: summary.points,
      reason: w.reason,
      eligibleAt: w.eligibleAt,
      canPropose: false,
      lastSyncedAt: null,
      syncError: null,
      activeProposalId
    }
  }
  const target = await memberTarget(db, settings, row)
  return {
    linked: true,
    wallet: row.wallet,
    isCouncil: row.is_council,
    mintedWeight: row.minted_weight,
    targetWeight: target.weight,
    level: target.level,
    points: target.points,
    reason: target.reason,
    eligibleAt: target.eligibleAt ?? row.weight_eligible_at,
    canPropose: canPropose(row.minted_weight),
    lastSyncedAt: row.last_synced_at,
    syncError: row.sync_error,
    activeProposalId
  }
}

/** Link `wallet` to the caller (signature already verified). Returns the row. */
export async function linkWallet(db: Db, settings: DaoSettings, userId: string, wallet: string, signature: string): Promise<DaoMemberRow> {
  const current = await activeMember(db, userId)
  if (current) {
    if (current.wallet === wallet) return current
    daoError(409, 'already_linked', 'unlink your current wallet first')
  }

  const { data: existing, error } = await db.from('dao_members').select('*').eq('wallet', wallet).maybeSingle()
  failOn(error, 'read DAO wallet')
  if (existing && !existing.unlinked_at && existing.user_id && existing.user_id !== userId) {
    daoError(409, 'wallet_taken')
  }
  if (existing && existing.user_id !== userId && existing.minted_weight > 0) {
    // The wallet still holds someone else's weight; the sync revokes it first.
    daoError(409, 'wallet_settling')
  }

  // WALLET-SWITCH COOLDOWN: if this person unlinked another wallet recently, the new
  // one gets no weight until every proposal open at that moment has closed —
  // otherwise both wallets could vote on the same ballot.
  const { data: previous } = await db
    .from('dao_members')
    .select('unlinked_at, wallet')
    .eq('user_id', userId)
    .not('unlinked_at', 'is', null)
    .neq('wallet', wallet)
    .order('unlinked_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  let eligibleAt: string | null = null
  if (previous?.unlinked_at) {
    const timing = await treasuryTiming(settings)
    const until = Date.parse(previous.unlinked_at) + (timing.baseVotingTime + timing.votingCoolOffTime) * 1000
    if (until > Date.now()) eligibleAt = new Date(until).toISOString()
  }

  const fields = {
    user_id: userId,
    link_version: DAO_LINK_VERSION,
    link_signature: signature,
    linked_at: new Date().toISOString(),
    unlinked_at: null,
    is_council: settings.councilWallets.includes(wallet),
    weight_eligible_at: eligibleAt,
    sync_error: null,
    updated_at: new Date().toISOString()
  }
  if (existing) {
    const { data, error: upErr } = await db.from('dao_members').update(fields).eq('id', existing.id).select('*').single()
    failOn(upErr, 'link DAO wallet')
    return data!
  }
  const { data, error: insErr } = await db.from('dao_members').insert({ ...fields, wallet }).select('*').single()
  if (insErr?.code === '23505') daoError(409, 'wallet_taken')
  failOn(insErr, 'link DAO wallet')
  return data!
}

/** Sync one member now (best effort — the cron retries failures). */
export async function syncOne(db: Db, settings: DaoSettings, row: DaoMemberRow): Promise<DaoMemberRow> {
  try {
    await syncMemberWeights(db, settings, [row])
  } catch (err) {
    console.warn('[dao] immediate weight sync failed', row.id, err)
  }
  const { data } = await db.from('dao_members').select('*').eq('id', row.id).single()
  return data ?? row
}

export function isWallet(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    return new PublicKey(value).toBase58() === value
  } catch {
    return false
  }
}
