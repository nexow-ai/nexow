// The DAO proposal payload: what each kind of proposal asks for, how it is
// validated, and the canonical bytes that get hashed into the on-chain proposal.
//
// THE COMMITMENT. A proposal's rich content (title, body, amounts, recipients) lives
// in Supabase, but the vote happens on chain. To make the database unable to change
// what people voted on, the on-chain proposal's `descriptionLink` carries
// `#h=<sha256(canonical content)>`. Before the server applies ANY effect that the
// chain itself cannot enforce (paying credits, setting a parameter) it recomputes the
// hash from the database row and compares it with the link it reads back from
// chain. A row edited after the vote no longer matches and the effect is refused.
//
// Pure and shared: the composer validates with it client-side, the server validates
// again (never trusting the client), and the mirror re-hashes with it.

import { isSolanaAddress } from '../marketplace/usdc'

export const DAO_PAYLOAD_VERSION = 1

export const DAO_PROPOSAL_KINDS = ['roadmap', 'bounty', 'grant', 'revenue_share'] as const
export type DaoProposalKind = (typeof DAO_PROPOSAL_KINDS)[number]

export const DAO_TITLE_MIN = 4
export const DAO_TITLE_MAX = 120
export const DAO_BODY_MAX = 8000
/** 10,000 USDC per grant/bounty — a governance spend bigger than this is a mistake
 *  or an attack, and either way should be split into deliberate pieces. */
export const DAO_MAX_USDC_CENTS = 1_000_000
export const DAO_MAX_CREDITS = 10_000_000
/** Hard cap on the marketplace DAO fee, in basis points. Mirrored by a SQL check. */
export const DAO_MAX_FEE_BPS = 500
export const DAO_MAX_REWARD_RECIPIENTS = 25
export const DAO_MAX_BOUNTY_DAYS = 180
export const DAO_REWARD_WINDOWS = [7, 30, 90] as const

export const DAO_ROADMAP_AREAS = ['product', 'widgets', 'connections', 'community', 'governance', 'other'] as const
export type DaoRoadmapArea = (typeof DAO_ROADMAP_AREAS)[number]

export interface DaoRoadmapPayload {
  kind: 'roadmap'
  area: DaoRoadmapArea
}

export interface DaoGrantPayload {
  kind: 'grant'
  /** Wallet that receives the USDC leg. Required when usdcCents > 0. */
  recipientWallet: string | null
  /** Nexow account that receives the credits leg. Required when credits > 0. */
  recipientUserId: string | null
  usdcCents: number
  credits: number
}

export interface DaoBountyPayload {
  kind: 'bounty'
  usdcCents: number
  credits: number
  /** ISO date (YYYY-MM-DD) after which unclaimed work is no longer accepted. */
  deadline: string
}

export interface DaoRewardRecipient {
  userId: string
  username: string
  credits: number
}

export type DaoRevenueSharePayload =
  | { kind: 'revenue_share'; mode: 'dao_fee'; feeBps: number }
  | {
    kind: 'revenue_share'
    mode: 'reward_round'
    metric: 'installs'
    windowDays: (typeof DAO_REWARD_WINDOWS)[number]
    /** Credits per recipient, computed by the SERVER when the proposal is created and
     *  frozen here, so voters see exactly who gets paid. */
    recipients: DaoRewardRecipient[]
  }

export type DaoPayload = DaoRoadmapPayload | DaoGrantPayload | DaoBountyPayload | DaoRevenueSharePayload

/** INTERNAL kind: built by the server when the council pays out a bounty, never
 *  composed by a member (validateDaoProposal rejects it). Voted on by the council
 *  alone, on the Bounty governance. */
export interface DaoBountyPayoutPayload {
  kind: 'bounty_payout'
  bountyId: string
  claimantUserId: string | null
  claimantWallet: string
  usdcCents: number
  credits: number
}

export type DaoAnyPayload = DaoPayload | DaoBountyPayoutPayload
export type DaoAnyKind = DaoProposalKind | 'bounty_payout'

export interface DaoProposalContent {
  kind: DaoAnyKind
  title: string
  body: string
  payload: DaoAnyPayload
}

export type DaoPayloadError =
  | 'title_short'
  | 'title_long'
  | 'body_long'
  | 'kind_invalid'
  | 'area_invalid'
  | 'amount_invalid'
  | 'amount_zero'
  | 'usdc_too_large'
  | 'credits_too_large'
  | 'recipient_wallet_invalid'
  | 'recipient_user_missing'
  | 'deadline_invalid'
  | 'fee_invalid'
  | 'window_invalid'
  | 'recipients_invalid'

