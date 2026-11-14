// POST /api/dao/sync — run a full DAO sweep now. Council only: it is the manual
// stand-in for the cron on dev/stg (no cron triggers there), and it spends the fee
// payer's SOL on finalize/execute.

import { daoRoute } from '../../utils/dao/route'
import { daoError } from '../../utils/dao/errors'
import { activeMember } from '../../utils/dao/db'
import { runDaoSync, type DaoSyncReport } from '../../utils/dao/sync'

export default defineEventHandler(async (event): Promise<DaoSyncReport> => {
  const { db, settings, userId } = await daoRoute(event)
  const member = await activeMember(db, userId)
  if (!member?.is_council) daoError(403, 'not_council')
  return runDaoSync(db, settings, { holder: `manual-${userId}` })
})
