// POST /api/dao/bounties/[id]/claim — take an open bounty (one claimant at a time).
// Body { release: true } gives it back while still only claimed.
//
// Paid to the claimant's DAO wallet, so claiming requires a linked membership.

import { daoRoute, routeUuid } from '../../../../utils/dao/route'
import { daoError } from '../../../../utils/dao/errors'
import { activeMember, failOn } from '../../../../utils/dao/db'
import { bountyView, usernames } from '../../../../utils/dao/views'
import type { DaoBountyView } from '../../../../../app/dao/types'

export default defineEventHandler(async (event): Promise<DaoBountyView> => {
  const { db, userId } = await daoRoute(event)
  const id = routeUuid(event)
  const body = (await readBody<{ release?: unknown }>(event)) ?? {}
  const { data: bounty, error } = await db.from('dao_bounties').select('*').eq('id', id).maybeSingle()
  failOn(error, 'read bounty')
  if (!bounty) daoError(404, 'proposal_not_found')

  if (body.release === true) {
    if (bounty.claimant_id !== userId || bounty.status !== 'claimed') daoError(409, 'bounty_not_open')
    const { data } = await db.from('dao_bounties')
      .update({ status: 'open', claimant_id: null, claimant_wallet: null, claimed_at: null })
      .eq('id', id).eq('status', 'claimed').select('*').single()
    return bountyView(data ?? bounty, new Map())
  }

  const member = await activeMember(db, userId)
  if (!member) daoError(403, 'not_member')
  if (bounty.status !== 'open' || Date.parse(`${bounty.deadline}T23:59:59Z`) < Date.now()) daoError(409, 'bounty_not_open')
  // Conditional update: two claimants racing → exactly one wins.
  const { data, error: upErr } = await db.from('dao_bounties')
    .update({ status: 'claimed', claimant_id: userId, claimant_wallet: member.wallet, claimed_at: new Date().toISOString() })
    .eq('id', id).eq('status', 'open')
    .select('*')
    .maybeSingle()
  failOn(upErr, 'claim bounty')
  if (!data) daoError(409, 'bounty_not_open')
  return bountyView(data, await usernames(db, [userId]))
})
