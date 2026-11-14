// Row → API view mapping (with author/voter profiles resolved in one query).

import type { Db, DaoBountyRow, DaoProposalRow, DaoVoteRow } from './db'
import { asPayload } from '../../../app/dao/payload'
import type { DaoBountyView, DaoFace, DaoProposalView, DaoVoteView } from '../../../app/dao/types'

/** What the DAO draws of a Nexow profile. */
export interface ProfileFace {
  username: string | null
  displayName: string | null
  avatarUrl: string | null
}

/** Every profile a response needs, in ONE query. Advisory: a failed read only costs
 *  the response its names and pictures (they come back null), never the response. */
export async function profiles(db: Db, ids: (string | null | undefined)[]): Promise<Map<string, ProfileFace>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))]
  const out = new Map<string, ProfileFace>()
  if (!unique.length) return out
  const { data } = await db.from('profiles').select('id, username, display_name, avatar_url').in('id', unique).limit(unique.length)
  for (const p of data ?? []) {
    out.set(p.id, { username: p.username ?? null, displayName: p.display_name ?? null, avatarUrl: p.avatar_url ?? null })
  }
  return out
}

/** id → username, for the views that only print a name. */
export function namesOf(people: Map<string, ProfileFace>): Map<string, string> {
  const out = new Map<string, string>()
  for (const [id, p] of people) if (p.username) out.set(id, p.username)
  return out
}

export async function usernames(db: Db, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  return namesOf(await profiles(db, ids))
}

export function faceOf(userId: string | null, people: Map<string, ProfileFace>): DaoFace {
  const p = userId ? people.get(userId) : undefined
  return { userId, username: p?.username ?? null, avatarUrl: p?.avatarUrl ?? null }
}

/** How many faces a proposal's voter stack shows. */
export const VOTERS_PER_PROPOSAL = 5
/** Upper bound on the confirmed votes one list page reads for its stacks. */
const RECENT_VOTE_ROWS = 5_000

export interface VoterRow {
  proposal_id: string
  voter_id: string | null
  created_at: string
}

/** The latest confirmed votes on each proposal, newest first, `cap` per proposal. */
export function latestVoters<T extends VoterRow>(rows: T[], cap = VOTERS_PER_PROPOSAL): Map<string, T[]> {
  const out = new Map<string, T[]>()
  const newestFirst = [...rows].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
  for (const v of newestFirst) {
    const list = out.get(v.proposal_id) ?? []
    if (list.length >= cap) continue
    list.push(v)
    out.set(v.proposal_id, list)
  }
  return out
}

/** The newest confirmed votes across a page of proposals: ONE query for the whole
 *  page (bounded, newest first, so a cap only ever drops the oldest). null when it
 *  can't be read: the stack is decoration, so the page still loads without it. */
export async function recentVotes(db: Db, proposalIds: string[]): Promise<VoterRow[] | null> {
  const ids = [...new Set(proposalIds)]
  if (!ids.length) return []
  const { data, error } = await db.from('dao_votes')
    .select('proposal_id, voter_id, created_at')
    .eq('status', 'confirmed')
    .in('proposal_id', ids)
    .order('created_at', { ascending: false })
    .limit(RECENT_VOTE_ROWS)
  if (error) return null
  return data ?? []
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

export function voteView(row: DaoVoteRow, people: Map<string, ProfileFace>): DaoVoteView {
  const face = faceOf(row.voter_id, people)
  return {
    id: row.id,
    voterId: row.voter_id,
    username: face.username,
    avatarUrl: face.avatarUrl,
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
