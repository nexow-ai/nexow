// POST /api/dao/members/sync — recompute the caller's voting power from their
// current reputation and bring the chain in line (e.g. right after a level-up).
// At most once a minute per member; otherwise it just reports the current state.

import { daoRoute } from '../../../utils/dao/route'
import { daoError } from '../../../utils/dao/errors'
import { activeMember } from '../../../utils/dao/db'
import { membershipView, syncOne } from '../../../utils/dao/membership'
import type { DaoMembership } from '../../../../app/dao/types'

const MIN_INTERVAL_MS = 60_000

export default defineEventHandler(async (event): Promise<DaoMembership> => {
  const { db, settings, userId } = await daoRoute(event)
  const member = await activeMember(db, userId)
  if (!member) daoError(404, 'not_member')
  const recent = member.last_synced_at && Date.now() - Date.parse(member.last_synced_at) < MIN_INTERVAL_MS
  const row = recent ? member : await syncOne(db, settings, member)
  return membershipView(db, settings, userId, row)
})
