// Open/close flag for the top-level Bots side panel (graduated from an Account
// tab). Mirrors useAccount / useCommunity: the flag is shared state so the header
// strip button and the in-flow panel stay in sync. Signed-out users can open the
// panel (they see the sign-in pitch).
export function useBotsPanel() {
  const botsOpen = usePersistedBooleanState('nexow-bots-open')
  // Which bot the panel is showing, if any. Shared rather than local to BotsPanel
  // so `/?bots=<id>` can both drive it and read it back for the URL — the same
  // reason the account and library tabs live outside their components.
  const activeBotId = useState<string | null>('nexow-bots-active', () => null)

  function openBot(id: string) {
    activeBotId.value = id
    botsOpen.value = true
  }

  return { botsOpen, activeBotId, openBot }
}
