// How much a Nexow member's vote weighs in the DAO — one pure function, shared by the
// server (which mints exactly this much NXREP into the member's on-chain record) and
// the client (which only DISPLAYS it).
//
// Voting power is reputation, not money. The reputation engine
// (app/utils/reputation.ts) produces a points total and a level; the DAO weighs the
// LEVEL, not the raw points, for three reasons:
//
//   * Whales are capped. Points grow without bound (a prolific author can pass 20k
//     while a regular member sits near 1k); stepping by level keeps the strongest
//     voter at a small multiple of a committed one instead of 100×.
//   * On-chain churn stays rare. Weight changes only when someone crosses a level
//     boundary, so the sync task mints/revokes a handful of times a week rather than
//     on every like.
//   * Bronze carries nothing. Every new account starts at bronze; weighing it at 0
//     means a fresh (or farmed) account costs Nexow no TokenOwnerRecord rent and adds
//     no voice until it has done something.
//
// The account-age floor is the other half of the sybil defence: reputation can be
// farmed, but not backdated.

import type { ReputationLevelDef } from '../utils/reputation'

type ReputationLevelId = ReputationLevelDef['id']

export const DAO_WEIGHT_BY_LEVEL: Readonly<Record<ReputationLevelId, number>> = {
  bronze: 0,
  silver: 1,
  gold: 3,
  platinum: 8,
  legend: 20
}

/** An account must be at least this old before its reputation counts as votes. */
export const DAO_MIN_ACCOUNT_AGE_DAYS = 14

/** Weight needed to put a proposal on the ballot (the on-chain
 *  `minCommunityTokensToCreateProposal` of the Treasury governance is set to this). */
export const DAO_PROPOSE_MIN_WEIGHT = DAO_WEIGHT_BY_LEVEL.gold

/** Upper bound of any single member's weight — the legend step. Used by the server as
 *  a sanity cap before it signs a mint (a bug that computed 10^9 must not reach chain). */
export const DAO_MAX_MEMBER_WEIGHT = DAO_WEIGHT_BY_LEVEL.legend

const DAY_MS = 86_400_000

export interface DaoWeightInput {
  level: ReputationLevelId | string | null | undefined
  /** ISO timestamp of the Nexow account's creation (GoTrue created_at). */
  accountCreatedAt: string | null | undefined
  now?: number
}

export interface DaoWeight {
  weight: number
  /** Why the weight is what it is — for the Join card's explanation. */
  reason: 'ok' | 'too_new' | 'bronze' | 'unknown'
  /** When an account that is only too young becomes eligible (ISO), else null. */
  eligibleAt: string | null
}

export function daoWeightFor(input: DaoWeightInput): DaoWeight {
  const level = typeof input.level === 'string' ? input.level : ''
  const base = (DAO_WEIGHT_BY_LEVEL as Record<string, number>)[level]
  if (base === undefined) return { weight: 0, reason: 'unknown', eligibleAt: null }

  const created = input.accountCreatedAt ? Date.parse(input.accountCreatedAt) : Number.NaN
  // An unreadable creation date is treated as "too new": the server could not verify
  // the age, and the failure mode must be no votes rather than full votes.
  if (!Number.isFinite(created)) return { weight: 0, reason: 'too_new', eligibleAt: null }
  const eligibleMs = created + DAO_MIN_ACCOUNT_AGE_DAYS * DAY_MS
  const now = input.now ?? Date.now()
  if (now < eligibleMs) {
    return { weight: 0, reason: 'too_new', eligibleAt: new Date(eligibleMs).toISOString() }
  }
  if (base <= 0) return { weight: 0, reason: 'bronze', eligibleAt: null }
  return { weight: Math.min(base, DAO_MAX_MEMBER_WEIGHT), reason: 'ok', eligibleAt: null }
}

/** Can a member with this weight author a proposal? */
export function canPropose(weight: number): boolean {
  return weight >= DAO_PROPOSE_MIN_WEIGHT
}
