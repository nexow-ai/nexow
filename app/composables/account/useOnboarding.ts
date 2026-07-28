// Post-signup onboarding tour state.
//
// `seen` is persisted (and replicates with the account settings — see
// SETTINGS_DOC_KEYS), so the tour fires once per account, not once per device.
// The tour only greets genuinely NEW accounts: the signup paths in AuthModal call
// markNewAccount(), and OnboardingTour.vue opens once the workspace is ready.
// Existing users are never interrupted.

import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

export function useOnboarding() {
  const seen = usePersistedBooleanState('nexow-onboarding-seen')
  const open = useState('nexow-onboarding-open', () => false)
  // Transient "this session just created an account" marker — survives the
  // wall → hydrating → ready swap, deliberately not persisted.
  const pendingNewAccount = useState('nexow-onboarding-pending', () => false)

  /** Called by the signup flows (email sign-up, OAuth claim-username) right after
   *  the account is created. */
  function markNewAccount() {
    if (!seen.value) pendingNewAccount.value = true
  }

  function show() {
    open.value = true
  }

  /** Close and remember — never auto-show again for this account. */
  function dismiss() {
    seen.value = true
    pendingNewAccount.value = false
    open.value = false
  }

  return { seen, open, pendingNewAccount, markNewAccount, show, dismiss }
}
