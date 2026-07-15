export type SettingsTab = 'general' | 'shortcuts' | 'usage' | 'security'

function isSettingsTab(s: string): s is SettingsTab {
  return s === 'general' || s === 'shortcuts' || s === 'usage' || s === 'security'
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
