// GET /api/dao/stats — the numbers behind the DAO's charts, from the chain mirror:
//   * the last 14 days (UTC): members at each day's end, votes cast and their weight;
//   * voting power by reputation level (linked members only);
//   * how closed proposals ended, and how many of each kind were proposed;
//   * the credits pool's balance after each ledger entry (latest 60, oldest first).
// Public and read-only, like the overview: nothing here is per-user.

import { requireDao } from '../../utils/dao/settings'
import { failOn } from '../../utils/dao/db'
import { serviceRoleClient } from '../../utils/supabaseService'
import type { DaoStats } from '../../../app/dao/types'

const DAYS = 14
const DAY_MS = 86_400_000
const LEVELS = ['bronze', 'silver', 'gold', 'platinum', 'legend'] as const
const CLOSED = ['succeeded', 'completed', 'executing', 'defeated', 'vetoed', 'cancelled', 'failed', 'tampered'] as const

export default defineEventHandler(async (event): Promise<DaoStats> => {
  requireDao(event)
  const db = serviceRoleClient()
  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)
  const start = today.getTime() - (DAYS - 1) * DAY_MS
  const days = Array.from({ length: DAYS }, (_, i) => new Date(start + i * DAY_MS).toISOString().slice(0, 10))

  const [members, votes, proposals, pool] = await Promise.all([
    db.from('dao_members').select('level, minted_weight, linked_at, unlinked_at').limit(10_000),
    db.from('dao_votes').select('created_at, weight').eq('status', 'confirmed').gte('created_at', new Date(start).toISOString()).limit(10_000),
    db.from('dao_proposals').select('state, kind').neq('state', 'draft').limit(5_000),
    db.from('dao_credit_pool_ledger').select('balance_after, created_at').order('created_at', { ascending: false }).limit(60)
  ])
  failOn(members.error, 'stats members')
  failOn(votes.error, 'stats votes')
  failOn(proposals.error, 'stats proposals')
  failOn(pool.error, 'stats pool')

  // Members at the END of each day: linked by then, not yet unlinked.
  const memberRows = members.data ?? []
  const membersByDay = days.map((day, i) => {
    const end = start + (i + 1) * DAY_MS
    return {
      day,
      members: memberRows.filter(m => Date.parse(m.linked_at) < end && (!m.unlinked_at || Date.parse(m.unlinked_at) >= end)).length
    }
  })

  const votesByDay = days.map(day => ({ day, votes: 0, weight: 0 }))
  for (const v of votes.data ?? []) {
    const slot = votesByDay[Math.floor((Date.parse(v.created_at) - start) / DAY_MS)]
    if (!slot) continue
    slot.votes += 1
    slot.weight += v.weight
  }

  const active = memberRows.filter(m => !m.unlinked_at)
  const powerByLevel = LEVELS.map(level => {
    const rows = active.filter(m => m.level === level)
    return { level, members: rows.length, weight: rows.reduce((sum, m) => sum + (m.minted_weight ?? 0), 0) }
  })

  const outcomes = { passed: 0, defeated: 0, vetoed: 0, cancelled: 0 }
  const byKind: Record<string, number> = {}
  for (const p of proposals.data ?? []) {
    byKind[p.kind] = (byKind[p.kind] ?? 0) + 1
    if (!(CLOSED as readonly string[]).includes(p.state)) continue
    if (p.state === 'succeeded' || p.state === 'completed' || p.state === 'executing') outcomes.passed++
    else if (p.state === 'defeated') outcomes.defeated++
    else if (p.state === 'vetoed') outcomes.vetoed++
    else outcomes.cancelled++
  }

  const poolSeries = (pool.data ?? []).map(r => ({ at: r.created_at, balance: r.balance_after })).reverse()

  return { days, membersByDay, votesByDay, powerByLevel, outcomes, byKind, poolSeries }
})
