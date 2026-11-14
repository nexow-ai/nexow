// GET /api/dao/proposals/[id] — one proposal with its votes, its bounty (if any)
// and the caller's own vote.

import { requestUserId } from '../../../../utils/requestUser'
import { requireDao } from '../../../../utils/dao/settings'
import { routeUuid } from '../../../../utils/dao/route'
import { daoError } from '../../../../utils/dao/errors'
import { failOn } from '../../../../utils/dao/db'
import { bountyView, faceOf, latestVoters, namesOf, profiles, proposalView, voteView } from '../../../../utils/dao/views'
import { serviceRoleClient } from '../../../../utils/supabaseService'
import type { DaoBountyView, DaoProposalView, DaoVoteView } from '../../../../../app/dao/types'

export interface DaoProposalDetail {
  proposal: DaoProposalView
  votes: DaoVoteView[]
  bounty: DaoBountyView | null
  myVote: DaoVoteView | null
}

export default defineEventHandler(async (event): Promise<DaoProposalDetail> => {
  requireDao(event)
  const db = serviceRoleClient()
  const id = routeUuid(event)
  const userId = await requestUserId(event)
  const { data: row, error } = await db.from('dao_proposals').select('*').eq('id', id).maybeSingle()
  failOn(error, 'read proposal')
  if (!row || (row.state === 'draft' && row.author_id !== userId)) daoError(404, 'proposal_not_found')

  const [{ data: votes }, { data: bounty }] = await Promise.all([
    db.from('dao_votes').select('*').eq('proposal_id', id).eq('status', 'confirmed').order('created_at', { ascending: false }).limit(200),
    row.kind === 'bounty'
      ? db.from('dao_bounties').select('*').eq('proposal_id', id).maybeSingle()
      : row.kind === 'bounty_payout'
        ? db.from('dao_bounties').select('*').eq('payout_proposal_id', id).maybeSingle()
        : Promise.resolve({ data: null })
  ])
  const people = await profiles(db, [row.author_id, ...(votes ?? []).map(v => v.voter_id), bounty?.claimant_id])
  const names = namesOf(people)
  const voteViews = (votes ?? []).map(v => voteView(v, people))
  // The stack comes from the votes already read (newest first): no extra query.
  const voters = (latestVoters(votes ?? []).get(row.id) ?? []).map(v => faceOf(v.voter_id, people))
  return {
    proposal: { ...proposalView(row, names), voters },
    votes: voteViews,
    bounty: bounty ? bountyView(bounty, names) : null,
    myVote: userId ? voteViews.find(v => v.voterId === userId) ?? null : null
  }
})