export type DaoValidation =
  | { ok: true; content: DaoProposalContent }
  | { ok: false; error: DaoPayloadError }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function isWholeAmount(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : ''
}

/**
 * Validate and NORMALISE untrusted input into a proposal. The returned content is
 * the only shape that is ever hashed or stored — extra keys on the input are dropped,
 * so nothing unvalidated can ride along into the commitment.
 */
export function validateDaoProposal(input: unknown, now = Date.now()): DaoValidation {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const title = cleanText(raw.title).replace(/\s+/g, ' ')
  const body = cleanText(raw.body)
  if (title.length < DAO_TITLE_MIN) return { ok: false, error: 'title_short' }
  if (title.length > DAO_TITLE_MAX) return { ok: false, error: 'title_long' }
  if (body.length > DAO_BODY_MAX) return { ok: false, error: 'body_long' }

  const kind = raw.kind
  if (!(DAO_PROPOSAL_KINDS as readonly unknown[]).includes(kind)) return { ok: false, error: 'kind_invalid' }
  const p = (raw.payload && typeof raw.payload === 'object' ? raw.payload : {}) as Record<string, unknown>

  let payload: DaoPayload
  switch (kind as DaoProposalKind) {
    case 'roadmap': {
      if (!(DAO_ROADMAP_AREAS as readonly unknown[]).includes(p.area)) return { ok: false, error: 'area_invalid' }
      payload = { kind: 'roadmap', area: p.area as DaoRoadmapArea }
      break
    }
    case 'grant': {
      const usdcCents = p.usdcCents ?? 0
      const credits = p.credits ?? 0
      if (!isWholeAmount(usdcCents, Number.MAX_SAFE_INTEGER) || !isWholeAmount(credits, Number.MAX_SAFE_INTEGER)) {
        return { ok: false, error: 'amount_invalid' }
      }
      if (usdcCents > DAO_MAX_USDC_CENTS) return { ok: false, error: 'usdc_too_large' }
      if (credits > DAO_MAX_CREDITS) return { ok: false, error: 'credits_too_large' }
      if (usdcCents === 0 && credits === 0) return { ok: false, error: 'amount_zero' }
      const wallet = typeof p.recipientWallet === 'string' ? p.recipientWallet.trim() : ''
      const userId = typeof p.recipientUserId === 'string' ? p.recipientUserId.trim() : ''
      if (usdcCents > 0 && !isSolanaAddress(wallet)) return { ok: false, error: 'recipient_wallet_invalid' }
      if (credits > 0 && !UUID_RE.test(userId)) return { ok: false, error: 'recipient_user_missing' }
      payload = {
        kind: 'grant',
        recipientWallet: usdcCents > 0 ? wallet : null,
        recipientUserId: UUID_RE.test(userId) ? userId.toLowerCase() : null,
        usdcCents,
        credits
      }
      break
    }
    case 'bounty': {
      const usdcCents = p.usdcCents ?? 0
      const credits = p.credits ?? 0
      if (!isWholeAmount(usdcCents, Number.MAX_SAFE_INTEGER) || !isWholeAmount(credits, Number.MAX_SAFE_INTEGER)) {
        return { ok: false, error: 'amount_invalid' }
      }
      if (usdcCents > DAO_MAX_USDC_CENTS) return { ok: false, error: 'usdc_too_large' }
      if (credits > DAO_MAX_CREDITS) return { ok: false, error: 'credits_too_large' }
      if (usdcCents === 0 && credits === 0) return { ok: false, error: 'amount_zero' }
      const deadline = typeof p.deadline === 'string' ? p.deadline.trim() : ''
      const at = DATE_RE.test(deadline) ? Date.parse(`${deadline}T23:59:59Z`) : Number.NaN
      if (!Number.isFinite(at) || at <= now || at > now + DAO_MAX_BOUNTY_DAYS * 86_400_000) {
        return { ok: false, error: 'deadline_invalid' }
      }
      payload = { kind: 'bounty', usdcCents, credits, deadline }
      break
    }
    case 'revenue_share': {
      if (p.mode === 'dao_fee') {
        const feeBps = p.feeBps
        if (!isWholeAmount(feeBps, DAO_MAX_FEE_BPS)) return { ok: false, error: 'fee_invalid' }
        payload = { kind: 'revenue_share', mode: 'dao_fee', feeBps }
      } else if (p.mode === 'reward_round') {
        const windowDays = p.windowDays
        if (!(DAO_REWARD_WINDOWS as readonly unknown[]).includes(windowDays)) return { ok: false, error: 'window_invalid' }
        const list = Array.isArray(p.recipients) ? p.recipients : []
        if (list.length === 0 || list.length > DAO_MAX_REWARD_RECIPIENTS) return { ok: false, error: 'recipients_invalid' }
        const seen = new Set<string>()
        const recipients: DaoRewardRecipient[] = []
        let total = 0
        for (const item of list) {
          const r = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
          const userId = typeof r.userId === 'string' ? r.userId.trim().toLowerCase() : ''
          const credits = r.credits
          if (!UUID_RE.test(userId) || seen.has(userId)) return { ok: false, error: 'recipients_invalid' }
          if (!isWholeAmount(credits, DAO_MAX_CREDITS) || credits === 0) return { ok: false, error: 'recipients_invalid' }
          seen.add(userId)
          total += credits
          recipients.push({ userId, username: typeof r.username === 'string' ? r.username.slice(0, 40) : '', credits })
        }
        if (total > DAO_MAX_CREDITS) return { ok: false, error: 'credits_too_large' }
        payload = { kind: 'revenue_share', mode: 'reward_round', metric: 'installs', windowDays: windowDays as 7 | 30 | 90, recipients }
      } else {
        return { ok: false, error: 'kind_invalid' }
      }
      break
    }
  }

  return { ok: true, content: { kind: kind as DaoProposalKind, title, body, payload } }
}

