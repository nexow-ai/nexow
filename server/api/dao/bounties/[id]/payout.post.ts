// POST /api/dao/bounties/[id]/payout — a council member drafts the PAYOUT proposal
// for a submitted bounty: a council-only proposal on the Bounty governance that
// transfers the escrowed USDC to the claimant (and, as its effect, pays the
// reserved credits). Returns the transactions for the council wallet to sign; then
// the usual /api/dao/proposals/[id]/submit, and council approvals via /votes.

import { daoRoute, routeUuid } from '../../../../utils/dao/route'
import { daoError } from '../../../../utils/dao/errors'
import { activeMember, failOn } from '../../../../utils/dao/db'
import { buildProposalDraft } from '../../../../utils/dao/proposals'
import type { DaoBountyPayoutPayload } from '../../../../../app/dao/payload'
import type { DaoBuiltProposal } from '../../../../../app/dao/types'

export default defineEventHandler(async (event): Promise<DaoBuiltProposal> => {
  const { db, settings, userId } = await daoRoute(event)
  const id = routeUuid(event)
  const member = await activeMember(db, userId)
  if (!member?.is_council) daoError(403, 'not_council')

  const { data: bounty, error } = await db.from('dao_bounties').select('*').eq('id', id).maybeSingle()
  failOn(error, 'read bounty')
  if (!bounty || bounty.status !== 'submitted' || !bounty.claimant_wallet) daoError(409, 'bounty_not_open')
  const { data: funding } = await db.from('dao_proposals').select('title').eq('id', bounty.proposal_id).single()

  const payload: DaoBountyPayoutPayload = {
    kind: 'bounty_payout',
    bountyId: bounty.id,
    claimantUserId: bounty.claimant_id,
    claimantWallet: bounty.claimant_wallet,
    usdcCents: Number(bounty.usdc_cents),
    credits: Number(bounty.credits)
  }
  const title = `Pay bounty: ${(funding?.title ?? 'bounty').slice(0, 100)}`
  const draft = await buildProposalDraft(db, settings, {
    authorId: userId,
    authorWallet: member.wallet,
    governance: 'bounty',
    content: { kind: 'bounty_payout', title, body: bounty.submission_note ?? '', payload }
  })
  return {
    proposalId: draft.row.id,
    onchainPubkey: draft.row.onchain_pubkey,
    transactions: draft.transactions,
    estimatedCostLamports: draft.estimatedCostLamports
  }
})
