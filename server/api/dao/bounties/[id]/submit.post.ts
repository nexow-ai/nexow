// POST /api/dao/bounties/[id]/submit — the claimant hands in their work: an https
// link and/or one of their published marketplace assets, plus a note. The council
// then reviews it and pays out through a payout proposal.

import { daoRoute, routeUuid } from '../../../../utils/dao/route'
import { daoError } from '../../../../utils/dao/errors'
import { failOn } from '../../../../utils/dao/db'
import { bountyView, usernames } from '../../../../utils/dao/views'
import type { DaoBountyView } from '../../../../../app/dao/types'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default defineEventHandler(async (event): Promise<DaoBountyView> => {
  const { db, userId } = await daoRoute(event)
  const id = routeUuid(event)
  const body = (await readBody<{ url?: unknown; assetId?: unknown; note?: unknown }>(event)) ?? {}
  const url = typeof body.url === 'string' ? body.url.trim() : ''
  const assetId = typeof body.assetId === 'string' && UUID_RE.test(body.assetId) ? body.assetId : null
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 2000) : ''
  if (url && (!/^https:\/\//i.test(url) || url.length > 500)) daoError(400, 'invalid', 'url')
  if (!url && !assetId) daoError(400, 'invalid', 'a link or an asset is required')

  const { data: bounty, error } = await db.from('dao_bounties').select('*').eq('id', id).maybeSingle()
  failOn(error, 'read bounty')
  if (!bounty || bounty.claimant_id !== userId) daoError(404, 'proposal_not_found')
  if (bounty.status !== 'claimed' && bounty.status !== 'submitted') daoError(409, 'bounty_not_open')
  if (assetId) {
    const { data: asset } = await db.from('marketplace_assets').select('author_id').eq('id', assetId).maybeSingle()
    if (!asset || asset.author_id !== userId) daoError(400, 'invalid', 'asset must be yours')
  }
  const { data } = await db.from('dao_bounties')
    .update({ status: 'submitted', submission_url: url || null, submission_asset_id: assetId, submission_note: note || null, submitted_at: new Date().toISOString() })
    .eq('id', id)
    .select('*')
    .single()
  return bountyView(data ?? bounty, await usernames(db, [userId]))
})
