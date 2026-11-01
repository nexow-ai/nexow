// @vitest-environment node
//
// Off-chain effects: due only once the chain says so, and applied exactly once.

import { describe, expect, it } from 'vitest'
import { applyEffects, effectsDue, planEffects } from '../../../server/utils/dao/effects'
import type { Db, DaoProposalRow } from '../../../server/utils/dao/db'

const USER = '11111111-2222-4333-8444-555555555555'

function fakeDb() {
  const effects = new Map<string, { status: string }>()
  const rpcs: { fn: string; args: Record<string, unknown> }[] = []
  const updates: { table: string; values: unknown }[] = []
  const chain = (table: string) => {
    const q: Record<string, unknown> = {}
    let pendingUpdate: unknown = null
    let filters: Record<string, unknown> = {}
    Object.assign(q, {
      select: () => q,
      eq: (col: string, val: unknown) => { filters[col] = val; return q },
      upsert: (row: { effect_key: string }) => {
        if (!effects.has(row.effect_key)) effects.set(row.effect_key, { status: 'pending' })
        return Promise.resolve({ error: null })
      },
      update: (values: unknown) => { pendingUpdate = values; filters = {}; return q },
      then: (resolve: (v: unknown) => void) => {
        if (pendingUpdate) {
          updates.push({ table, values: pendingUpdate })
          if (table === 'dao_effects' && typeof filters.effect_key === 'string') {
            effects.set(filters.effect_key, { status: (pendingUpdate as { status: string }).status })
          }
          pendingUpdate = null
          return resolve({ error: null })
        }
        return resolve({ data: [...effects].map(([effect_key, e]) => ({ effect_key, status: e.status })), error: null })
      }
    })
    return q
  }
  const db = {
    from: chain,
    rpc: (fn: string, args: Record<string, unknown>) => { rpcs.push({ fn, args }); return Promise.resolve({ data: true, error: null }) }
  } as unknown as Db
  return { db, rpcs, updates, effects }
}

function row(over: Partial<DaoProposalRow>): DaoProposalRow {
  return { id: 'p1', state: 'succeeded', tx_signatures: {}, ...over } as DaoProposalRow
}

describe('effectsDue', () => {
  it('waits for Completed when USDC moves on chain, Succeeded otherwise', () => {
    const grant = { kind: 'grant', recipientWallet: 'x', recipientUserId: USER, usdcCents: 100, credits: 5 }
    expect(effectsDue(row({ state: 'succeeded', payload: grant }))).toBe(false)
    expect(effectsDue(row({ state: 'completed', payload: grant }))).toBe(true)
    const fee = { kind: 'revenue_share', mode: 'dao_fee', feeBps: 100 }
    expect(effectsDue(row({ state: 'succeeded', payload: fee }))).toBe(true)
    expect(effectsDue(row({ state: 'voting', payload: fee }))).toBe(false)
    expect(effectsDue(row({ state: 'tampered', payload: fee }))).toBe(false)
  })
})

describe('applyEffects', () => {
  it('pays a reward round once per recipient, with stable idempotency keys', async () => {
    const { db, rpcs } = fakeDb()
    const payload = { kind: 'revenue_share', mode: 'reward_round', metric: 'installs', windowDays: 30, recipients: [{ userId: USER, username: 'ada', credits: 40 }] }
    const r = row({ payload })
    const first = await applyEffects(db, r)
    expect(first.map(o => o.status)).toEqual(['applied'])
    expect(rpcs).toEqual([{ fn: 'dao_pool_payout', args: { p_proposal: 'p1', p_user_id: USER, p_amount: 40, p_key: `p1:reward:${USER}`, p_from_reserved: false } }])
    const second = await applyEffects(db, r)
    expect(second.map(o => o.status)).toEqual(['skipped'])
    expect(rpcs).toHaveLength(1)
  })

  it('sets the marketplace fee through dao_set_param', async () => {
    const { db, rpcs } = fakeDb()
    await applyEffects(db, row({ payload: { kind: 'revenue_share', mode: 'dao_fee', feeBps: 150 } }))
    expect(rpcs).toEqual([{ fn: 'dao_set_param', args: { p_key: 'dao_fee_bps', p_value: 150, p_proposal: 'p1' } }])
  })

  it('reserves bounty credits and opens the bounty when funding completes', async () => {
    const { db, rpcs, updates } = fakeDb()
    await applyEffects(db, row({ state: 'completed', payload: { kind: 'bounty', usdcCents: 100, credits: 7, deadline: '2026-12-01' } }))
    expect(rpcs).toEqual([{ fn: 'dao_pool_reserve', args: { p_proposal: 'p1', p_amount: 7, p_key: 'p1:bounty' } }])
    expect(updates.some(u => u.table === 'dao_bounties' && (u.values as { status?: string }).status === 'open')).toBe(true)
  })

  it('applies nothing for a roadmap vote', () => {
    const { db } = fakeDb()
    expect(planEffects(db, row({ payload: { kind: 'roadmap', area: 'product' } }))).toEqual([])
  })
})
