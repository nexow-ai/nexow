// Building and submitting proposals — shared by member proposals
// (/api/dao/proposals) and the council's bounty payouts (/api/dao/bounties/[id]/payout).

import { Keypair, PublicKey, Transaction } from '@solana/web3.js'
import type { DaoSettings } from './settings'
import { buildCreateProposal, daoKeys, payloadInstructions, treasuryAddresses } from './build'
import { confirmSignature, decodeGovernance, getAccount, latestBlockhash, sendTransaction } from './chain'
import { Governance } from './sdk'
import { failOn, type Db, type DaoProposalRow } from './db'
import { daoError } from './errors'
import { mirrorContext } from './mirror'
import { syncProposal } from './sync'
import {
  proposalDescriptionLink,
  proposalHash,
  type DaoAnyPayload,
  type DaoProposalContent
} from '../../../app/dao/payload'
import type { Json } from '~/types/database.types'

const LAMPORTS_PER_SOL = 1_000_000_000

export interface DraftInput {
  authorId: string
  authorWallet: string
  governance: 'treasury' | 'bounty'
  content: DaoProposalContent
}

export interface Draft {
  row: DaoProposalRow
  transactions: string[]
  estimatedCostLamports: number
}

function unsignedBase64(tx: Transaction): string {
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64')
}

/** Lamports the author will spend: refundable deposit (congestion-priced by the
 *  governance's active proposal count) + proposal and transaction rent + fees. */
async function estimateCost(settings: DaoSettings, governance: PublicKey, hasInstructions: boolean): Promise<number> {
  let deposit = 0
  try {
    const raw = await getAccount(settings.solana, governance.toBase58())
    if (raw) {
      const gov = decodeGovernance<{ activeProposalCount: { toString(): string }; config: { depositExemptProposalCount: number } }>(Governance, raw, settings.programId)
      const active = Number(gov.activeProposalCount.toString())
      const exempt = gov.config.depositExemptProposalCount
      deposit = Math.max(0, active + 1 - exempt) * 0.1 * LAMPORTS_PER_SOL
    }
  } catch {
    deposit = 0.1 * LAMPORTS_PER_SOL
  }
  const rent = 4_000_000 + (hasInstructions ? 3_000_000 : 0)
  return Math.round(deposit + rent + 20_000)
}

export async function buildProposalDraft(db: Db, settings: DaoSettings, input: DraftInput): Promise<Draft> {
  const keys = daoKeys(settings)
  const treasury = await treasuryAddresses(keys)
  const governance = input.governance === 'bounty' ? keys.bountyGovernance : keys.treasuryGovernance
  const mint = input.governance === 'bounty' ? keys.councilMint : keys.communityMint
  const author = new PublicKey(input.authorWallet)
  const id = crypto.randomUUID()
  const seed = Keypair.generate().publicKey
  const hash = await proposalHash(input.content)
  const descriptionLink = proposalDescriptionLink(settings.origin, id, hash)
  const instructions = payloadInstructions({ keys, treasury }, input.content.payload)
  const { blockhash } = await latestBlockhash(settings.solana)
  const built = await buildCreateProposal(keys, {
    governance,
    governingMint: mint,
    author,
    seed,
    name: input.content.title,
    descriptionLink,
    instructions,
    recentBlockhash: blockhash
  })

  const { data, error } = await db.from('dao_proposals').insert({
    id,
    kind: input.content.kind,
    governance: input.governance,
    author_id: input.authorId,
    author_wallet: input.authorWallet,
    title: input.content.title,
    body: input.content.body,
    payload: input.content.payload as unknown as Json,
    payload_hash: hash,
    description_link: descriptionLink,
    proposal_seed: seed.toBase58(),
    onchain_pubkey: built.proposal.toBase58(),
    token_owner_record: built.tokenOwnerRecord.toBase58(),
    state: 'draft'
  }).select('*').single()
  failOn(error, 'create proposal draft')

  return {
    row: data!,
    transactions: built.transactions.map(unsignedBase64),
    estimatedCostLamports: await estimateCost(settings, governance, instructions.length > 0)
  }
}

