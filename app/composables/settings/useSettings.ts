// 'device' (this browser's native capabilities) is deliberately distinct from
// 'devices' (the account's session ledger). They answer different questions —
// "what can this thing do" vs "what is signed in to my account" — and the tab
// labels say so ("This device" / "Devices").
export type SettingsTab = 'general' | 'shortcuts' | 'security' | 'device' | 'devices'

export function isSettingsTab(s: string): s is SettingsTab {
  return s === 'general' || s === 'shortcuts' || s === 'security' || s === 'device' || s === 'devices'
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
