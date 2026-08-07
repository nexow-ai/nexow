// Address-bar preference (persisted to localStorage).
//   - urlSync: mirror the app's location into the query string
//              (`/?w=Forex&screen=Oanda`, `?marketplace`, …) so the address bar
//              is shareable at any moment. Off = the deep-link writer scrubs its
//              keys instead, keeping the URL a bare `/`. Incoming links still
//              open what they name either way — the setting only governs what
//              the address bar shows afterwards.
// Read by bindDeepLinks (and CommunityPanel's `view`/`post` writer) and toggled
// in Settings → General.
export function useUrlBehavior() {
  const urlSync = usePersistedBooleanState('nexow-url-sync', true)
  return { urlSync }
}
