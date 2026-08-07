// Which paid features a signed-in account is entitled to, derived from the SAME
// billing state the Stripe webhook writes (`credit_accounts.plan_key` +
// `subscription_status`) — never from a client-set flag. Pure + DOM-free so the
// predicate can be unit-tested and reused server-side if a feature ever needs a
// hard gate.
//
// Scope today: the "premium UI" bundle (canvas patterns + aurora, animated boot
// loaders, widget surfaces, the account-avatar brand slot). These are COSMETIC —
// the gate is an honest product boundary, not a security control; anything that
// costs real money (AI generation) is metered server-side by the credit ledger.
//
// Appearance is graded rather than binary: a control is unlocked at Supporter OR
// at Sponsor, so the entitlement the UI reads is an ORDERED TIER, not a flag.
// `hasPremiumUi` stays as the "anything at all" predicate on top of it.

import { isPaidPlan, type PlanKey } from './plans'

/** Subscription states that still carry entitlement. `past_due` is deliberately
 *  included: Stripe retries a failed payment for days, and yanking someone's
 *  theme mid-dunning is a worse experience than a short grace period. Terminal
 *  states (`canceled`, `unpaid`, `incomplete*`) are not entitled — and the
 *  webhook already resets `plan_key` to 'free' on subscription.deleted, so this
 *  is the second of two independent checks. */
export const ENTITLED_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due'] as const

/** The plans that unlock premium UI, in display order (drives the upgrade nudge
 *  copy: "Supporter and Sponsor"). Partner is entitled too but is a contact-us
 *  tier, so it isn't advertised as the thing to buy. */
export const PREMIUM_UI_PLANS = ['supporter', 'sponsor'] as const satisfies readonly PlanKey[]

// ---- appearance tiers -------------------------------------------------------

/** The ordered appearance entitlement. Partner resolves to `sponsor` (it's a
 *  bespoke arrangement that carries everything), so the UI never has to special-
 *  case a fourth level — Partner is a *plan*, not an appearance tier. */
export type AppearanceTier = 'free' | 'supporter' | 'sponsor'

/** Ordered low → high; `meetsTier` is the only thing that should read the ranks. */
export const APPEARANCE_TIERS = ['free', 'supporter', 'sponsor'] as const

const TIER_RANK: Record<AppearanceTier, number> = { free: 0, supporter: 1, sponsor: 2 }

/** True when an account on `current` may use a control that requires `required`.
 *  Sponsor is a superset of Supporter — never an alternative to it. */
export function meetsTier(current: AppearanceTier, required: AppearanceTier): boolean {
  return TIER_RANK[current] >= TIER_RANK[required]
}

/** The appearance tier `planKey` + `status` (as returned by /api/billing/balance)
 *  resolve to. Partner is entitled unconditionally — it may carry no Stripe
 *  subscription row at all — and lands on the top tier. */
export function appearanceTier(
  planKey: string | null | undefined,
  status: string | null | undefined
): AppearanceTier {
  if (planKey === 'partner') return 'sponsor'
  const plan = String(planKey ?? 'free')
  if (!isPaidPlan(plan)) return 'free'
  if (!(ENTITLED_SUBSCRIPTION_STATUSES as readonly string[]).includes(String(status ?? ''))) return 'free'
  return plan === 'sponsor' ? 'sponsor' : 'supporter'
}

/** True when the account is entitled to ANY premium appearance — the coarse
 *  predicate kept for callers that only need "is this a paying look". */
export function hasPremiumUi(planKey: string | null | undefined, status: string | null | undefined): boolean {
  return appearanceTier(planKey, status) !== 'free'
}

// ---- live entitlement ref ---------------------------------------------------
// A module-level ref (the useCredits / useApiKey singleton idiom) so the appearance
// apply layer — which is a module singleton itself and runs outside any component —
// can read entitlement without reaching into a composable that needs Nuxt context.
// `useCredits()` owns the writes: it is the one place that talks to the balance API.

import { ref, readonly, computed } from 'vue'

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
