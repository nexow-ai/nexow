// Address-bar preference (localStorage, replicated as a settings doc — see
// SETTINGS_DOC_KEYS — so it follows the account across devices).
//   - urlSync: mirror the app's location into the query string
//              (`/?w=Forex&screen=Oanda`, `?marketplace`, …) so the address bar
//              is shareable at any moment. Off = the deep-link writer scrubs its
//              keys instead, keeping the URL a bare `/` (except `?collab=`,
//              whose session id a guest cannot re-derive). Incoming links still
//              open what they name either way — the setting only governs what
//              the address bar shows afterwards.
// Read by bindDeepLinks (and CommunityPanel's `view`/`post` writer) and toggled
// in Settings → General.
export function useUrlBehavior() {
  const urlSync = usePersistedBooleanState('nexow-url-sync', true)
  return { urlSync }
}
