// The tour's stage hand: opens and closes the REAL side panels as the robot walks
// from stop to stop, and puts the chrome back exactly as it found it when the tour
// ends. The tour borrows the user's workspace — it must not redecorate it.
//
// Every panel is a plain boolean composable (see ui-chrome/*), so driving them is
// just flipping refs; the panel stack animates on its own. A stop may also name a
// Settings tab (Themes lives there) or a Widgets tab (Marketplace lives there), which
// is remembered and put back the same way.

import type { PanelKey } from '~/onboarding/script'
import type { SettingsTab } from '~/composables/settings/useSettings'
import type { LibraryPanelTab } from '~/composables/library/useWidgetLibrary'

export function useOnboardingStage() {
  const { libraryOpen, libraryTab } = useWidgetLibrary()
  const { connectionsOpen } = useConnectionsPanel()
  const { copilotOpen } = useCopilotPanel()
  const { communityOpen } = useCommunity()
  const { settingsOpen, settingsTab } = useSettings()
  const { accountOpen } = useAccount()

  const panels: Record<PanelKey, Ref<boolean>> = {
    library: libraryOpen,
    connectors: connectionsOpen,
    copilot: copilotOpen,
    community: communityOpen,
    settings: settingsOpen,
    account: accountOpen
  }

  const keys = Object.keys(panels) as PanelKey[]

  // What was open before the tour took over. Module-free (per-call) is fine: the
  // host component owns one instance for the whole tour.
  let restorePoint: Partial<Record<PanelKey, boolean>> | null = null
  let tabRestore: SettingsTab | null = null
  let libraryTabRestore: LibraryPanelTab | null = null

  /** Remember the chrome as the user left it. Idempotent — a re-entered tour
   *  keeps the ORIGINAL snapshot rather than snapshotting its own mess. */
  function snapshot() {
    if (restorePoint) return
    restorePoint = Object.fromEntries(keys.map(k => [k, panels[k].value]))
    tabRestore = settingsTab.value
    libraryTabRestore = libraryTab.value
  }

  /** Close everything the tour can drive, then open just this one — on `tab`,
   *  when the stop names one (Settings or Widgets). */
  function showOnly(panel: PanelKey | undefined, tab?: SettingsTab | LibraryPanelTab) {
    if (panel === 'settings' && tab && settingsTab.value !== tab) settingsTab.value = tab as SettingsTab
    if (panel === 'library' && tab && libraryTab.value !== tab) libraryTab.value = tab as LibraryPanelTab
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
    if (tabRestore && settingsTab.value !== tabRestore) settingsTab.value = tabRestore
    if (libraryTabRestore && libraryTab.value !== libraryTabRestore) libraryTab.value = libraryTabRestore
    restorePoint = null
    tabRestore = null
    libraryTabRestore = null
  }

  return { snapshot, showOnly, closeAll, restore }
}
