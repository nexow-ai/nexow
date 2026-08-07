// Which plan unlocks which part of live screen collaboration.
//
// Hosting a live session costs us a Realtime connection per participant for as
// long as the session lasts, so the gate is graded on the axis that actually
// spends: SEATS. A twelve-way session is an order of magnitude more traffic than
// a three-way one, and no amount of feature-flag cleverness changes that. The
// capability rungs (several live screens at once, presenter mode) sit on top.
//
// JOINING IS NOT IN THIS TABLE, and that is the most important line here. An
// invited collaborator needs no plan, ever — not a trial, not a reduced mode, not
// a timer. "Absent from the table is the free tier" is the convention
// ~/themes/tiers.ts already states, and here it is also the growth loop: every
// free guest is inside the product having a good time on someone else's screen.
//
// Pure + DOM-free, exactly like ~/billing/webEmbedTiers, so server/utils can
// import it and the route can enforce the same rule the button promises.

import { meetsTier, type AppearanceTier } from './entitlements'

export const COLLAB_FEATURE_TIER = {
  /** Turn one of your screens into a live session at all. */
  host: 'supporter',
  /** More than one of your OWN screens live at the same time. */
  multiSession: 'sponsor',
  /** Presenter mode: pull every collaborator's viewport to what you're looking at. */
  presenter: 'sponsor'
} as const satisfies Record<string, AppearanceTier>

export type CollabFeature = keyof typeof COLLAB_FEATURE_TIER

/**
 * Collaborators BESIDES the owner who may be in one session at once.
 *
 * Free is 0 rather than absent: an account that lapses must resolve to a real
 * number the seat check can compare, not to `undefined` — which would read as
 * NaN and let everyone in.
 */
export const COLLAB_SEATS: Record<AppearanceTier, number> = {
  free: 0,
  supporter: 3,
  sponsor: 15
}

/** How many of your own screens may be live at once. The Sponsor rung above,
 *  expressed as the number the invite modal actually needs. */
export const COLLAB_CONCURRENT_SESSIONS: Record<AppearanceTier, number> = {
  free: 0,
  supporter: 1,
  sponsor: 5
}

export function collabTier(feature: CollabFeature): AppearanceTier {
  return COLLAB_FEATURE_TIER[feature]
}

/** True when an account on `tier` may use `feature`. Ordered, so a Sponsor clears
 *  a Supporter gate — never an equality check. */
export function collabEntitled(tier: AppearanceTier, feature: CollabFeature): boolean {
  return meetsTier(tier, COLLAB_FEATURE_TIER[feature])
}

/** Seats for a tier. Total roster size is this + 1 (the owner holds no seat). */
export function collabSeats(tier: AppearanceTier): number {
  return COLLAB_SEATS[tier] ?? 0
}

/** How many live sessions this tier may run at once. */
export function collabSessionLimit(tier: AppearanceTier): number {
  return COLLAB_CONCURRENT_SESSIONS[tier] ?? 0
}
