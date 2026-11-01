// Row → API view mapping (with author/voter usernames resolved in one query).

import type { Db, DaoBountyRow, DaoProposalRow, DaoVoteRow } from './db'
import { asPayload } from '../../../app/dao/payload'
import type { DaoBountyView, DaoProposalView, DaoVoteView } from '../../../app/dao/types'

export async function usernames(db: Db, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))]
  const out = new Map<string, string>()
  if (!unique.length) return out
  const { data } = await db.from('profiles').select('id, username').in('id', unique)
  for (const p of data ?? []) if (p.username) out.set(p.id, p.username)
  return out
}

export function proposalView(row: DaoProposalRow, names: Map<string, string>): DaoProposalView {
  return {
    id: row.id,
    kind: row.kind,
    governance: row.governance,
    authorId: row.author_id,
    authorUsername: row.author_id ? names.get(row.author_id) ?? null : null,
    authorWallet: row.author_wallet,
    title: row.title,
    body: row.body,
    payload: asPayload(row.payload)!,
    payloadHash: row.payload_hash,
    descriptionLink: row.description_link,
    onchainPubkey: row.onchain_pubkey,
    state: row.state,
    tamperedReason: row.tampered_reason,
    yesWeight: Number(row.yes_weight),
    noWeight: Number(row.no_weight),
    vetoWeight: Number(row.veto_weight),
    voterCount: row.voter_count,
    votingAt: row.voting_at,
    votingEndsAt: row.voting_ends_at,
    cooloffEndsAt: row.cooloff_ends_at,
    txSignatures: (row.tx_signatures ?? {}) as Record<string, string>,
    postId: row.post_id,
    createdAt: row.created_at
  }
}

export function voteView(row: DaoVoteRow, names: Map<string, string>): DaoVoteView {
  return {
    id: row.id,
    voterId: row.voter_id,
    username: row.voter_id ? names.get(row.voter_id) ?? null : null,
    wallet: row.wallet,
    choice: row.choice,
    weight: Number(row.weight),
    txSignature: row.tx_signature,
    createdAt: row.created_at
  }
}

export function bountyView(row: DaoBountyRow, names: Map<string, string>): DaoBountyView {
  return {
    id: row.id,
    proposalId: row.proposal_id,
    status: row.status,
    usdcCents: Number(row.usdc_cents),
    credits: Number(row.credits),
    deadline: row.deadline,
    claimantId: row.claimant_id,
    claimantUsername: row.claimant_id ? names.get(row.claimant_id) ?? null : null,
    submissionUrl: row.submission_url,
    submissionAssetId: row.submission_asset_id,
    submissionNote: row.submission_note,
    payoutProposalId: row.payout_proposal_id,
    payoutTx: row.payout_tx
  }
}
