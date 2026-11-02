// The Performance view — the app's own resource meter (main-thread load, memory,
// network, per-widget breakdown) and, for a signed-in account, the fleet view over
// its deployed widget backends (the Backends sub-tab, which took over from the Bots
// panel's Mission Control) — as it lives inside the Settings panel (Settings →
// Performance). It was the top-level Monitor panel until 2026-11-02; it folded into
// Settings to thin the header strip, and this composable kept its name (code says
// `monitor`, the UI says Performance) so callers — the `toggle-monitor` shortcut, the
// Backends tab's phone hand-off, the deep-link engine — don't have to know where it
// is hosted. Same facade shape as useThemesPanel.
//
// The sub-tab lives here rather than inside the tab body so `?settings=backends`
// (and the legacy `?monitor=backends` / `?bots=mission`) can drive it and read it
// back. Overview is `?settings=performance`; Backends is signed-in only, so the tab
// body and the URL writer both fold a signed-out viewer back onto Overview without
// forgetting the choice.

export const MONITOR_TABS = ['overview', 'backends'] as const

export type MonitorTab = (typeof MONITOR_TABS)[number]

export function isMonitorTab(value: string): value is MonitorTab {
  return (MONITOR_TABS as readonly string[]).includes(value)
}

export function useMonitorPanel() {
  const { settingsOpen, settingsTab, openSettings } = useSettings()
  const monitorTab = useState<MonitorTab>('nexow-monitor-tab', () => 'overview')

  const showing = () => settingsOpen.value && settingsTab.value === 'performance'

  /** True while Settings is open on its Performance tab. Writable so a toggle reads
   *  naturally: true opens it there; false closes Settings, but only when it is
   *  showing Performance — never someone's Shortcuts or Security tab. */
  const monitorOpen = computed<boolean>({
    get: showing,
    set: (open) => {
      if (open) openSettings('performance')
      else if (showing()) settingsOpen.value = false
    }
  })

  /** Open Settings → Performance, optionally on one of its sub-tabs. */
  function openMonitor(tab?: MonitorTab) {
    if (tab) monitorTab.value = tab
    openSettings('performance')
  }

  return { monitorOpen, monitorTab, openMonitor }
}
