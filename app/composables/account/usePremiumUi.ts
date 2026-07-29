// Component-facing view of the premium-UI entitlement (Supporter / Sponsor).
//
// The entitlement itself is a module-level ref in ~/billing/entitlements, written
// by useCredits from the real billing row the Stripe webhook maintains. This wraps
// it with the two things a UI needs on top: whether to draw a lock, and where the
// lock sends you.
//
// Deliberately NOT a security boundary — these are cosmetic features, so the gate
// lives client-side next to the pixels it controls. Anything that spends money
// stays metered server-side by the credit ledger.

import { premiumUi, PREMIUM_UI_PLANS } from '~/billing/entitlements'

export function usePremiumUi() {
  const { openAccountTab } = useAccount()

  /** True when premium appearance should actually render. */
  const entitled = premiumUi

  /** Send someone to the plans that unlock this. Used as the click handler on
   *  every locked control, so a lock is never a dead end. */
  function promptUpgrade(): void {
    openAccountTab('plans')
  }

  return { entitled, promptUpgrade, plans: PREMIUM_UI_PLANS }
}
