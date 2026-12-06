// Component-facing view of the premium-UI entitlement (Supporter / Sponsor).
//
// The entitlement itself is a module-level ref in ~/billing/entitlements, written
// by useCredits from the real billing row the Stripe webhook maintains. This wraps
// it with the three things a UI needs on top: the account's tier, whether that
// tier reaches a given control, and where a lock sends you.
//
// Deliberately NOT a security boundary — these are cosmetic features, so the gate
// lives client-side next to the pixels it controls. Anything that spends money
// stays metered server-side by the credit ledger.

import { meetsTier, PREMIUM_UI_PLANS, type AppearanceTier } from '~/billing/entitlements'
import { premiumTier, premiumUi } from '~/billing/premiumTier'

export function usePremiumUi() {
  const { openAccountTab } = useAccount()

  /** True when ANY premium appearance should render. */
  const entitled = premiumUi

  /** The account's appearance tier (Partner resolves to `sponsor`). */
  const tier = premiumTier

  /** Whether the account reaches `required`. Sponsor is a superset of Supporter,
   *  so this is an ordered comparison, never an equality check. */
  function has(required: AppearanceTier): boolean {
    return meetsTier(tier.value, required)
  }

  /** Send someone to the plans that unlock this. Used as the click handler on
   *  every locked control, so a lock is never a dead end. */
  function promptUpgrade(): void {
    openAccountTab('plans')
  }

  return { entitled, tier, has, promptUpgrade, plans: PREMIUM_UI_PLANS }
}
