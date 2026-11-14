// POST /api/dao/rewards/preview — who a creator reward round would pay, before the
// proposal is drafted. Body: { windowDays, totalCredits, topN }. The draft route
// recomputes this server-side; the preview is only so the author sees the list.

import { daoRoute } from '../../../utils/dao/route'
import { daoError } from '../../../utils/dao/errors'
import { rewardRecipients } from '../../../utils/dao/proposals'
import { DAO_MAX_CREDITS, DAO_MAX_REWARD_RECIPIENTS, DAO_REWARD_WINDOWS } from '../../../../app/dao/payload'
import type { DaoRewardPreview } from '../../../../app/dao/types'

export default defineEventHandler(async (event): Promise<DaoRewardPreview> => {
  const { db } = await daoRoute(event)
  const body = (await readBody<{ windowDays?: unknown; totalCredits?: unknown; topN?: unknown }>(event)) ?? {}
  const windowDays = Number(body.windowDays)
  const totalCredits = Number(body.totalCredits)
  const topN = Math.min(DAO_MAX_REWARD_RECIPIENTS, Math.max(1, Math.floor(Number(body.topN) || 10)))
  if (!(DAO_REWARD_WINDOWS as readonly number[]).includes(windowDays)) daoError(400, 'invalid', 'windowDays')
  if (!Number.isInteger(totalCredits) || totalCredits <= 0 || totalCredits > DAO_MAX_CREDITS) daoError(400, 'invalid', 'totalCredits')
  return { windowDays, totalCredits, recipients: await rewardRecipients(db, windowDays, totalCredits, topN) }
})
