// POST /api/dao/votes/build — build the vote transaction for the caller's wallet.
//
// Body: { proposalId, choice: 'approve' | 'deny' | 'veto' }
//
//   * approve/deny on a community proposal → SPONSORED: the server's fee payer is
//     the transaction fee payer and pays the VoteRecord rent; the member signs as
//     governance authority, then hands the transaction back to /votes/submit, which
//     co-signs only if the bytes are exactly these.
//   * veto (council, during voting or cool-off), or any vote on a council-only
//     Bounty-governance proposal → the council wallet pays its own way, sends the
//     transaction itself, and reports the signature to /votes/confirm.

import { PublicKey } from '@solana/web3.js'
import { daoRoute } from '../../../utils/dao/route'
import { daoError } from '../../../utils/dao/errors'
import { activeMember, failOn } from '../../../utils/dao/db'
import { buildVoteTx, daoKeys, type DaoChoice } from '../../../utils/dao/build'
import { latestBlockhash } from '../../../utils/dao/chain'
import { feePayerKey } from '../../../utils/dao/keys'
import { sha256Hex } from '../../../utils/dao/cosign'
import { sponsorshipAvailable } from '../../../utils/dao/votes'
import { readEventEnv } from '../../../utils/runtimeEnv'
import { vetoWindowOpen } from '../../../../app/dao/states'
import type { DaoBuiltVote } from '../../../../app/dao/types'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default defineEventHandler(async (event): Promise<DaoBuiltVote> => {
  const { db, settings, userId } = await daoRoute(event)
  const body = (await readBody<{ proposalId?: unknown; choice?: unknown }>(event)) ?? {}
  const proposalId = typeof body.proposalId === 'string' && UUID_RE.test(body.proposalId) ? body.proposalId : ''
  const choice = body.choice
  if (!proposalId || (choice !== 'approve' && choice !== 'deny' && choice !== 'veto')) daoError(400, 'invalid')

  const member = await activeMember(db, userId)
  if (!member) daoError(403, 'not_member')
  const { data: proposal, error } = await db.from('dao_proposals').select('*').eq('id', proposalId).maybeSingle()
  failOn(error, 'read proposal')
  if (!proposal) daoError(404, 'proposal_not_found')

  const keys = daoKeys(settings)
  const now = Date.now()
  const votingOpen = proposal.state === 'voting' && (!proposal.voting_ends_at || Date.parse(proposal.voting_ends_at) > now)
  const vetoOpen = vetoWindowOpen(proposal.state, proposal.cooloff_ends_at, now)
  const councilOnly = proposal.governance === 'bounty'

  let sponsored = false
  let mint = keys.communityMint
  let governance = keys.treasuryGovernance
  let payer = new PublicKey(member.wallet)
  if (choice === 'veto') {
    if (councilOnly) daoError(400, 'invalid', 'bounty payouts are approved or denied, not vetoed')
    if (!member.is_council) daoError(403, 'not_council')
    if (!vetoOpen) daoError(409, 'proposal_not_open')
    mint = keys.councilMint
  } else if (councilOnly) {
    if (!member.is_council) daoError(403, 'not_council')
    if (!votingOpen) daoError(409, 'proposal_not_open')
    mint = keys.councilMint
    governance = keys.bountyGovernance
  } else {
    if (!votingOpen) daoError(409, 'proposal_not_open')
    if (member.minted_weight <= 0) daoError(403, 'no_weight')
    sponsored = true
    payer = feePayerKey(settings).publicKey
  }

  const { data: existing } = await db.from('dao_votes').select('*').eq('proposal_id', proposalId).eq('voter_id', userId).maybeSingle()
  if (existing && (existing.status === 'confirmed' || existing.status === 'sent')) daoError(409, 'already_voted')
  if (sponsored && !(await sponsorshipAvailable(event, db, settings, userId, payer.toBase58()))) daoError(429, 'sponsor_budget')

  const priority = settings.solana.cluster === 'mainnet-beta'
    ? Math.max(0, Number(readEventEnv(event, 'NEXOW_DAO_PRIORITY_MICROLAMPORTS')) || 0)
    : 0
  const { blockhash } = await latestBlockhash(settings.solana)
  const tx = await buildVoteTx(keys, {
    governance,
    proposal: new PublicKey(proposal.onchain_pubkey),
    proposalOwnerRecord: new PublicKey(proposal.token_owner_record),
    voter: new PublicKey(member.wallet),
    mint,
    choice: choice as DaoChoice,
    payer,
    recentBlockhash: blockhash,
    priorityMicroLamports: sponsored ? priority : 0
  })
  const messageSha256 = await sha256Hex(tx.serializeMessage())
  const fields = {
    wallet: member.wallet,
    choice: choice as DaoChoice,
    weight: choice === 'veto' || councilOnly ? 1 : member.minted_weight,
    message_sha256: messageSha256,
    built_at: new Date().toISOString(),
    status: 'built' as const
  }
  let voteId: string
  if (existing) {
    const { error: upErr } = await db.from('dao_votes').update({ ...fields, updated_at: new Date().toISOString() }).eq('id', existing.id)
    failOn(upErr, 'record vote build')
    voteId = existing.id
  } else {
    const { data: inserted, error: insErr } = await db.from('dao_votes')
      .insert({ ...fields, proposal_id: proposalId, voter_id: userId })
      .select('id')
      .single()
    if (insErr?.code === '23505') daoError(409, 'already_voted')
    failOn(insErr, 'record vote build')
    voteId = inserted!.id
  }

  return {
    voteId,
    sponsored,
    transactions: [tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64')]
  }
})
