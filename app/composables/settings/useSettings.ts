// 'device' (this browser's native capabilities) is deliberately distinct from
// 'devices' (the account's session ledger). They answer different questions —
// "what can this thing do" vs "what is signed in to my account" — and the tab
// labels say so ("This device" / "Devices").
//
// 'themes' is the theme library + appearance editor (see useThemesPanel); it was a
// top-level panel of its own until 2026-11-01. 'performance' is the app's resource
// meter + the fleet view over deployed widget backends (see useMonitorPanel); it was
// the top-level Monitor panel until 2026-11-02.
export type SettingsTab = 'general' | 'themes' | 'shortcuts' | 'performance' | 'security' | 'device' | 'devices'

const SETTINGS_TABS: readonly SettingsTab[] = ['general', 'themes', 'shortcuts', 'performance', 'security', 'device', 'devices']

export function isSettingsTab(s: string): s is SettingsTab {
  return (SETTINGS_TABS as readonly string[]).includes(s)
}

export function useSettings() {
  const settingsOpen = usePersistedBooleanState('nexow-settings-open')
  // Which tab the panel shows. Shared (not local to SettingsPanel) so other
  // surfaces can deep-link — e.g. the keyless-codegen nudge opens straight to
  // General where the Anthropic key is entered.
  const settingsTab = usePersistedStringState<SettingsTab>('nexow-settings-tab', 'general', isSettingsTab)

  function openSettings(tab?: SettingsTab) {
    if (tab) settingsTab.value = tab
    settingsOpen.value = true
  }

  return { settingsOpen, settingsTab, openSettings }
}
