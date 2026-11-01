// Transaction builders for every DAO flow. Pure construction — no signing, no RPC —
// so each is unit-testable and the routes decide who signs what.
//
// Who pays and who signs (verified on devnet, spl-governance 3.1.2):
//   * weight sync — server mint authority signs, server fee payer pays. The member
//     never signs: the TokenOwnerRecord is created first (permissionless), and a
//     deposit straight from the mint into an EXISTING record needs no owner
//     signature. (A deposit that CREATES the record does — "Governing Token Owner
//     must sign" — which is why the record is always created separately.)
//   * create proposal — the AUTHOR pays everything (rent + the refundable deposit)
//     and signs as governance authority. The user decision: members pay for
//     proposals.
//   * vote — the member signs as governance authority; the SERVER fee payer pays
//     the fee and the VoteRecord rent. The user decision: Nexow sponsors votes.
//   * council veto / council payout votes — the council wallet pays its own way.
//   * finalize / execute / refund deposit — permissionless; the server fee payer.

import {
  ComputeBudgetProgram,
  PublicKey,
  Transaction,
  type TransactionInstruction
} from '@solana/web3.js'
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync
} from '@solana/spl-token'
import BN from 'bn.js'
import type { DaoSettings } from './settings'
import { GOVERNANCE_PROGRAM_VERSION } from './settings'
import {
  Vote,
  VoteKind,
  VoteType,
  YesNoVote,
  createInstructionData,
  getNativeTreasuryAddress,
  getProposalTransactionAddress,
  getTokenOwnerRecordAddress,
  withCastVote,
  withCreateProposal,
  withCreateTokenOwnerRecord,
  withDepositGoverningTokens,
  withExecuteTransaction,
  withFinalizeVote,
  withInsertTransaction,
  withRefundProposalDeposit,
  withRevokeGoverningTokens,
  withSignOffProposal
} from './sdk'
import type { DaoAnyPayload } from '../../../app/dao/payload'
import { usdcCentsToUnits } from '../../../app/dao/payload'

const V = GOVERNANCE_PROGRAM_VERSION
export const USDC_DECIMALS = 6

export interface DaoKeys {
  programId: PublicKey
  realm: PublicKey
  communityMint: PublicKey
  councilMint: PublicKey
  treasuryGovernance: PublicKey
  bountyGovernance: PublicKey
  usdcMint: PublicKey
}

export function daoKeys(settings: DaoSettings): DaoKeys {
  return {
    programId: new PublicKey(settings.programId),
    realm: new PublicKey(settings.realm),
    communityMint: new PublicKey(settings.communityMint),
    councilMint: new PublicKey(settings.councilMint),
    treasuryGovernance: new PublicKey(settings.treasuryGovernance),
    bountyGovernance: new PublicKey(settings.bountyGovernance),
    usdcMint: new PublicKey(settings.solana.usdcMint)
  }
}

export interface TreasuryAddresses {
  treasuryNative: PublicKey
  treasuryUsdc: PublicKey
  escrowNative: PublicKey
  escrowUsdc: PublicKey
}

export async function treasuryAddresses(keys: DaoKeys): Promise<TreasuryAddresses> {
  const treasuryNative = await getNativeTreasuryAddress(keys.programId, keys.treasuryGovernance)
  const escrowNative = await getNativeTreasuryAddress(keys.programId, keys.bountyGovernance)
  return {
    treasuryNative,
    treasuryUsdc: getAssociatedTokenAddressSync(keys.usdcMint, treasuryNative, true),
    escrowNative,
    escrowUsdc: getAssociatedTokenAddressSync(keys.usdcMint, escrowNative, true)
  }
}

export function memberTokenOwnerRecord(keys: DaoKeys, wallet: PublicKey, mint: PublicKey = keys.communityMint): Promise<PublicKey> {
  return getTokenOwnerRecordAddress(keys.programId, keys.realm, mint, wallet)
}

function priorityInstructions(microLamports: number, units: number): TransactionInstruction[] {
  if (!microLamports || microLamports <= 0) return []
  return [
    ComputeBudgetProgram.setComputeUnitLimit({ units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports })
  ]
}

// ---------------------------------------------------------------------------------
// Weight sync
// ---------------------------------------------------------------------------------

export interface WeightChange {
  wallet: string
  /** NXREP currently deposited on chain; null when the TokenOwnerRecord does not exist. */
  deposited: bigint | null
  target: number
}

/** Instructions that move one member's on-chain weight from `deposited` to `target`.
 *  Empty when there is nothing to do. */
