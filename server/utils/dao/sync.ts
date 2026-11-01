// The DAO sync: everything that has to happen after a vote, done by whoever gets
// there first — the `dao:sync` cron in production, or the per-proposal refresh
// endpoint (dev/stg Workers have no cron triggers, and a viewer should not have to
// wait five minutes to see a result).
//
// For one proposal: mirror → finalize when the cool-off is over → execute its
// transaction once it Succeeded → apply off-chain effects → refund the author's
// deposit. Every step re-reads chain first and is a no-op when already done, so two
// runners racing (cron + a refresh) cost a wasted RPC call at worst.

import { PublicKey } from '@solana/web3.js'
import type { DaoSettings } from './settings'
import { executeInstructions, finalizeInstructions, refundDepositInstructions, serverTx } from './build'
import { getAccounts, getTokenSupply, latestBlockhash, sendAndConfirm } from './chain'
import { feePayerKey } from './keys'
import { fetchAndMirror, governanceFor, mirrorContext, type MirrorContext } from './mirror'
import { applyEffects, settleFailedBounty } from './effects'
import { syncMemberWeights } from './members'
import { detectForeignProposals, type ForeignReport } from './foreign'
import { getProposalDepositAddress } from './sdk'
import type { Db, DaoProposalRow } from './db'
import { LIVE_STATES } from '../../../app/dao/states'
import type { Json } from '~/types/database.types'

export interface ProposalSyncReport {
  id: string
  before: string
  after: string
  actions: string[]
  errors: string[]
}

async function readRow(db: Db, id: string): Promise<DaoProposalRow | null> {
  const { data } = await db.from('dao_proposals').select('*').eq('id', id).maybeSingle()
  return data ?? null
}

async function recordSignature(db: Db, row: DaoProposalRow, key: string, signature: string): Promise<void> {
  const signatures = { ...((row.tx_signatures ?? {}) as Record<string, unknown>), [key]: signature }
  await db.from('dao_proposals').update({ tx_signatures: signatures as Json }).eq('id', row.id)
}

