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
  /** The latest few confirmed voters (newest first, up to 5) — the avatar stack on a
   *  card. Present on list and detail responses; [] when nobody has voted. */
  voters?: DaoFace[]
}

/** A Nexow member as a face: what avatars, stacks and leaderboards draw. */
export interface DaoFace {
  userId: string | null
  username: string | null
  avatarUrl: string | null
}

export interface DaoVoteView {
  id: string
  voterId: string | null
  username: string | null
  avatarUrl: string | null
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
  | 'insufficient_sol'
  | 'price_unavailable'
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
  /** The biggest holders (the chain's largest token accounts, by owner, up to 10),
   *  with the Nexow member behind each wallet when one is linked. */
  holders: (DaoFace & { wallet: string; amount: number })[]
  /** SOL per whole NXW right now (USD price ÷ SOL/USD), or null when SOL minting is
   *  unavailable (no price feed answer, or not offered on this deployment). */
  priceSol: number | null
}

/** Badges a DAO member earns (server-computed, GET /api/dao/people). */
export type DaoBadge = 'founder' | 'council' | 'streak3' | 'streak10' | 'voter10' | 'voter50' | 'proposer' | 'top3'

export interface DaoPerson extends DaoFace {
  displayName: string | null
  wallet: string
  level: string
  /** Voting power held now (minted NXREP). */
  weight: number
  isCouncil: boolean
  /** Confirmed votes cast, all time. */
  votes: number
  /** Ballots voted on in a row, newest first, counting only ballots that opened after
   *  they joined; a ballot still open that they haven't voted on yet doesn't break it. */
  streak: number
  lastVotedAt: string | null
  linkedAt: string
  badges: DaoBadge[]
}

/** GET /api/dao/people — the people behind the votes. Public, read-only. */
export interface DaoPeople {
  /** Active (linked) members by voting power, then votes cast — top 50. */
  leaderboard: DaoPerson[]
  /** Members who cast a confirmed vote in the last 24 h, most recent first (up to 12). */
  activeToday: DaoPerson[]
  activeTodayCount: number
  /** Active members in all. */
  members: number
}

/** GET /api/dao/treasury/history — the treasury's USDC over time, from the chain. */
export interface DaoTreasuryHistory {
  /** Balance after each movement, oldest first (ms, whole USDC), ending at now. */
  series: { t: number; usdc: number }[]
  /** The latest movements, newest first (up to 12). */
  flows: { t: number; signature: string; usdc: number; direction: 'in' | 'out' }[]
}
