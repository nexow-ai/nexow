// The client's live appearance tier (split from entitlements.ts, which stays pure so the
// server can import its predicates without pulling Vue).
//
// A module-level ref (the useCredits / useApiKey singleton idiom) so the appearance
// apply layer — which is a module singleton itself and runs outside any component —
// can read entitlement without reaching into a composable that needs Nuxt context.
// `useCredits()` owns the writes: it is the one place that talks to the balance API.

import { ref, readonly, computed } from 'vue'
import type { AppearanceTier } from './entitlements'

/** Advisory mirror of the entitlement for the pre-Vue boot splash, which paints
 *  before auth exists and can only read localStorage. Cosmetic only. */
export const PREMIUM_UI_CACHE_KEY = 'nexow-premium-ui'
/** Same idea, one step finer: which TIER the splash may render (it has to choose
 *  between a Supporter loader and a Sponsor one before any bundle parses). */
export const PREMIUM_TIER_CACHE_KEY = 'nexow-premium-tier'

const _premiumTier = ref<AppearanceTier>('free')

/** Read-only handle on the live appearance tier. */
export const premiumTier = readonly(_premiumTier)

/** Read-only "entitled to anything premium" view of the tier. */
export const premiumUi = computed(() => _premiumTier.value !== 'free')

/** Set by useCredits after every balance load / reset. Also mirrors to
 *  localStorage so the next boot's splash can pick the right loader immediately
 *  (it re-syncs to the truth as soon as the balance lands). */
export function setPremiumTier(tier: AppearanceTier): void {
  _premiumTier.value = tier
  if (!import.meta.client) return
  try {
    localStorage.setItem(PREMIUM_UI_CACHE_KEY, tier === 'free' ? '0' : '1')
    localStorage.setItem(PREMIUM_TIER_CACHE_KEY, tier)
  }
  catch { /* private mode / storage disabled — the flag is advisory */ }
}

/** Coarse setter kept for callers (and tests) that only speak in "entitled":
 *  entitled means the TOP tier, since there's no way to tell which one was meant. */
export function setPremiumUi(entitled: boolean): void {
  setPremiumTier(entitled ? 'sponsor' : 'free')
}
