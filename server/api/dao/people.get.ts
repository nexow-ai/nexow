// GET /api/dao/people — the people behind the votes: the leaderboard (top 50 active
// members by voting power, then votes cast), who voted in the last 24 h, streaks and
// badges (server/utils/dao/people.ts). Public and read-only, like the stats: nothing
// here is per-user.

import { requireDao } from '../../utils/dao/settings'
import { loadPeople } from '../../utils/dao/people'
import { serviceRoleClient } from '../../utils/supabaseService'
import type { DaoPeople } from '../../../app/dao/types'

export default defineEventHandler(async (event): Promise<DaoPeople> => {
  requireDao(event)
  return loadPeople(serviceRoleClient())
})
