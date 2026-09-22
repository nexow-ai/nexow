// The tour's stage hand: opens and closes the REAL side panels as the robot walks
// from stop to stop, and puts the chrome back exactly as it found it when the tour
// ends. The tour borrows the user's workspace — it must not redecorate it.
//
// Every panel is a plain boolean composable (see ui-chrome/*), so driving them is
// just flipping refs; the panel stack animates on its own.

import type { PanelKey } from '~/onboarding/script'

export function useOnboardingStage() {
  const { libraryOpen } = useWidgetLibrary()
  const { connectionsOpen } = useConnectionsPanel()
  const { copilotOpen } = useCopilotPanel()
  const { kwamiOpen } = useKwamiPanel()
  const { botsOpen } = useBotsPanel()
  const { agentsOpen } = useAgentsPanel()
  const { marketplaceOpen } = useMarketplacePanel()
  const { storeOpen } = useStorePanel()
  const { communityOpen } = useCommunity()
  const { themesOpen } = useThemesPanel()
  const { settingsOpen } = useSettings()
  const { accountOpen } = useAccount()
  const { reputationOpen } = useReputationPanel()
  const { monitorOpen } = useMonitorPanel()

  const panels: Record<PanelKey, Ref<boolean>> = {
    library: libraryOpen,
    connectors: connectionsOpen,
    copilot: copilotOpen,
    kwami: kwamiOpen,
    bots: botsOpen,
    agents: agentsOpen,
    marketplace: marketplaceOpen,
    store: storeOpen,
    community: communityOpen,
    themes: themesOpen,
    settings: settingsOpen,
    account: accountOpen,
    reputation: reputationOpen,
    monitor: monitorOpen
  }

  const keys = Object.keys(panels) as PanelKey[]

  // What was open before the tour took over. Module-free (per-call) is fine: the
  // host component owns one instance for the whole tour.
  let restorePoint: Partial<Record<PanelKey, boolean>> | null = null

  /** Remember the chrome as the user left it. Idempotent — a re-entered tour
   *  keeps the ORIGINAL snapshot rather than snapshotting its own mess. */
  function snapshot() {
    if (restorePoint) return
    restorePoint = Object.fromEntries(keys.map(k => [k, panels[k].value]))
  }

  /** Close everything the tour can drive, then open just this one. */
  function showOnly(panel: PanelKey | undefined) {
    for (const k of keys) {
      const want = k === panel
      if (panels[k].value !== want) panels[k].value = want
    }
  }

  function closeAll() {
    showOnly(undefined)
  }

  /** Put the chrome back the way it was, and forget the snapshot. */
  function restore() {
    if (!restorePoint) return
    for (const k of keys) {
      const was = restorePoint[k]
      if (was !== undefined && panels[k].value !== was) panels[k].value = was
    }
    restorePoint = null
  }

  return { snapshot, showOnly, closeAll, restore }
}
