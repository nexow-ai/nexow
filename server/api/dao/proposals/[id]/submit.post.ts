// POST /api/dao/proposals/[id]/submit — relay the author-signed create/insert
// transactions, then mirror the proposal from chain (it opens for voting the moment
// the sign-off lands).
//
// Body: { transactions: base64[] } — the transactions from the build, signed by the
// author's wallet. Also accepts { rebuild: true } to get fresh unsigned transactions
// for an existing draft (same seed and content) when the first blockhash expired.

import { daoRoute, routeUuid } from '../../../../utils/dao/route'
import { daoError, txBytes } from '../../../../utils/dao/errors'
import { failOn } from '../../../../utils/dao/db'
import { rebuildDraftTransactions, submitProposal } from '../../../../utils/dao/proposals'
import { proposalView, usernames } from '../../../../utils/dao/views'
import type { DaoProposalView, DaoUnsignedTxs } from '../../../../../app/dao/types'

export default defineEventHandler(async (event): Promise<DaoProposalView | DaoUnsignedTxs> => {
  const { db, settings, userId } = await daoRoute(event)
  const id = routeUuid(event)
  const { data: row, error } = await db.from('dao_proposals').select('*').eq('id', id).maybeSingle()
  failOn(error, 'read proposal')
  if (!row || row.author_id !== userId) daoError(404, 'proposal_not_found')
  if (row.state !== 'draft' && row.state !== 'failed') daoError(409, 'proposal_not_open', row.state)

  const body = (await readBody<{ transactions?: unknown; rebuild?: unknown }>(event)) ?? {}
  if (body.rebuild === true) {
    return { transactions: await rebuildDraftTransactions(settings, row) }
  }
  const list = Array.isArray(body.transactions) ? body.transactions : []
  const fresh = await submitProposal(db, settings, row, list.map(txBytes))
  return proposalView(fresh, await usernames(db, [fresh.author_id]))
})