export async function weightSyncInstructions(
  keys: DaoKeys,
  change: WeightChange,
  mintAuthority: PublicKey,
  payer: PublicKey
): Promise<TransactionInstruction[]> {
  const ixs: TransactionInstruction[] = []
  const owner = new PublicKey(change.wallet)
  const target = BigInt(Math.max(0, Math.floor(change.target)))
  const deposited = change.deposited ?? 0n
  if (target === deposited) return ixs
  if (target > deposited) {
    if (change.deposited === null) {
      await withCreateTokenOwnerRecord(ixs, keys.programId, V, keys.realm, owner, keys.communityMint, payer)
    }
    await withDepositGoverningTokens(
      ixs, keys.programId, V, keys.realm,
      keys.communityMint, keys.communityMint, owner, mintAuthority, payer,
      new BN((target - deposited).toString()),
      false
    )
  } else {
    await withRevokeGoverningTokens(
      ixs, keys.programId, V, keys.realm, owner, keys.communityMint, mintAuthority,
      new BN((deposited - target).toString())
    )
  }
  return ixs
}

// ---------------------------------------------------------------------------------
// Proposal payload → on-chain instructions
// ---------------------------------------------------------------------------------

export interface PayloadInstructionContext {
  keys: DaoKeys
  treasury: TreasuryAddresses
}

/**
 * The instructions a passed proposal executes ON CHAIN, derived from its payload.
 * This one function is used twice: to BUILD the proposal, and by the mirror to
 * re-derive what the proposal SHOULD contain and byte-compare it with what is on
 * chain. Keep it deterministic.
 *
 *   grant          — create the recipient's USDC account if needed (the treasury pays
 *                    the rent), then TransferChecked treasury → recipient.
 *   bounty         — TransferChecked treasury → bounty escrow (funding).
 *   bounty_payout  — TransferChecked escrow → claimant (council proposal on the
 *                    Bounty governance; the escrow pays the account rent).
 *   anything else  — none: signalling and parameter proposals carry no transactions.
 */
export function payloadInstructions(ctx: PayloadInstructionContext, payload: DaoAnyPayload): TransactionInstruction[] {
  const { keys, treasury } = ctx
  const transfer = (fromOwner: PublicKey, fromAta: PublicKey, to: PublicKey, cents: number) => {
    const toAta = getAssociatedTokenAddressSync(keys.usdcMint, to, true)
    return [
      createAssociatedTokenAccountIdempotentInstruction(fromOwner, toAta, to, keys.usdcMint),
      createTransferCheckedInstruction(fromAta, keys.usdcMint, toAta, fromOwner, usdcCentsToUnits(cents), USDC_DECIMALS)
    ]
  }
  if (payload.kind === 'grant' && payload.usdcCents > 0 && payload.recipientWallet) {
    return transfer(treasury.treasuryNative, treasury.treasuryUsdc, new PublicKey(payload.recipientWallet), payload.usdcCents)
  }
  if (payload.kind === 'bounty' && payload.usdcCents > 0) {
    return transfer(treasury.treasuryNative, treasury.treasuryUsdc, treasury.escrowNative, payload.usdcCents)
  }
  if (payload.kind === 'bounty_payout' && payload.usdcCents > 0) {
    return transfer(treasury.escrowNative, treasury.escrowUsdc, new PublicKey(payload.claimantWallet), payload.usdcCents)
  }
  return []
}

// ---------------------------------------------------------------------------------
// Create proposal
// ---------------------------------------------------------------------------------

export interface CreateProposalInput {
  governance: PublicKey
  /** community mint for the Treasury governance, council mint for the Bounty one. */
  governingMint: PublicKey
  author: PublicKey
  seed: PublicKey
  name: string
  descriptionLink: string
  instructions: TransactionInstruction[]
  recentBlockhash: string
}

export interface BuiltProposal {
  proposal: PublicKey
  tokenOwnerRecord: PublicKey
  /** One or two transactions, both paid and signed by the author. */
  transactions: Transaction[]
}

/**
 * tx1 creates the proposal (and signs it off when it carries no instructions); tx2
 * inserts the payload's instructions as ONE ProposalTransaction and signs off. A
 * grant's create + insert does not reliably fit one 1232-byte packet, so they are
 * always split. The proposal's address comes from the random seed, so it is known
 * before anything is sent — the database row is keyed on it at build time.
 */
