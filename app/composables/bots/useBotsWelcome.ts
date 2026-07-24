// First-run Bots welcome showcase: shown while the fleet is empty until the user
// dismisses it (or creates a bot — the panel hides it whenever bots.length > 0).
// Persisted so returning users aren't re-pitched every session.
const DISMISSED_KEY = 'nexow-bots-welcome-dismissed'

export function useBotsWelcome() {
  const dismissed = usePersistedBooleanState(DISMISSED_KEY, false)

  function dismiss() {
    dismissed.value = true
  }

  return { dismissed, dismiss }
}
