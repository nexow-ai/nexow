// Who may create a Phone, and how many.
//
// A phone is the most expensive thing on the canvas: a real number that rents
// monthly and a cloud Android device that bills by the minute while it is on. The
// per-minute spend is metered in credits, but the free signup grant alone would
// fund a day of device time — so the gate is a PLAN, not a balance: Sponsor only.
// On top of the plan there are two caps, because the device provider also caps how
// many instances the whole platform may run at once: phones an account may keep,
// and phones it may have ON at the same time.
//
// This is the ONE table both sides read — the hero tile to decide what to offer,
// the routes to decide what gets served — exactly like ~/billing/webEmbedTiers.
// Pure + DOM-free so server/utils can import it.

import { meetsTier, type AppearanceTier } from './entitlements'

export const PHONE_FEATURE_TIER = {
  /** Create a phone at all — and power one on. */
  create: 'sponsor'
} as const satisfies Record<string, AppearanceTier>

export type PhoneFeature = keyof typeof PHONE_FEATURE_TIER

export interface PhoneCaps {
  /** Phones an account may keep (any status except deleting). Infinity = no cap —
   *  what is billed is time online (maxOnline) and number rent, not phones kept. */
  maxPhones: number
  /** Phones an account may have starting/online/stopping at once. */
  maxOnline: number
}

/** Real numbers for every tier, never absent: a lapsed account must resolve to
 *  something the count check can compare. */
export const PHONE_CAPS: Record<AppearanceTier, PhoneCaps> = {
  free: { maxPhones: 0, maxOnline: 0 },
  supporter: { maxPhones: 0, maxOnline: 0 },
  sponsor: { maxPhones: Infinity, maxOnline: 1 }
}

/** Bumping this invalidates every acceptance: a changed terms text means every
 *  new phone re-asks. Existing phones keep the version they accepted. */
export const PHONE_TERMS_VERSION = '2026-11'

export function phoneTier(feature: PhoneFeature): AppearanceTier {
  return PHONE_FEATURE_TIER[feature]
}

/** True when an account on `tier` may use `feature`. Ordered — never `===`. */
export function phoneEntitled(tier: AppearanceTier, feature: PhoneFeature): boolean {
  return meetsTier(tier, PHONE_FEATURE_TIER[feature])
}

export function phoneCaps(tier: AppearanceTier): PhoneCaps {
  return PHONE_CAPS[tier] ?? PHONE_CAPS.free
}

/** May an account on `tier` with `used` phones create one more? */
export function canCreatePhone(tier: AppearanceTier, used: number): boolean {
  return phoneEntitled(tier, 'create') && used < phoneCaps(tier).maxPhones
}