/** Read a stored payload back (from the database's jsonb) — no validation beyond the
 *  shape; the hash comparison is what proves it is the committed one. */
export function asPayload(value: unknown): DaoAnyPayload | null {
  if (!value || typeof value !== 'object') return null
  const kind = (value as { kind?: unknown }).kind
  if (kind === 'roadmap' || kind === 'grant' || kind === 'bounty' || kind === 'revenue_share' || kind === 'bounty_payout') {
    return value as DaoAnyPayload
  }
  return null
}

/** USDC this proposal moves ON CHAIN (cents). */
export function proposalUsdcCents(payload: DaoAnyPayload): number {
  if (payload.kind === 'grant' || payload.kind === 'bounty' || payload.kind === 'bounty_payout') return payload.usdcCents
  return 0
}

/** Credits this proposal pays out of the DAO pool (off chain, as an effect). */
export function proposalCredits(payload: DaoAnyPayload): number {
  if (payload.kind === 'grant' || payload.kind === 'bounty' || payload.kind === 'bounty_payout') return payload.credits
  if (payload.kind === 'revenue_share' && payload.mode === 'reward_round') {
    return payload.recipients.reduce((sum, r) => sum + r.credits, 0)
  }
  return 0
}

/** Does this proposal carry on-chain instructions (and so end in Completed, not
 *  Succeeded)? */
export function hasOnChainTransactions(payload: DaoAnyPayload): boolean {
  return proposalUsdcCents(payload) > 0
}

// ---------------------------------------------------------------------------------
// Canonical bytes + hash
// ---------------------------------------------------------------------------------

/** Deterministic JSON: object keys sorted at every depth, no whitespace. Arrays keep
 *  their order (recipient order is part of what was voted on). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
}

export function canonicalProposal(content: DaoProposalContent): string {
  return canonicalJson({
    v: DAO_PAYLOAD_VERSION,
    kind: content.kind,
    title: content.title,
    body: content.body,
    payload: content.payload
  })
}

/** sha256 hex of the canonical proposal (WebCrypto — browser, Workers and Node 20). */
export async function proposalHash(content: DaoProposalContent): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalProposal(content))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** The on-chain `descriptionLink`: where to read the proposal, plus the commitment. */
export function proposalDescriptionLink(origin: string, proposalId: string, hash: string): string {
  const base = origin.replace(/\/+$/, '')
  return `${base}/?community=dao&proposal=${proposalId}#h=${hash}`
}

/** The hash committed in a descriptionLink, or null if it carries none. */
export function hashFromDescriptionLink(link: string | null | undefined): string | null {
  const match = /#h=([0-9a-f]{64})$/.exec(link ?? '')
  return match ? match[1]! : null
}

/** USDC cents → base units (6 decimals). */
export function usdcCentsToUnits(cents: number): bigint {
  return BigInt(cents) * 10_000n
}