/** Rebuild the draft's transactions with a fresh blockhash (the first build's may
 *  have expired while the member read the wallet prompt). Same seed, same content,
 *  same bytes apart from the blockhash. */
export async function rebuildDraftTransactions(settings: DaoSettings, row: DaoProposalRow): Promise<string[]> {
  const keys = daoKeys(settings)
  const treasury = await treasuryAddresses(keys)
  const payload = row.payload as unknown as DaoAnyPayload
  const { blockhash } = await latestBlockhash(settings.solana)
  const built = await buildCreateProposal(keys, {
    governance: row.governance === 'bounty' ? keys.bountyGovernance : keys.treasuryGovernance,
    governingMint: row.governance === 'bounty' ? keys.councilMint : keys.communityMint,
    author: new PublicKey(row.author_wallet),
    seed: new PublicKey(row.proposal_seed),
    name: row.title,
    descriptionLink: row.description_link,
    instructions: payloadInstructions({ keys, treasury }, payload),
    recentBlockhash: blockhash
  })
  return built.transactions.map(unsignedBase64)
}

/**
 * Relay the author-signed transactions in order, then mirror. The server only
 * RELAYS here — the author paid and signed; nothing the server signs is involved —
 * so the checks are about not relaying garbage: right fee payer, signed, and every
 * governance instruction is about THIS proposal. Whether the result is exactly what
 * Nexow built is the mirror's tamper check, which gates every effect.
 */
export async function submitProposal(db: Db, settings: DaoSettings, row: DaoProposalRow, signed: Buffer[]): Promise<DaoProposalRow> {
  if (signed.length === 0 || signed.length > 2) daoError(400, 'invalid', 'one or two transactions')
  const author = new PublicKey(row.author_wallet)
  const proposalPk = new PublicKey(row.onchain_pubkey)
  const programId = new PublicKey(settings.programId)
  const txs = signed.map(bytes => Transaction.from(bytes))
  for (const tx of txs) {
    if (!tx.feePayer?.equals(author)) daoError(400, 'invalid', 'fee payer must be the author')
    if (!tx.verifySignatures(true)) daoError(400, 'signature_invalid')
    const governanceIxs = tx.instructions.filter(ix => ix.programId.equals(programId))
    if (governanceIxs.length === 0 || !governanceIxs.every(ix => ix.keys.some(k => k.pubkey.equals(proposalPk)))) {
      daoError(400, 'invalid', 'transaction is not for this proposal')
    }
  }

  // Leaving `draft` freezes the content (0179 trigger): from here the on-chain hash
  // and the row can never disagree because of a database edit.
  const { error: stateErr } = await db.from('dao_proposals').update({ state: 'submitting' }).eq('id', row.id).in('state', ['draft', 'failed'])
  failOn(stateErr, 'start proposal submit')

  const signatures: Record<string, string> = { ...((row.tx_signatures ?? {}) as Record<string, string>) }
  for (let i = 0; i < txs.length; i++) {
    let signature: string
    try {
      signature = await sendTransaction(settings.solana, txs[i]!)
    } catch (err) {
      const message = String((err as Error).message ?? err)
      // tx1 already landed on an earlier attempt: carry on with tx2.
      if (i === 0 && /already in use|already been processed/i.test(message)) continue
      await db.from('dao_proposals').update({ state: 'failed', tx_signatures: signatures }).eq('id', row.id)
      daoError(502, 'submit_failed', message.slice(0, 300))
    }
    signatures[`submit${i + 1}`] = signature
    const outcome = await confirmSignature(settings.solana, signature)
    if (!outcome.ok) {
      await db.from('dao_proposals').update({ state: 'failed', tx_signatures: signatures }).eq('id', row.id)
      daoError(502, 'submit_failed', `transaction ${i + 1} ${outcome.reason}`)
    }
  }
  await db.from('dao_proposals').update({ tx_signatures: signatures }).eq('id', row.id)

  const fresh = (await db.from('dao_proposals').select('*').eq('id', row.id).single()).data!
  await afterSubmit(db, settings, fresh)
  const ctx = await mirrorContext(settings)
  await syncProposal(db, ctx, fresh)
  return (await db.from('dao_proposals').select('*').eq('id', row.id).single()).data!
}

