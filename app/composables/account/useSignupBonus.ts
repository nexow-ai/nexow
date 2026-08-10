// Post-onboarding celebration for the one-time signup credit grant.
//
// The credits themselves are granted by the auth.users trigger (grant_signup_credits);
// this composable only owns the once-per-account modal that celebrates them after the
// tour ends. `seen` is persisted + replicated (SETTINGS_DOC_KEYS) so a second device
// never re-parties, and a Settings → replay of the tour never re-offers it either.

import { SIGNUP_BONUS_CREDITS } from '~/billing/plans'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

export const SIGNUP_BONUS_SEEN_KEY = 'nexow-signup-bonus-seen'

export function useSignupBonus() {
  const seen = usePersistedBooleanState(SIGNUP_BONUS_SEEN_KEY)
  const open = useState('nexow-signup-bonus-open', () => false)

  /** Credits the modal advertises — the same constant the SQL trigger grants. */
  const amount = SIGNUP_BONUS_CREDITS

  /**
   * Offer the celebration after onboarding closes for a genuinely new account.
   * No-ops when already seen (replay, second device, or a prior dismiss).
   */
  function offer() {
    if (seen.value || open.value) return
    open.value = true
  }

  /** Close and remember — never auto-show again for this account. */
  function acknowledge() {
    seen.value = true
    open.value = false
  }

  return { seen, open, amount, offer, acknowledge }
}
