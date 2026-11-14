// POST /api/dao/proposals/[id]/refresh — sync ONE proposal from chain now: mirror
// its tallies and state, finalize it once the cool-off ends, execute its
// transaction, apply its effects. This is the production path on dev/stg (no cron
// triggers there) and makes results appear without waiting for the next sweep.
// Anyone may call it — every step is permissionless or idempotent — but a
// proposal synced in the last 10 seconds is returned as-is.

import { routeUuid } from '../../../../utils/dao/route'
import { daoError } from '../../../../utils/dao/errors'
import { requireDao } from '../../../../utils/dao/settings'
import { failOn } from '../../../../utils/dao/db'
import { mirrorContext } from '../../../../utils/dao/mirror'
import { syncProposal } from '../../../../utils/dao/sync'
import { proposalView, usernames } from '../../../../utils/dao/views'
import { serviceRoleClient } from '../../../../utils/supabaseService'
import type { DaoProposalView } from '../../../../../app/dao/types'

const MIN_INTERVAL_MS = 10_000

export default defineEventHandler(async (event): Promise<DaoProposalView> => {
  const settings = requireDao(event)
  const db = serviceRoleClient()
  const id = routeUuid(event)
  const { data: row, error } = await db.from('dao_proposals').select('*').eq('id', id).maybeSingle()
  failOn(error, 'read proposal')
  if (!row || row.state === 'draft') daoError(404, 'proposal_not_found')
  const fresh = row.last_synced_at && Date.now() - Date.parse(row.last_synced_at) < MIN_INTERVAL_MS
  if (!fresh) {
    await syncProposal(db, await mirrorContext(settings), row)
  }
  const { data: after } = await db.from('dao_proposals').select('*').eq('id', id).single()
  return proposalView(after ?? row, await usernames(db, [(after ?? row).author_id]))
})
