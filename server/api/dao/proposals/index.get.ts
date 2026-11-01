// GET /api/dao/proposals?filter=live|closed|mine&limit= — the ballot list.
// Drafts are never listed (not even the caller's: a draft is a pending wallet
// prompt, surfaced by the composer, not a ballot).

import { requestUserId } from '../../../utils/requestUser'
import { requireDao } from '../../../utils/dao/settings'
import { failOn } from '../../../utils/dao/db'
import { proposalView, usernames } from '../../../utils/dao/views'
import { serviceRoleClient } from '../../../utils/supabaseService'
import type { DaoProposalView } from '../../../../app/dao/types'

export default defineEventHandler(async (event): Promise<DaoProposalView[]> => {
  requireDao(event)
  const db = serviceRoleClient()
  const q = getQuery(event)
  const filter = String(q.filter ?? 'live')
  const limit = Math.min(100, Math.max(1, Number(q.limit) || 40))
  let query = db.from('dao_proposals').select('*').neq('state', 'draft').order('created_at', { ascending: false }).limit(limit)
  if (filter === 'live') query = query.in('state', ['submitting', 'voting', 'cooloff', 'succeeded', 'executing'])
  else if (filter === 'closed') query = query.in('state', ['defeated', 'vetoed', 'completed', 'cancelled', 'tampered', 'failed'])
  else if (filter === 'mine') {
    const userId = await requestUserId(event)
    if (!userId) return []
    query = query.eq('author_id', userId)
  }
  const { data, error } = await query
  failOn(error, 'list proposals')
  const rows = data ?? []
  const names = await usernames(db, rows.map(r => r.author_id))
  return rows.map(r => proposalView(r, names))
})