export async function syncProposal(db: Db, ctx: MirrorContext, initial: DaoProposalRow, nowMs = Date.now()): Promise<ProposalSyncReport> {
  const report: ProposalSyncReport = { id: initial.id, before: initial.state, after: initial.state, actions: [], errors: [] }
  const settings = ctx.settings
  const feePayer = feePayerKey(settings)
  const nowSec = Math.floor(nowMs / 1000)
  let row = initial

  const mirrored = await fetchAndMirror(db, ctx, row, nowSec)
  if (!mirrored.onChain) {
    // tx1 never landed. Let the author retry from the same row (same seed, same
    // address) rather than leaving it stuck in `submitting`.
    if (row.state === 'submitting' && nowMs - Date.parse(row.updated_at) > 10 * 60_000) {
      await db.from('dao_proposals').update({ state: 'failed' }).eq('id', row.id)
      report.actions.push('marked_failed_not_on_chain')
    }
    report.after = (await readRow(db, row.id))?.state ?? row.state
    return report
  }
  row = (await readRow(db, row.id)) ?? row

  const { governance, mint } = governanceFor(ctx, row)
  const proposalPk = new PublicKey(row.onchain_pubkey)

  // Finalize once the approve window AND the veto window are over.
  if ((row.state === 'cooloff' || row.state === 'voting') && mirrored.cooloffEndsAt != null && nowSec >= mirrored.cooloffEndsAt + 2) {
    try {
      const ixs = await finalizeInstructions(ctx.keys, {
        governance, proposal: proposalPk, proposalOwnerRecord: new PublicKey(row.token_owner_record), mint
      })
      const { blockhash } = await latestBlockhash(settings.solana)
      const tx = serverTx(ixs, feePayer.publicKey, blockhash)
      tx.sign(feePayer)
      const sent = await sendAndConfirm(settings.solana, tx)
      if (sent.outcome.ok) {
        report.actions.push('finalized')
        await recordSignature(db, row, 'finalize', sent.signature)
      } else {
        report.errors.push(`finalize_${sent.outcome.reason}`)
      }
    } catch (err) {
      report.errors.push(`finalize: ${String((err as Error).message).slice(0, 200)}`)
    }
    row = (await readRow(db, row.id)) ?? row
    const again = await fetchAndMirror(db, ctx, row, nowSec)
    Object.assign(mirrored, again)
    row = (await readRow(db, row.id)) ?? row
  }

  // Execute the (verified) transaction of a passed proposal.
  if (mirrored.needsExecute && row.state !== 'tampered') {
    try {
      const ixs = await executeInstructions(ctx.keys, {
        governance, proposal: proposalPk, transactionIndex: 0, instructions: mirrored.executeInstructions
      })
      const { blockhash } = await latestBlockhash(settings.solana)
      const tx = serverTx(ixs, feePayer.publicKey, blockhash)
      tx.sign(feePayer)
      const sent = await sendAndConfirm(settings.solana, tx)
      if (sent.outcome.ok) {
        report.actions.push('executed')
        await recordSignature(db, row, 'execute', sent.signature)
      } else {
        report.errors.push(`execute_${sent.outcome.reason}`)
      }
    } catch (err) {
      report.errors.push(`execute: ${String((err as Error).message).slice(0, 200)}`)
    }
    row = (await readRow(db, row.id)) ?? row
    await fetchAndMirror(db, ctx, row, nowSec)
    row = (await readRow(db, row.id)) ?? row
  }

  // Off-chain effects (credits, parameters, bounty transitions).
  try {
    const outcomes = await applyEffects(db, row)
    for (const o of outcomes) {
      if (o.status === 'applied') report.actions.push(`effect:${o.key}`)
      if (o.status === 'failed') report.errors.push(`effect:${o.key}: ${o.error}`)
    }
    await settleFailedBounty(db, row)
  } catch (err) {
    report.errors.push(`effects: ${String((err as Error).message).slice(0, 200)}`)
  }

  // Refund the author's proposal deposit once voting is over (permissionless).
  if (!LIVE_STATES.includes(row.state) || row.state === 'succeeded') {
    try {
      const deposit = await getProposalDepositAddress(ctx.keys.programId, proposalPk, new PublicKey(row.author_wallet))
      const [raw] = await getAccounts(settings.solana, [deposit.toBase58()])
      if (raw && raw.lamports > 0) {
        const ixs = await refundDepositInstructions(ctx.keys, proposalPk, new PublicKey(row.author_wallet))
        const { blockhash } = await latestBlockhash(settings.solana)
        const tx = serverTx(ixs, feePayer.publicKey, blockhash)
        tx.sign(feePayer)
        const sent = await sendAndConfirm(settings.solana, tx)
        if (sent.outcome.ok) {
          report.actions.push('deposit_refunded')
          await recordSignature(db, row, 'refund', sent.signature)
        }
      }
    } catch (err) {
      report.errors.push(`refund: ${String((err as Error).message).slice(0, 200)}`)
    }
  }

  report.after = (await readRow(db, row.id))?.state ?? row.state
  return report
}

export interface DaoSyncReport {
  proposals: ProposalSyncReport[]
  members: { synced: number; changed: number; errors: number }
  foreign?: ForeignReport[]
  supply?: { onChain: string; minted: number; ok: boolean }
  skipped?: 'lease_held' | 'disabled'
}

const SYNC_LEASE_SECONDS = 240

/** One full sweep: live proposals, then a batch of member weights, then the supply
 *  invariant. Bounded so a single tick stays well inside a Worker's budget. */
