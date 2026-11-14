// POST /api/dao/proposals — draft a proposal and get the transactions to sign.
//
// The server validates the content (app/dao/payload.ts — never trusting the
// client), resolves anything that must come from the database rather than the
// request (a grant recipient's wallet, a reward round's recipients), hashes it, and
// builds the on-chain create (+ insert + sign-off) transactions for the AUTHOR to
// sign and pay. Nothing is on chain until /api/dao/proposals/[id]/submit.
//
// Gates: a linked member holding at least DAO_PROPOSE_MIN_WEIGHT on chain (the
// governance enforces the same minimum), and one live proposal per member.

import { daoRoute } from '../../../utils/dao/route'
import { daoError } from '../../../utils/dao/errors'
import { activeMember, failOn } from '../../../utils/dao/db'
import { buildProposalDraft, rewardRecipients } from '../../../utils/dao/proposals'
import { daoKeys, treasuryAddresses } from '../../../utils/dao/build'
import { getTokenBalance } from '../../../utils/dao/chain'
import {
  DAO_MAX_CREDITS,
  DAO_MAX_REWARD_RECIPIENTS,
  proposalCredits,
  proposalUsdcCents,
  usdcCentsToUnits,
  validateDaoProposal
} from '../../../../app/dao/payload'
import { canPropose } from '../../../../app/dao/weight'
import type { DaoBuiltProposal } from '../../../../app/dao/types'

export default defineEventHandler(async (event): Promise<DaoBuiltProposal> => {
  const { db, settings, userId } = await daoRoute(event)
  const member = await activeMember(db, userId)
  if (!member) daoError(403, 'not_member')
  if (!canPropose(member.minted_weight)) daoError(403, 'weight_too_low')

  const { data: live, error: liveErr } = await db
    .from('dao_proposals')
    .select('id')
    .eq('author_id', userId)
    .in('state', ['submitting', 'voting', 'cooloff'])
    .limit(1)
  failOn(liveErr, 'check live proposals')
  if (live?.length) daoError(409, 'active_proposal')

  const body = (await readBody<Record<string, unknown>>(event)) ?? {}
  const payloadIn = (body.payload && typeof body.payload === 'object' ? body.payload : {}) as Record<string, unknown>
  const payload: Record<string, unknown> = { ...payloadIn }

  if (body.kind === 'grant') {
    // The recipient is named by username; their wallet comes from THEIR OWN DAO
    // membership (they consented to an on-chain identity by joining), never from
    // the proposer's request and never from a private payout wallet.
    // Exact match: usernames are lowercase [a-z0-9_] (profiles_username_format), and
    // an ilike would read `_` as a wildcard — "jo_n" must never resolve to "john".
    const username = typeof payloadIn.recipientUsername === 'string' ? payloadIn.recipientUsername.trim().replace(/^@/, '').toLowerCase() : ''
    if (!/^[a-z0-9_]{3,24}$/.test(username)) daoError(400, 'recipient_not_member')
    const { data: profile } = await db.from('profiles').select('id').eq('username', username).maybeSingle()
    if (!profile) daoError(400, 'recipient_not_member')
    const recipient = await activeMember(db, profile.id)
    if (!recipient) daoError(400, 'recipient_not_member')
    payload.recipientUserId = profile.id
    payload.recipientWallet = recipient.wallet
  }

  if (body.kind === 'revenue_share' && payloadIn.mode === 'reward_round') {
    const totalCredits = Number(payloadIn.totalCredits)
    const topN = Math.min(DAO_MAX_REWARD_RECIPIENTS, Math.max(1, Math.floor(Number(payloadIn.topN) || 10)))
    if (!Number.isInteger(totalCredits) || totalCredits <= 0 || totalCredits > DAO_MAX_CREDITS) daoError(400, 'invalid', 'totalCredits')
    const windowDays = Number(payloadIn.windowDays)
    const recipients = await rewardRecipients(db, windowDays, totalCredits, topN)
    payload.recipients = recipients.map(r => ({ userId: r.userId, username: r.username, credits: r.credits }))
    delete payload.totalCredits
    delete payload.topN
  }

  const validation = validateDaoProposal({ kind: body.kind, title: body.title, body: body.body, payload })
  if (!validation.ok) daoError(400, 'invalid', validation.error)
  const content = validation.content

  // Soft funding checks: a proposal that could never be paid is noise on the ballot.
  // (The chain enforces the USDC side for real; the pool RPC the credits side.)
  const credits = proposalCredits(content.payload)
  if (credits > 0) {
    const { data: pool } = await db.from('dao_credit_pool').select('balance').eq('id', 1).maybeSingle()
    if (Number(pool?.balance ?? 0) < credits) daoError(409, 'pool_insufficient')
  }
  const cents = proposalUsdcCents(content.payload)
  if (cents > 0) {
    const t = await treasuryAddresses(daoKeys(settings))
    const balance = await getTokenBalance(settings.solana, t.treasuryUsdc.toBase58())
    if (balance < usdcCentsToUnits(cents)) daoError(409, 'treasury_insufficient')
  }

  const draft = await buildProposalDraft(db, settings, {
    authorId: userId,
    authorWallet: member.wallet,
    governance: 'treasury',
    content
  })
  return {
    proposalId: draft.row.id,
    onchainPubkey: draft.row.onchain_pubkey,
    transactions: draft.transactions,
    estimatedCostLamports: draft.estimatedCostLamports
  }
})