export async function buildCreateProposal(keys: DaoKeys, input: CreateProposalInput): Promise<BuiltProposal> {
  const tor = await getTokenOwnerRecordAddress(keys.programId, keys.realm, input.governingMint, input.author)
  const create: TransactionInstruction[] = []
  const proposal = await withCreateProposal(
    create, keys.programId, V, keys.realm, input.governance, tor,
    input.name, input.descriptionLink, input.governingMint, input.author,
    undefined, VoteType.SINGLE_CHOICE, ['Approve'], true, input.author, undefined, input.seed
  )
  const transactions: Transaction[] = []
  if (input.instructions.length === 0) {
    withSignOffProposal(create, keys.programId, V, keys.realm, input.governance, proposal, input.author, undefined, tor)
    transactions.push(newTx(create, input.author, input.recentBlockhash))
  } else {
    transactions.push(newTx(create, input.author, input.recentBlockhash))
    const insert: TransactionInstruction[] = []
    await withInsertTransaction(
      insert, keys.programId, V, input.governance, proposal, tor, input.author,
      0, 0, 0, input.instructions.map(createInstructionData), input.author
    )
    withSignOffProposal(insert, keys.programId, V, keys.realm, input.governance, proposal, input.author, undefined, tor)
    transactions.push(newTx(insert, input.author, input.recentBlockhash))
  }
  return { proposal, tokenOwnerRecord: tor, transactions }
}

function newTx(ixs: TransactionInstruction[], feePayer: PublicKey, recentBlockhash: string): Transaction {
  const tx = new Transaction({ feePayer, recentBlockhash })
  tx.add(...ixs)
  return tx
}

// ---------------------------------------------------------------------------------
// Votes
// ---------------------------------------------------------------------------------

export type DaoChoice = 'approve' | 'deny' | 'veto'

export function voteFor(choice: DaoChoice): Vote {
  if (choice === 'veto') return new Vote({ voteType: VoteKind.Veto, approveChoices: undefined, deny: undefined, veto: true })
  return Vote.fromYesNoVote(choice === 'approve' ? YesNoVote.Yes : YesNoVote.No)
}

export interface VoteTxInput {
  governance: PublicKey
  proposal: PublicKey
  proposalOwnerRecord: PublicKey
  voter: PublicKey
  /** community mint for members, council mint for a council veto/approval. */
  mint: PublicKey
  choice: DaoChoice
  /** Who pays the fee and the VoteRecord rent. */
  payer: PublicKey
  recentBlockhash: string
  priorityMicroLamports?: number
}

export async function buildVoteTx(keys: DaoKeys, input: VoteTxInput): Promise<Transaction> {
  const tor = await getTokenOwnerRecordAddress(keys.programId, keys.realm, input.mint, input.voter)
  const ixs: TransactionInstruction[] = [...priorityInstructions(input.priorityMicroLamports ?? 0, 60_000)]
  await withCastVote(
    ixs, keys.programId, V, keys.realm, input.governance, input.proposal, input.proposalOwnerRecord,
    tor, input.voter, input.mint, voteFor(input.choice), input.payer
  )
  return newTx(ixs, input.payer, input.recentBlockhash)
}

// ---------------------------------------------------------------------------------
// Finalize / execute / refund
// ---------------------------------------------------------------------------------

export async function finalizeInstructions(keys: DaoKeys, input: {
  governance: PublicKey
  proposal: PublicKey
  proposalOwnerRecord: PublicKey
  mint: PublicKey
}): Promise<TransactionInstruction[]> {
  const ixs: TransactionInstruction[] = []
  await withFinalizeVote(ixs, keys.programId, V, keys.realm, input.governance, input.proposal, input.proposalOwnerRecord, input.mint)
  return ixs
}

export async function executeInstructions(keys: DaoKeys, input: {
  governance: PublicKey
  proposal: PublicKey
  transactionIndex: number
  instructions: TransactionInstruction[]
}): Promise<TransactionInstruction[]> {
  const ixs: TransactionInstruction[] = []
  const txAddress = await getProposalTransactionAddress(keys.programId, V, input.proposal, 0, input.transactionIndex)
  await withExecuteTransaction(ixs, keys.programId, V, input.governance, input.proposal, txAddress, input.instructions.map(createInstructionData))
  return ixs
}

export async function refundDepositInstructions(keys: DaoKeys, proposal: PublicKey, depositPayer: PublicKey): Promise<TransactionInstruction[]> {
  const ixs: TransactionInstruction[] = []
  await withRefundProposalDeposit(ixs, keys.programId, V, proposal, depositPayer)
  return ixs
}

export function serverTx(ixs: TransactionInstruction[], feePayer: PublicKey, recentBlockhash: string): Transaction {
  return newTx(ixs, feePayer, recentBlockhash)
}