export async function runDaoSync(db: Db, settings: DaoSettings, opts: { maxProposals?: number; maxMembers?: number; holder?: string } = {}): Promise<DaoSyncReport> {
  const report: DaoSyncReport = { proposals: [], members: { synced: 0, changed: 0, errors: 0 } }
  if (!settings.enabled) return { ...report, skipped: 'disabled' }
  const holder = opts.holder ?? `sync-${crypto.randomUUID()}`
  const { data: leased } = await db.rpc('dao_take_lease', { p_name: 'dao:sync', p_holder: holder, p_seconds: SYNC_LEASE_SECONDS })
  if (!leased) return { ...report, skipped: 'lease_held' }

  const ctx = await mirrorContext(settings)
  await ensureTreasuryOwner(db, ctx)

  const { data: rows } = await db
    .from('dao_proposals')
    .select('*')
    .in('state', [...LIVE_STATES, 'failed'])
    .order('last_synced_at', { ascending: true, nullsFirst: true })
    .limit(opts.maxProposals ?? 12)
  // Flagged proposals stay mirrored while their veto window is open, so the council
  // sees live tallies and the window's end (their state is final; tallies are not).
  const { data: flagged } = await db
    .from('dao_proposals')
    .select('*')
    .eq('state', 'tampered')
    .gt('cooloff_ends_at', new Date().toISOString())
    .limit(10)
  for (const row of flagged ?? []) {
    try {
      await fetchAndMirror(db, ctx, row)
    } catch (err) {
      console.warn('[dao] could not mirror a flagged proposal', row.id, err)
    }
  }

  try {
    report.foreign = await detectForeignProposals(db, ctx)
  } catch (err) {
    console.error('[dao] foreign-proposal check failed', err)
  }

  for (const row of rows ?? []) {
    try {
      report.proposals.push(await syncProposal(db, ctx, row))
    } catch (err) {
      report.proposals.push({ id: row.id, before: row.state, after: row.state, actions: [], errors: [String((err as Error).message).slice(0, 200)] })
    }
  }

  // Drafts nobody signed (the composer's Back button, a closed wallet prompt) are
  // private and never reached chain; keep a day for a retry, then drop them.
  await db.from('dao_proposals').delete().eq('state', 'draft').lt('created_at', new Date(Date.now() - 86_400_000).toISOString())

  // Members: never synced, stale for a day, or orphaned/unlinked with weight left.
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString()
  const { data: members } = await db
    .from('dao_members')
    .select('*')
    .or(`last_synced_at.is.null,last_synced_at.lt.${dayAgo},and(user_id.is.null,minted_weight.gt.0),and(unlinked_at.not.is.null,minted_weight.gt.0)`)
    .order('last_synced_at', { ascending: true, nullsFirst: true })
    .limit(opts.maxMembers ?? 9)
  if (members?.length) {
    const outcomes = await syncMemberWeights(db, settings, members)
    report.members = {
      synced: outcomes.length,
      changed: outcomes.filter(o => o.changed).length,
      errors: outcomes.filter(o => o.error).length
    }
  }

  // Invariant: NXREP supply must equal the weight the database believes it minted.
  try {
    const supply = await getTokenSupply(settings.solana, settings.communityMint)
    const { data: weights } = await db.from('dao_members').select('minted_weight')
    const minted = (weights ?? []).reduce((sum, m) => sum + Number(m.minted_weight ?? 0), 0)
    report.supply = { onChain: supply.toString(), minted, ok: supply === BigInt(minted) }
    if (!report.supply.ok) console.error('[dao] NXREP supply invariant broken', report.supply)
  } catch (err) {
    console.warn('[dao] supply check failed', err)
  }
  return report
}

/** The marketplace DAO fee leg pays dao_params.treasury_owner — keep it pointed at
 *  this deployment's native treasury. */
async function ensureTreasuryOwner(db: Db, ctx: MirrorContext): Promise<void> {
  const want = ctx.treasury.treasuryNative.toBase58()
  const { data } = await db.from('dao_params').select('value').eq('key', 'treasury_owner').maybeSingle()
  if (data?.value === want) return
  await db.rpc('dao_set_param', { p_key: 'treasury_owner', p_value: want, p_proposal: null })
}
