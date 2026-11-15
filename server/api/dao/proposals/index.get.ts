// GET /api/dao/proposals?filter=live|closed|mine&limit= — the ballot list.
// Drafts are never listed (not even the caller's: a draft is a pending wallet
// prompt, surfaced by the composer, not a ballot).

import { daoCursorPredicate, decodeDaoProposalCursor, encodeDaoProposalCursor } from '../../../utils/dao/pagination'
import { daoError } from '../../../utils/dao/errors'
import { requestUserId } from '../../../utils/requestUser'
import { requireDao } from '../../../utils/dao/settings'
import { failOn } from '../../../utils/dao/db'
import { faceOf, latestVoters, namesOf, profiles, proposalView, recentVotes } from '../../../utils/dao/views'
import { serviceRoleClient } from '../../../utils/supabaseService'
import type { DaoProposalView } from '../../../../app/dao/types'

export interface DaoProposalPage { proposals: DaoProposalView[]; nextCursor: string | null }

export default defineEventHandler(async (event): Promise<DaoProposalView[] | DaoProposalPage> => {
  requireDao(event)
  const db = serviceRoleClient()
  const q = getQuery(event)
  const paged = q.page === '1'
  const filter = String(q.filter ?? 'live')
  if (paged && !['live', 'closed', 'mine', 'all'].includes(filter)) daoError(400, 'invalid', 'Unknown proposal filter')
  const limit = Math.min(100, Math.max(1, Math.floor(Number(q.limit) || (paged ? 20 : 40))))
  let cursor: ReturnType<typeof decodeDaoProposalCursor> = null
  if (paged) {
    setResponseHeader(event, 'cache-control', 'private, no-store')
    try { cursor = decodeDaoProposalCursor(q.cursor) } catch { daoError(400, 'invalid', 'Invalid proposal cursor') }
  }
  const userId = await requestUserId(event)
  let query = db.from('dao_proposals').select('*').neq('state', 'draft').order('created_at', { ascending: false })
  if (paged) query = query.order('id', { ascending: false })
  if (cursor) query = query.or(daoCursorPredicate(cursor))
  query = query.limit(paged ? limit + 1 : limit)
  if (filter === 'live') query = query.in('state', ['submitting', 'voting', 'cooloff', 'succeeded', 'executing'])
  else if (filter === 'closed') query = query.in('state', ['defeated', 'vetoed', 'completed', 'cancelled', 'tampered', 'failed'])
  else if (filter === 'mine') {
    if (!userId) return paged ? { proposals: [], nextCursor: null } : []
    query = query.eq('author_id', userId)
  }
  const { data, error } = await query
  failOn(error, 'list proposals')
  const fetched = data ?? []
  const rows = paged ? fetched.slice(0, limit) : fetched
  const nextCursor = paged && fetched.length > limit && rows.length
    ? encodeDaoProposalCursor(rows[rows.length - 1]!) : null
  const ids = rows.map(r => r.id)
  // One dao_votes read for every card's voter stack, then ONE profiles read for the
  // authors and the stacked voters together — no per-proposal round trips.
  const [mine, recent] = await Promise.all([myChoices(db, userId, ids), recentVotes(db, ids)])
  const stacks = recent ? latestVoters(recent) : null
  const people = await profiles(db, [
    ...rows.map(r => r.author_id),
    ...[...(stacks?.values() ?? [])].flat().map(v => v.voter_id)
  ])
  const names = namesOf(people)
  const proposals = rows.map(r => ({
    ...proposalView(r, names),
    myChoice: userId ? mine.get(r.id) ?? null : null,
    // Left out (not []) when the votes couldn't be read, so a card never claims
    // "nobody voted" on a ballot that has voters.
    ...(stacks ? { voters: (stacks.get(r.id) ?? []).map(v => faceOf(v.voter_id, people)) } : {})
  }))
  return paged ? { proposals, nextCursor } : proposals
})

/** The caller's confirmed votes on these proposals — so a card knows whether to offer
 *  the one-tap vote or say how you voted. One query for the whole page. */
async function myChoices(db: ReturnType<typeof serviceRoleClient>, userId: string | null, ids: string[]): Promise<Map<string, 'approve' | 'deny' | 'veto'>> {
  const out = new Map<string, 'approve' | 'deny' | 'veto'>()
  if (!userId || !ids.length) return out
  const { data, error } = await db.from('dao_votes')
    .select('proposal_id, choice')
    .eq('voter_id', userId)
    .eq('status', 'confirmed')
    .in('proposal_id', ids)
  // Advisory: a failed read only costs the card its "you voted" line — the vote
  // itself is still refused server-side if it was already cast.
  if (error) return out
  for (const v of data ?? []) {
    if (v.choice === 'approve' || v.choice === 'deny' || v.choice === 'veto') out.set(v.proposal_id, v.choice)
  }
  return out
}
