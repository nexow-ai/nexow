// GET /api/dao/bounties?status=open|active|all — the bounty board.

import { requireDao } from '../../../utils/dao/settings'
import { failOn } from '../../../utils/dao/db'
import { bountyView, usernames } from '../../../utils/dao/views'
import { serviceRoleClient } from '../../../utils/supabaseService'
import type { DaoBountyView } from '../../../../app/dao/types'

export default defineEventHandler(async (event): Promise<(DaoBountyView & { title: string })[]> => {
  requireDao(event)
  const db = serviceRoleClient()
  const status = String(getQuery(event).status ?? 'active')
  let query = db.from('dao_bounties').select('*').order('created_at', { ascending: false }).limit(60)
  if (status === 'open') query = query.eq('status', 'open')
  else if (status === 'active') query = query.in('status', ['open', 'claimed', 'submitted', 'paying'])
  const { data, error } = await query
  failOn(error, 'list bounties')
  const rows = data ?? []
  const names = await usernames(db, rows.map(r => r.claimant_id))
  const titles = new Map<string, string>()
  if (rows.length) {
    const { data: props } = await db.from('dao_proposals').select('id, title').in('id', rows.map(r => r.proposal_id))
    for (const p of props ?? []) titles.set(p.id, p.title)
  }
  return rows.map(r => ({ ...bountyView(r, names), title: titles.get(r.proposal_id) ?? '' }))
})
