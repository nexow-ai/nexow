// Off-chain effects of passed proposals — the half of the DAO the chain cannot do
// itself (credits are Nexow's own ledger; the marketplace fee is a database
// parameter).
//
// WHEN an effect may run:
//   * the mirror has just read the proposal from chain and it passed the tamper
//     check (a `tampered` row never reaches here);
//   * kinds with NO on-chain transactions apply on Succeeded (Realms leaves those in
//     Succeeded forever — there is nothing to execute);
//   * kinds WITH on-chain transactions apply on Completed, i.e. only after the USDC
//     actually moved.
//
// EXACTLY ONCE: every effect is a dao_effects row keyed (proposal, effect_key), and
// every money RPC carries an idempotency key derived from the same pair. Re-running
// the sync after a crash at any point re-applies nothing.

import type { Db, DaoProposalRow } from './db'
import { asPayload, hasOnChainTransactions } from '../../../app/dao/payload'
import type { Json } from '~/types/database.types'

type EffectKind = 'credits' | 'param' | 'bounty_open' | 'bounty_paid'

interface PlannedEffect {
  key: string
  kind: EffectKind
  detail: Record<string, unknown>
  run: () => Promise<void>
}

async function rpcOrThrow(db: Db, fn: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await (db.rpc as unknown as (f: string, a: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>)(fn, args)
  if (error) throw new Error(`${fn}: ${error.message}`)
  return data
}

/** Has this proposal reached the state its effects wait for? */
export function effectsDue(row: Pick<DaoProposalRow, 'state' | 'payload'>): boolean {
  const payload = asPayload(row.payload)
  if (!payload) return false
  return hasOnChainTransactions(payload) ? row.state === 'completed' : row.state === 'succeeded' || row.state === 'completed'
}

export function planEffects(db: Db, row: DaoProposalRow): PlannedEffect[] {
  const payload = asPayload(row.payload)
  if (!payload) return []
  const effects: PlannedEffect[] = []
  const pay = (userId: string, credits: number, keySuffix: string, fromReserved = false): PlannedEffect => ({
    key: `credits:${keySuffix}`,
    kind: 'credits',
    detail: { userId, credits, fromReserved },
    run: async () => {
      await rpcOrThrow(db, 'dao_pool_payout', {
        p_proposal: row.id,
        p_user_id: userId,
        p_amount: credits,
        p_key: `${row.id}:${keySuffix}`,
        p_from_reserved: fromReserved
      })
    }
  })

  switch (payload.kind) {
    case 'grant':
      if (payload.credits > 0 && payload.recipientUserId) effects.push(pay(payload.recipientUserId, payload.credits, `grant:${payload.recipientUserId}`))
      break
    case 'revenue_share':
      if (payload.mode === 'dao_fee') {
        effects.push({
          key: 'param:dao_fee_bps',
          kind: 'param',
          detail: { feeBps: payload.feeBps },
          run: async () => {
            await rpcOrThrow(db, 'dao_set_param', { p_key: 'dao_fee_bps', p_value: payload.feeBps, p_proposal: row.id })
          }
        })
      } else {
        for (const recipient of payload.recipients) {
          effects.push(pay(recipient.userId, recipient.credits, `reward:${recipient.userId}`))
        }
      }
      break
    case 'bounty':
      effects.push({
        key: 'bounty:open',
        kind: 'bounty_open',
        detail: { credits: payload.credits, usdcCents: payload.usdcCents },
        run: async () => {
          if (payload.credits > 0) {
            await rpcOrThrow(db, 'dao_pool_reserve', { p_proposal: row.id, p_amount: payload.credits, p_key: `${row.id}:bounty` })
          }
          const { error } = await db.from('dao_bounties').update({ status: 'open' }).eq('proposal_id', row.id).eq('status', 'funding')
          if (error) throw new Error(`open bounty: ${error.message}`)
        }
      })
      break
    case 'bounty_payout':
      if (payload.credits > 0 && payload.claimantUserId) {
        effects.push(pay(payload.claimantUserId, payload.credits, `bounty:${payload.bountyId}`, true))
      }
      effects.push({
        key: 'bounty:paid',
        kind: 'bounty_paid',
        detail: { bountyId: payload.bountyId },
        run: async () => {
          const signatures = (row.tx_signatures ?? {}) as Record<string, unknown>
          const { error } = await db
            .from('dao_bounties')
            .update({ status: 'paid', paid_at: new Date().toISOString(), payout_tx: typeof signatures.execute === 'string' ? signatures.execute : null })
            .eq('id', payload.bountyId)
          if (error) throw new Error(`pay bounty: ${error.message}`)
        }
      })
      break
    case 'roadmap':
      break
  }
  return effects
}

export interface EffectOutcome {
  key: string
  status: 'applied' | 'failed' | 'skipped'
  error?: string
}

/** Apply every due effect of `row` that has not been applied yet. */
export async function applyEffects(db: Db, row: DaoProposalRow): Promise<EffectOutcome[]> {
  if (!effectsDue(row)) return []
  const planned = planEffects(db, row)
  if (planned.length === 0) return []
  const { data: existing } = await db.from('dao_effects').select('effect_key, status').eq('proposal_id', row.id)
  const done = new Set((existing ?? []).filter(e => e.status === 'applied').map(e => e.effect_key))
  const outcomes: EffectOutcome[] = []
  for (const effect of planned) {
    if (done.has(effect.key)) {
      outcomes.push({ key: effect.key, status: 'skipped' })
      continue
    }
    await db.from('dao_effects').upsert(
      { proposal_id: row.id, effect_key: effect.key, kind: effect.kind, detail: effect.detail as Json, status: 'pending' },
      { onConflict: 'proposal_id,effect_key', ignoreDuplicates: true }
    )
    try {
      await effect.run()
      await db.from('dao_effects').update({ status: 'applied', applied_at: new Date().toISOString(), error: null })
        .eq('proposal_id', row.id).eq('effect_key', effect.key)
      outcomes.push({ key: effect.key, status: 'applied' })
    } catch (err) {
      const message = String((err as Error).message ?? err).slice(0, 500)
      await db.from('dao_effects').update({ status: 'failed', error: message })
        .eq('proposal_id', row.id).eq('effect_key', effect.key)
      outcomes.push({ key: effect.key, status: 'failed', error: message })
    }
  }
  return outcomes
}

/** A bounty whose funding (or payout) proposal ended without passing goes back. */
export async function settleFailedBounty(db: Db, row: DaoProposalRow): Promise<void> {
  if (!['defeated', 'vetoed', 'cancelled', 'tampered'].includes(row.state)) return
  const payload = asPayload(row.payload)
  if (payload?.kind === 'bounty') {
    await db.from('dao_bounties').update({ status: 'cancelled' }).eq('proposal_id', row.id).eq('status', 'funding')
  } else if (payload?.kind === 'bounty_payout') {
    await db.from('dao_bounties').update({ status: 'submitted', payout_proposal_id: null }).eq('id', payload.bountyId).eq('status', 'paying')
  }
}
