// Open/close flag for the top-level Bots side panel (graduated from an Account
// tab). Mirrors useAccount / useCommunity: the flag is shared state so the header
// strip button and the in-flow panel stay in sync. The panel itself is gated to
// authenticated users (the strip button hides + the panel force-closes on logout);
// this composable owns only the persisted open flag.
export function useBotsPanel() {
  const botsOpen = usePersistedBooleanState('nexow-bots-open')
  return { botsOpen }
}
