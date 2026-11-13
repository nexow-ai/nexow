// Shapes the DAO API returns (server/api/dao/*), shared with the composables.

import type { DaoAnyKind, DaoAnyPayload } from './payload'
import type { DaoProposalState } from './states'

export interface DaoConfig {
  enabled: boolean
  /** Why it is off: 'not_configured' (env), 'not_migrated' (tables missing). */
  /** rpc_blocked: on Cloudflare Workers with a public Solana RPC, which refuses Workers. */
  reason?: 'not_configured' | 'not_migrated' | 'rpc_blocked'
  cluster: 'mainnet-beta' | 'devnet'
  programId: string
  realm: string
  communityMint: string
  councilMint: string
  usdcMint: string
  treasuryGovernance: string
  bountyGovernance: string
  treasury: { native: string; usdc: string }
  escrow: { native: string; usdc: string }
  feePayer: string
  councilWallets: string[]
  proposeMinWeight: number
  /** Seconds, read from the Treasury governance on chain (null if unavailable). */
  votingTime: number | null
  cooloffTime: number | null
  /** Share (0–100) of ALL community votes a proposal needs as approvals to pass
   *  (the governance's YesVotePercentage threshold); null if unavailable. */
  approvePct?: number | null
}

export interface DaoOverview {
  /** null = the chain could not be read just now (never shown as 0). */
  treasury: { sol: number | null; usdcUnits: string | null }
  escrow: { sol: number | null; usdcUnits: string | null }
  pool: { balance: number; reserved: number }
  members: number
  totalWeight: number
  feeBps: number
  activeProposals: number
  activity: { signature: string; blockTime: number | null; ok: boolean }[]
}

export interface DaoMembership {
  linked: boolean
  wallet: string | null
  isCouncil: boolean
  mintedWeight: number
  targetWeight: number
  level: string
  points: number
  /** Why the target is what it is (app/dao/weight.ts). */
  reason: 'ok' | 'too_new' | 'bronze' | 'unknown'
  eligibleAt: string | null
  canPropose: boolean
  lastSyncedAt: string | null
  syncError: string | null
  /** Has a proposal in voting right now (one active proposal per member). */
  activeProposalId: string | null
}

export interface DaoProposalView {
  id: string
  kind: DaoAnyKind
  governance: 'treasury' | 'bounty'
  authorId: string | null
  authorUsername: string | null
  authorWallet: string
  title: string
  body: string
  payload: DaoAnyPayload
  payloadHash: string
  descriptionLink: string
  onchainPubkey: string
  state: DaoProposalState
  tamperedReason: string | null
  yesWeight: number
  noWeight: number
  vetoWeight: number
  voterCount: number
  votingAt: string | null
  votingEndsAt: string | null
  cooloffEndsAt: string | null
  txSignatures: Record<string, string>
  postId: string | null
  createdAt: string
  /** The CALLER's confirmed vote on it, on list responses (undefined when not asked,
   *  null when signed out or not voted) — what lets a card vote in one tap. */
  myChoice?: 'approve' | 'deny' | 'veto' | null
}

export interface DaoVoteView {
  id: string
  voterId: string | null
  username: string | null
  wallet: string
  choice: 'approve' | 'deny' | 'veto'
  weight: number
  txSignature: string | null
  createdAt: string
}

export interface DaoBountyView {
  id: string
  proposalId: string
  status: 'funding' | 'open' | 'claimed' | 'submitted' | 'paying' | 'paid' | 'cancelled'
  usdcCents: number
  credits: number
  deadline: string
  claimantId: string | null
  claimantUsername: string | null
  submissionUrl: string | null
  submissionAssetId: string | null
  submissionNote: string | null
  payoutProposalId: string | null
  payoutTx: string | null
}

/** Unsigned transactions handed to the wallet, base64 of the wire format. */
export interface DaoUnsignedTxs {
  transactions: string[]
}

export interface DaoBuiltProposal extends DaoUnsignedTxs {
  proposalId: string
  onchainPubkey: string
  /** Lamports the author needs (rent + refundable deposit + fees), estimated. */
  estimatedCostLamports: number
}

export interface DaoBuiltVote extends DaoUnsignedTxs {
  voteId: string
  /** true when Nexow pays (member votes); false for a council veto. */
  sponsored: boolean
}

export interface DaoRewardPreview {
  windowDays: number
  totalCredits: number
  recipients: { userId: string; username: string; credits: number; installs: number }[]
}

export type DaoErrorCode =
  | 'nxw_not_live'
  | 'nxw_cap_reached'
  | 'insufficient_usdc'
  | 'faucet_unavailable'
  | 'dao_not_configured'
  | 'dao_not_migrated'
  | 'not_member'
  | 'wallet_taken'
  | 'already_linked'
  | 'wallet_settling'
  | 'signature_invalid'
  | 'weight_too_low'
  | 'active_proposal'
  | 'proposal_not_found'
  | 'proposal_not_open'
  | 'already_voted'
  | 'no_weight'
  | 'build_expired'
  | 'cosign_refused'
  | 'simulation_failed'
  | 'sponsor_budget'
  | 'not_council'
  | 'insufficient_credits'
  | 'pool_insufficient'
  | 'bounty_not_open'
  | 'recipient_not_member'
  | 'treasury_insufficient'
  | 'submit_failed'
  | 'invalid'

/** GET /api/dao/stats — the numbers behind the DAO's charts. */
export interface DaoStats {
  /** The last 14 UTC days, oldest first (YYYY-MM-DD). */
  days: string[]
  membersByDay: { day: string; members: number }[]
  votesByDay: { day: string; votes: number; weight: number }[]
  powerByLevel: { level: string; members: number; weight: number }[]
  outcomes: { passed: number; defeated: number; vetoed: number; cancelled: number }
  byKind: Record<string, number>
  /** The credits pool's balance after each ledger entry, oldest first. */
  poolSeries: { at: string; balance: number }[]
}

/** GET /api/dao/nxw — the NXW minting panel. */
export interface DaoNxw {
  /** A mint is configured on this deployment. */
  live: boolean
  cluster: 'mainnet-beta' | 'devnet'
  mint: string | null
  priceUsdc: number
  /** Open-mint hard cap, whole NXW. */
  cap: number
  maxPerMint: number
  decimals: number
  /** Whole test USDC the devnet faucet hands out (0 = no faucet). */
  faucetUsdc: number
  /** Whole NXW minted so far. */
  supply: number
  /** Supply over time, oldest first (ms, whole NXW). */
  history: { t: number; value: number }[]
  /** The latest mints, newest first. */
  recent: { signature: string; t: number; amount: number; wallet: string | null }[]
  /** How many mints the history covers (the chain's latest, up to a cap). */
  mintCount: number
}
