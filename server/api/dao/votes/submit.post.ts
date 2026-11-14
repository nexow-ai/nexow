// POST /api/dao/votes/submit — co-sign and broadcast a SPONSORED vote.
//
// Body: { voteId, transaction } — the transaction from /votes/build, signed by the
// member's wallet. The fee payer signs only after server/utils/dao/cosign.ts proves
// the bytes are exactly what the server built and a simulation shows the fee payer
// spends no more than one vote costs.

import { PublicKey, Transaction } from '@solana/web3.js'
import { daoRoute } from '../../../utils/dao/route'
import { daoError, txBytes } from '../../../utils/dao/errors'
import { failOn } from '../../../utils/dao/db'
import { daoKeys } from '../../../utils/dao/build'
import { confirmSignature, getBalance, sendTransaction, simulateTransaction } from '../../../utils/dao/chain'
import { cosignCheck } from '../../../utils/dao/cosign'
import { feePayerKey } from '../../../utils/dao/keys'
import { fetchAndMirror, mirrorContext } from '../../../utils/dao/mirror'
import { MAX_SPONSORED_VOTE_LAMPORTS } from '../../../utils/dao/votes'
import { voteView, usernames } from '../../../utils/dao/views'
import type { DaoVoteView } from '../../../../app/dao/types'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default defineEventHandler(async (event): Promise<DaoVoteView> => {
  const { db, settings, userId } = await daoRoute(event)
  const body = (await readBody<{ voteId?: unknown; transaction?: unknown }>(event)) ?? {}
  const voteId = typeof body.voteId === 'string' && UUID_RE.test(body.voteId) ? body.voteId : ''
  if (!voteId) daoError(400, 'invalid')
  const bytes = txBytes(body.transaction)

  const { data: vote, error } = await db.from('dao_votes').select('*').eq('id', voteId).maybeSingle()
  failOn(error, 'read vote')
  if (!vote || vote.voter_id !== userId) daoError(404, 'proposal_not_found')
  if (vote.status !== 'built' || !vote.message_sha256 || vote.choice === 'veto') daoError(409, 'already_voted')
  const { data: proposal } = await db.from('dao_proposals').select('*').eq('id', vote.proposal_id).single()
  if (!proposal || proposal.state !== 'voting' || proposal.governance !== 'treasury') daoError(409, 'proposal_not_open')

  const tx = Transaction.from(bytes)
  const feePayer = feePayerKey(settings)
  const verdict = await cosignCheck(tx, {
    keys: daoKeys(settings),
    feePayer: feePayer.publicKey,
    voter: new PublicKey(vote.wallet),
    proposal: new PublicKey(proposal.onchain_pubkey),
    proposalOwnerRecord: new PublicKey(proposal.token_owner_record),
    messageSha256: vote.message_sha256,
    builtAt: Date.parse(vote.built_at)
  })
  if (!verdict.ok) {
    console.warn('[dao] refused to co-sign vote', voteId, verdict.reason)
    daoError(verdict.reason === 'stale_build' ? 410 : 400, verdict.reason === 'stale_build' ? 'build_expired' : 'cosign_refused', verdict.reason)
  }

  tx.partialSign(feePayer)
  const wire = tx.serialize()
  const before = await getBalance(settings.solana, feePayer.publicKey.toBase58())
  const sim = await simulateTransaction(settings.solana, wire.toString('base64'), [feePayer.publicKey.toBase58()])
  const after = sim.lamports[0]
  if (sim.err || after == null || before - after > MAX_SPONSORED_VOTE_LAMPORTS) {
    console.warn('[dao] vote simulation refused', voteId, sim.err, before, after, sim.logs.slice(-4))
    await db.from('dao_votes').update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', voteId)
    daoError(400, 'simulation_failed', JSON.stringify(sim.err ?? 'spend').slice(0, 200))
  }

  const signature = await sendTransaction(settings.solana, wire)
  await db.from('dao_votes').update({ status: 'sent', tx_signature: signature, updated_at: new Date().toISOString() }).eq('id', voteId)
  const outcome = await confirmSignature(settings.solana, signature)
  const status = outcome.ok ? 'confirmed' : outcome.reason === 'failed' ? 'failed' : 'sent'
  const { data: updated } = await db.from('dao_votes').update({ status, updated_at: new Date().toISOString() }).eq('id', voteId).select('*').single()
  if (outcome.ok) {
    try {
      await fetchAndMirror(db, await mirrorContext(settings), proposal)
    } catch (err) {
      console.warn('[dao] mirror after vote failed', err)
    }
  }
  return voteView(updated ?? vote, await usernames(db, [userId]))
})
