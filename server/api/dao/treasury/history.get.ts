// GET /api/dao/treasury/history — the treasury's USDC over time, from the chain: the
// balance after each of the latest movements (oldest first, ending at now) and the
// latest movements themselves. Public and read-only; a failed chain read is an empty
// history (not cached by the browser), never a 500.

import { requireDao } from '../../../utils/dao/settings'
import { treasuryHistory } from '../../../utils/dao/treasuryHistory'
import type { DaoTreasuryHistory } from '../../../../app/dao/types'

export default defineEventHandler(async (event): Promise<DaoTreasuryHistory> => {
  const settings = requireDao(event)
  const { value, ok } = await treasuryHistory(settings)
  setResponseHeader(event, 'cache-control', ok ? 'public, max-age=60' : 'no-store')
  return value
})
