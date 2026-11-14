// POST /api/dao/votes/confirm — record a vote the voter sent THEMSELVES (council
// vetoes, council approvals of bounty payouts). The chain is asked whether the
// VoteRecord exists; the claim in the request is not trusted.

import { PublicKey } from '@solana/web3.js'
import { daoRoute } from '../../../utils/dao/route'
import { daoError } from '../../../utils/dao/errors'
import { failOn } from '../../../utils/dao/db'
import { daoKeys, memberTokenOwnerRecord } from '../../../utils/dao/build'
import { confirmSignature, getAccount } from '../../../utils/dao/chain'
import { getVoteRecordAddress } from '../../../utils/dao/sdk'
import { fetchAndMirror, mirrorContext } from '../../../utils/dao/mirror'
import { syncProposal } from '../../../utils/dao/sync'
import { voteView, usernames } from '../../../utils/dao/views'
import type { DaoVoteView } from '../../../../app/dao/types'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default defineEventHandler(async (event): Promise<DaoVoteView> => {
  const { db, settings, userId } = await daoRoute(event)
  const body = (await readBody<{ voteId?: unknown; signature?: unknown }>(event)) ?? {}
  const voteId = typeof body.voteId === 'string' && UUID_RE.test(body.voteId) ? body.voteId : ''
  const signature = typeof body.signature === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(body.signature) ? body.signature : ''
  if (!voteId || !signature) daoError(400, 'invalid')

  const { data: vote, error } = await db.from('dao_votes').select('*').eq('id', voteId).maybeSingle()
  failOn(error, 'read vote')
  if (!vote || vote.voter_id !== userId) daoError(404, 'proposal_not_found')
  const { data: proposal } = await db.from('dao_proposals').select('*').eq('id', vote.proposal_id).single()
  if (!proposal) daoError(404, 'proposal_not_found')

  const keys = daoKeys(settings)
  const council = vote.choice === 'veto' || proposal.governance === 'bounty'
  const tor = await memberTokenOwnerRecord(keys, new PublicKey(vote.wallet), council ? keys.councilMint : keys.communityMint)
  await confirmSignature(settings.solana, signature, 30_000)
  const record = await getAccount(settings.solana, (await getVoteRecordAddress(keys.programId, new PublicKey(proposal.onchain_pubkey), tor)).toBase58())
  if (!record) daoError(409, 'invalid', 'no vote record on chain yet')

  const { data: updated } = await db.from('dao_votes')
    .update({ status: 'confirmed', tx_signature: signature, updated_at: new Date().toISOString() })
    .eq('id', voteId)
    .select('*')
    .single()
  try {
    const ctx = await mirrorContext(settings)
    // A council approval with Early tipping can pass the payout immediately: run the
    // whole sync so it executes now rather than at the next sweep.
    if (proposal.governance === 'bounty') await syncProposal(db, ctx, proposal)
    else await fetchAndMirror(db, ctx, proposal)
  } catch (err) {
    console.warn('[dao] mirror after confirm failed', err)
  }
  return voteView(updated ?? vote, await usernames(db, [userId]))
})
