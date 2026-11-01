// The mirror: read a proposal back from chain, check it is EXACTLY what Nexow
// committed to, and write its state and tallies into dao_proposals.
//
// THE TAMPER CHECK. A proposal's address comes from a random seed and does not
// depend on its name, link or transactions, so an author could sign a different
// transaction than the one Nexow built, or insert extra transactions through another
// Realms client while the proposal was still a Draft. Before Nexow mirrors a state
// that would trigger an effect, it byte-compares the on-chain proposal with what the
// database row says it should be:
//
//   * governance, governing mint, owner record, name, descriptionLink;
//   * the descriptionLink's #h= hash equals payload_hash AND equals a fresh hash of
//     the row's content (title, body, payload) — so neither side was edited;
//   * a single 'Approve' option with a deny option;
//   * the option's instruction count, and every instruction of every
//     ProposalTransaction (program, accounts, signer/writable flags, data bytes).
//
// Any mismatch marks the row `tampered` (final) and notifies the council (trigger in
// 0179) — the veto window is where that gets acted on. No effect is ever applied to
// a tampered proposal, and the server never executes its transactions.

import { PublicKey, type TransactionInstruction } from '@solana/web3.js'
import type { DaoSettings } from './settings'
import { GOVERNANCE_PROGRAM_VERSION } from './settings'
import { daoKeys, payloadInstructions, treasuryAddresses, type DaoKeys, type TreasuryAddresses } from './build'
import { decodeGovernance, getAccounts } from './chain'
import { Governance, Proposal, ProposalTransaction, createInstructionData, getProposalTransactionAddress } from './sdk'
import type { Db, DaoProposalRow } from './db'
import { asPayload, hashFromDescriptionLink, proposalHash, type DaoProposalContent } from '../../../app/dao/payload'
import { mapRealmsState, REALMS_STATE, votingWindows, type DaoProposalState } from '../../../app/dao/states'

interface BNLike { toString(): string; toNumber?(): number }

export interface DecodedProposal {
  governance: PublicKey
  governingTokenMint: PublicKey
  state: number
  tokenOwnerRecord: PublicKey
  name: string
  descriptionLink: string
  options: { label: string; voteWeight: BNLike; instructionsCount: number; instructionsExecutedCount: number }[]
  denyVoteWeight?: BNLike
  vetoVoteWeight: BNLike
  votingAt: BNLike | null
}

interface DecodedGovernance {
  config: { baseVotingTime: number; votingCoolOffTime: number }
}

interface DecodedProposalTx {
  executionStatus: number
  getAllInstructions(): { programId: PublicKey; accounts: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[]; data: Uint8Array }[]
}

export interface MirrorContext {
  settings: DaoSettings
  keys: DaoKeys
  treasury: TreasuryAddresses
  /** governance pubkey → timing, cached for one sync. */
  timings: Map<string, { baseVotingTime: number; votingCoolOffTime: number }>
}

export async function mirrorContext(settings: DaoSettings): Promise<MirrorContext> {
  const keys = daoKeys(settings)
  return { settings, keys, treasury: await treasuryAddresses(keys), timings: new Map() }
}

export function governanceFor(ctx: MirrorContext, row: Pick<DaoProposalRow, 'governance'>): { governance: PublicKey; mint: PublicKey } {
  return row.governance === 'bounty'
    ? { governance: ctx.keys.bountyGovernance, mint: ctx.keys.councilMint }
    : { governance: ctx.keys.treasuryGovernance, mint: ctx.keys.communityMint }
}

export function rowContent(row: Pick<DaoProposalRow, 'kind' | 'title' | 'body' | 'payload'>): DaoProposalContent | null {
  const payload = asPayload(row.payload)
  if (!payload) return null
  return { kind: row.kind, title: row.title, body: row.body, payload }
}

/** The instructions this row's proposal must carry on chain. */
export function expectedInstructions(ctx: MirrorContext, row: Pick<DaoProposalRow, 'payload'>): TransactionInstruction[] {
  const payload = asPayload(row.payload)
  return payload ? payloadInstructions({ keys: ctx.keys, treasury: ctx.treasury }, payload) : []
}