/** Side records a live proposal gets: its discussion post, its bounty row. */
async function afterSubmit(db: Db, settings: DaoSettings, row: DaoProposalRow): Promise<void> {
  const payload = row.payload as unknown as DaoAnyPayload
  if (!row.post_id && row.author_id && row.kind !== 'bounty_payout') {
    // A plain text post, never advertised in the feed: it only exists so the
    // proposal gets threads, likes, mentions and @nexow replies from the one
    // comments implementation the app already has.
    const link = `${settings.origin}/?community=dao&proposal=${row.id}`
    const { data: post, error } = await db
      .from('profile_posts')
      .insert({ profile_id: row.author_id, body: `DAO proposal: ${row.title}\n${link}`, kind: 'text', feed_listed: false } as never)
      .select('id')
      .single()
    if (error) console.warn('[dao] could not create the discussion post', row.id, error)
    else if (post) await db.from('dao_proposals').update({ post_id: (post as { id: string }).id }).eq('id', row.id)
  }
  if (payload.kind === 'bounty') {
    await db.from('dao_bounties').upsert(
      { proposal_id: row.id, usdc_cents: payload.usdcCents, credits: payload.credits, deadline: payload.deadline, status: 'funding' },
      { onConflict: 'proposal_id', ignoreDuplicates: true }
    )
  }
  if (payload.kind === 'bounty_payout') {
    await db.from('dao_bounties').update({ status: 'paying', payout_proposal_id: row.id }).eq('id', payload.bountyId).eq('status', 'submitted')
  }
}

// ---------------------------------------------------------------------------------
// Reward rounds
// ---------------------------------------------------------------------------------

export interface RewardRecipient { userId: string; username: string; credits: number; installs: number }

/** Top creators by installs of their marketplace work over the window (self-installs
 *  excluded), with `totalCredits` split proportionally — whole credits, remainder to
 *  the top creator so the split sums exactly. */
export async function rewardRecipients(db: Db, windowDays: number, totalCredits: number, topN: number): Promise<RewardRecipient[]> {
  const since = new Date(Date.now() - windowDays * 86_400_000).toISOString()
  const { data: events } = await db
    .from('marketplace_activity')
    .select('asset_id, actor_id')
    .eq('kind', 'installed')
    .gte('created_at', since)
    .limit(10_000)
  const assetIds = [...new Set((events ?? []).map(e => e.asset_id).filter((id): id is string => !!id))]
  if (!assetIds.length) return []
  const authors = new Map<string, string>()
  for (let i = 0; i < assetIds.length; i += 200) {
    const { data } = await db.from('marketplace_assets').select('id, author_id').in('id', assetIds.slice(i, i + 200))
    for (const a of data ?? []) if (a.author_id) authors.set(a.id, a.author_id)
  }
  const installs = new Map<string, number>()
  for (const e of events ?? []) {
    const author = e.asset_id ? authors.get(e.asset_id) : undefined
    if (!author || author === e.actor_id) continue
    installs.set(author, (installs.get(author) ?? 0) + 1)
  }
  const ranked = [...installs].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, topN)
  if (!ranked.length) return []
  const total = ranked.reduce((sum, [, n]) => sum + n, 0)
  const names = new Map<string, string>()
  const { data: profiles } = await db.from('profiles').select('id, username').in('id', ranked.map(([id]) => id))
  for (const p of profiles ?? []) names.set(p.id, p.username ?? '')
  const out: RewardRecipient[] = ranked.map(([userId, n]) => ({
    userId,
    username: names.get(userId) ?? '',
    installs: n,
    credits: Math.floor((totalCredits * n) / total)
  }))
  const assigned = out.reduce((sum, r) => sum + r.credits, 0)
  out[0]!.credits += totalCredits - assigned
  return out.filter(r => r.credits > 0)
}
