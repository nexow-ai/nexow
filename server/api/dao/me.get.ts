// GET /api/dao/me — the caller's DAO membership: linked wallet, the weight they
// hold on chain, the weight their reputation earns, and whether they can propose.

import { daoRoute } from '../../utils/dao/route'
import { membershipView } from '../../utils/dao/membership'
import type { DaoMembership } from '../../../app/dao/types'

export default defineEventHandler(async (event): Promise<DaoMembership> => {
  const { db, settings, userId } = await daoRoute(event)
  return membershipView(db, settings, userId)
})