async function timingFor(ctx: MirrorContext, governance: PublicKey): Promise<{ baseVotingTime: number; votingCoolOffTime: number }> {
  const key = governance.toBase58()
  const cached = ctx.timings.get(key)
  if (cached) return cached
  const [raw] = await getAccounts(ctx.settings.solana, [key])
  if (!raw) throw new Error(`governance ${key} not found on chain`)
  const decoded = decodeGovernance<DecodedGovernance>(Governance, raw, ctx.settings.programId)
  const timing = { baseVotingTime: decoded.config.baseVotingTime, votingCoolOffTime: decoded.config.votingCoolOffTime }
  ctx.timings.set(key, timing)
  return timing
}

export type DecodedInstruction = ReturnType<DecodedProposalTx['getAllInstructions']>[number]

function sameInstruction(got: DecodedInstruction, want: TransactionInstruction): boolean {
  const w = createInstructionData(want)
  if (!got.programId.equals(w.programId)) return false
  if (got.accounts.length !== w.accounts.length) return false
  for (let i = 0; i < w.accounts.length; i++) {
    const a = got.accounts[i]!
    const b = w.accounts[i]!
    if (!a.pubkey.equals(b.pubkey) || a.isSigner !== b.isSigner || a.isWritable !== b.isWritable) return false
  }
  return Buffer.from(got.data).equals(Buffer.from(w.data))
}

export interface MirrorResult {
  state: DaoProposalState
  tamperedReason: string | null
  onChain: boolean
  /** Index 0 transaction still to execute (Succeeded/Executing with work left). */
  needsExecute: boolean
  executeInstructions: TransactionInstruction[]
  /** Unix seconds when the cool-off ends (finalize is allowed after it). */
  cooloffEndsAt: number | null
  realmsState: number | null
}

/**
 * Compare chain with the row and compute the mirrored state. Pure over the decoded
 * accounts — `fetchAndMirror` does the I/O.
 */
export async function checkProposal(
  ctx: MirrorContext,
  row: DaoProposalRow,
  proposal: DecodedProposal,
  /** Instructions of the proposal's transaction #0 as stored on chain (null when
   *  that account does not exist). */
  onChainInstructions: DecodedInstruction[] | null,
  timing: { baseVotingTime: number; votingCoolOffTime: number },
  nowSec = Math.floor(Date.now() / 1000)
): Promise<Omit<MirrorResult, 'onChain'> & { tallies: { yes: bigint; no: bigint; veto: bigint }; votingAt: number | null }> {
  const { governance, mint } = governanceFor(ctx, row)
  const expected = expectedInstructions(ctx, row)
  const votingAt = proposal.votingAt ? Number(proposal.votingAt.toString()) : null
  const windows = votingWindows({ votingAt, ...timing })
  const tallies = {
    yes: BigInt(proposal.options[0]?.voteWeight.toString() ?? '0'),
    no: BigInt(proposal.denyVoteWeight?.toString() ?? '0'),
    veto: BigInt(proposal.vetoVoteWeight?.toString() ?? '0')
  }

  let tampered: string | null = null
  const fail = (reason: string) => {
    if (!tampered) tampered = reason
  }
  if (!proposal.governance.equals(governance)) fail('governance')
  if (!proposal.governingTokenMint.equals(mint)) fail('mint')
  if (proposal.tokenOwnerRecord.toBase58() !== row.token_owner_record) fail('owner_record')
  if (proposal.name !== row.title) fail('name')
  if (proposal.descriptionLink !== row.description_link) fail('description_link')
  const linkHash = hashFromDescriptionLink(proposal.descriptionLink)
  if (linkHash !== row.payload_hash) fail('link_hash')
  const content = rowContent(row)
  if (!content || (await proposalHash(content)) !== row.payload_hash) fail('content_hash')
  if (proposal.options.length !== 1 || proposal.options[0]!.label !== 'Approve' || proposal.denyVoteWeight === undefined) fail('options')

  // Instructions can only be added while the proposal is a Draft; compare once it has
  // left Draft so a legitimate mid-submit read (tx1 landed, tx2 not yet) is not flagged.
  const pastDraft = proposal.state !== REALMS_STATE.Draft && proposal.state !== REALMS_STATE.SigningOff
  const option = proposal.options[0]
  if (pastDraft && option) {
    if (option.instructionsCount !== (expected.length ? 1 : 0)) fail('instruction_count')
    if (expected.length) {
      const got = onChainInstructions
      if (!got) fail('transaction_missing')
      else if (got.length !== expected.length || got.some((ix, i) => !sameInstruction(ix, expected[i]!))) fail('instructions')
    }
  }

  const state: DaoProposalState = tampered ? 'tampered' : mapRealmsState(proposal.state, { votingAt, ...timing }, nowSec)
  const executed = option ? option.instructionsExecutedCount : 0
  const needsExecute = !tampered
    && expected.length > 0
    && (proposal.state === REALMS_STATE.Succeeded || proposal.state === REALMS_STATE.Executing || proposal.state === REALMS_STATE.ExecutingWithErrors)
    && executed < 1
  return {
    state,
    tamperedReason: tampered,
    needsExecute,
    executeInstructions: needsExecute ? expected : [],
    cooloffEndsAt: windows.cooloffEndsAt,
    realmsState: proposal.state,
    tallies,
    votingAt
  }
}

