// Open/close flag + sub-tab for the top-level Monitor side panel — the app's own
// resource meter (main-thread load, memory, network, per-widget breakdown) and, for a
// signed-in account, the fleet view over its deployed widget backends (the Backends
// tab, which took over from the Bots panel's Mission Control). Follows the
// useStorePanel pattern: one shared flag so the header button, the dock shortcut, the
// deep link and the panel itself read a single source of truth.
//
// The `-open` suffix is load-bearing: windowScope routes it to sessionStorage,
// which is what keeps open-panels per-window and out of the sync bundle.
//
// The tab lives here rather than inside MonitorPanel so `?monitor=backends` (and the
// legacy `?bots=mission`) can drive it and read it back. Overview is the bare
// `?monitor`; the Backends tab is signed-in only, so the panel and the URL writer both
// fold a signed-out viewer back onto Overview without forgetting the choice.

export const MONITOR_TABS = ['overview', 'backends'] as const

export type MonitorTab = (typeof MONITOR_TABS)[number]

export function isMonitorTab(value: string): value is MonitorTab {
  return (MONITOR_TABS as readonly string[]).includes(value)
}

export function useMonitorPanel() {
  const monitorOpen = usePersistedBooleanState('nexow-monitor-open')
  const monitorTab = useState<MonitorTab>('nexow-monitor-tab', () => 'overview')

  /** Open the monitor, optionally on one of its tabs. */
  function openMonitor(tab?: MonitorTab) {
    if (tab) monitorTab.value = tab
    monitorOpen.value = true
  }

  return { monitorOpen, monitorTab, openMonitor }
}
