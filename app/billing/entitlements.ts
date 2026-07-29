// Which paid features a signed-in account is entitled to, derived from the SAME
// billing state the Stripe webhook writes (`credit_accounts.plan_key` +
// `subscription_status`) — never from a client-set flag. Pure + DOM-free so the
// predicate can be unit-tested and reused server-side if a feature ever needs a
// hard gate.
//
// Scope today: the "premium UI" bundle (canvas patterns + aurora, animated boot
// loaders, the account-avatar brand slot). These are COSMETIC — the gate is an
// honest product boundary, not a security control; anything that costs real money
// (AI generation) is metered server-side by the credit ledger instead.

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

/**
 * True when `planKey` + `status` (as returned by /api/billing/balance) entitle the
 * account to premium UI. Partner is entitled unconditionally — it's a bespoke
 * arrangement that may carry no Stripe subscription row at all.
 */
export function hasPremiumUi(planKey: string | null | undefined, status: string | null | undefined): boolean {
  if (planKey === 'partner') return true
  if (!isPaidPlan(String(planKey ?? 'free'))) return false
  return (ENTITLED_SUBSCRIPTION_STATUSES as readonly string[]).includes(String(status ?? ''))
}

// ---- live entitlement ref ---------------------------------------------------
// A module-level ref (the useCredits / useApiKey singleton idiom) so the appearance
// apply layer — which is a module singleton itself and runs outside any component —
// can read entitlement without reaching into a composable that needs Nuxt context.
// `useCredits()` owns the writes: it is the one place that talks to the balance API.

import { ref, readonly } from 'vue'

/** Advisory mirror of the entitlement for the pre-Vue boot splash, which paints
 *  before auth exists and can only read localStorage. Cosmetic only. */
export const PREMIUM_UI_CACHE_KEY = 'nexow-premium-ui'

const _premiumUi = ref(false)

/** Read-only handle on the live entitlement. */
export const premiumUi = readonly(_premiumUi)

/** Set by useCredits after every balance load / reset. Also mirrors to
 *  localStorage so the next boot's splash can pick the right loader immediately
 *  (it re-syncs to the truth as soon as the balance lands). */
export function setPremiumUi(entitled: boolean): void {
  _premiumUi.value = entitled
  if (!import.meta.client) return
  try { localStorage.setItem(PREMIUM_UI_CACHE_KEY, entitled ? '1' : '0') }
  catch { /* private mode / storage disabled — the flag is advisory */ }
}