/** Read the proposal (and its transaction) from chain and write the mirror row. */
export async function fetchAndMirror(db: Db, ctx: MirrorContext, row: DaoProposalRow, nowSec = Math.floor(Date.now() / 1000)): Promise<MirrorResult> {
  const { governance } = governanceFor(ctx, row)
  const proposalPk = new PublicKey(row.onchain_pubkey)
  const txPk = await getProposalTransactionAddress(ctx.keys.programId, GOVERNANCE_PROGRAM_VERSION, proposalPk, 0, 0)
  const [rawProposal, rawTx] = await getAccounts(ctx.settings.solana, [proposalPk.toBase58(), txPk.toBase58()])
  if (!rawProposal) {
    return { state: row.state, tamperedReason: null, onChain: false, needsExecute: false, executeInstructions: [], cooloffEndsAt: null, realmsState: null }
  }
  const proposal = decodeGovernance<DecodedProposal>(Proposal, rawProposal, ctx.settings.programId)
  const timing = await timingFor(ctx, governance)
  const instructions = rawTx
    ? decodeGovernance<DecodedProposalTx>(ProposalTransaction, rawTx, ctx.settings.programId).getAllInstructions()
    : null
  const result = await checkProposal(ctx, row, proposal, instructions, timing, nowSec)
  const windows = votingWindows({ votingAt: result.votingAt, ...timing })
  const toIso = (sec: number | null) => (sec == null ? null : new Date(sec * 1000).toISOString())

  const update: Record<string, unknown> = {
    yes_weight: Number(result.tallies.yes),
    no_weight: Number(result.tallies.no),
    veto_weight: Number(result.tallies.veto),
    voting_at: toIso(result.votingAt),
    voting_ends_at: toIso(windows.votingEndsAt),
    cooloff_ends_at: toIso(windows.cooloffEndsAt),
    last_synced_at: new Date().toISOString()
  }
  const finalStates: DaoProposalState[] = ['defeated', 'vetoed', 'completed', 'cancelled', 'tampered']
  if (!finalStates.includes(row.state) && result.state !== row.state) {
    update.state = result.state
    if (result.tamperedReason) update.tampered_reason = result.tamperedReason
  }
  const { count } = await db.from('dao_votes').select('id', { count: 'exact', head: true }).eq('proposal_id', row.id).eq('status', 'confirmed')
  update.voter_count = count ?? row.voter_count
  const { error } = await db.from('dao_proposals').update(update as never).eq('id', row.id)
  if (error) console.error('[dao] mirror write failed', row.id, error)
  return { ...result, onChain: true }
}
