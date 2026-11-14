// POST /api/dao/members/unlink — leave the DAO (or prepare to switch wallets).
//
// The wallet's voting power is revoked on chain right away (target 0). Votes it
// already cast stay counted — that is how on-chain voting works — which is why a
// NEW wallet linked afterwards waits out the voting + cool-off window before it is
// given any weight (server/utils/dao/membership.ts).

import { daoRoute } from '../../../utils/dao/route'
import { daoError } from '../../../utils/dao/errors'
import { activeMember, failOn } from '../../../utils/dao/db'
import { membershipView, syncOne } from '../../../utils/dao/membership'
import type { DaoMembership } from '../../../../app/dao/types'

export default defineEventHandler(async (event): Promise<DaoMembership> => {
  const { db, settings, userId } = await daoRoute(event)
  const member = await activeMember(db, userId)
  if (!member) daoError(404, 'not_member')
  const { data, error } = await db
    .from('dao_members')
    .update({ unlinked_at: new Date().toISOString(), target_weight: 0, updated_at: new Date().toISOString() })
    .eq('id', member.id)
    .select('*')
    .single()
  failOn(error, 'unlink DAO wallet')
  await syncOne(db, settings, data!)
  return membershipView(db, settings, userId, null)
})
