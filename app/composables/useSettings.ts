export type SettingsTab = 'general' | 'appearance' | 'shortcuts'

export function useSettings() {
  const settingsOpen = useState('nexow-settings-open', () => false)
  // Which tab the panel shows. Shared (not local to SettingsPanel) so other
  // surfaces can deep-link — e.g. the keyless-codegen nudge opens straight to
  // General where the Anthropic key is entered.
  const settingsTab = useState<SettingsTab>('nexow-settings-tab', () => 'general')

  function openSettings(tab?: SettingsTab) {
    if (tab) settingsTab.value = tab
    settingsOpen.value = true
  }

  return { settingsOpen, settingsTab, openSettings }
}
