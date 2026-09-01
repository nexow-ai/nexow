// Open/close flag for the top-level Monitor side panel — the app's own resource
// meter (main-thread load, memory, network, per-widget breakdown). Follows the
// useReputationPanel/useStorePanel pattern: one shared persisted flag so the
// header button, the dock shortcut, the deep link and the panel itself read a
// single source of truth.
//
// The `-open` suffix is load-bearing: windowScope routes it to sessionStorage,
// which is what keeps open-panels per-window and out of the sync bundle.
//
// No sub-tab: the panel is one scroller of sections, so `?monitor` is the whole
// address (readSub returns '' in useDeepLinks).

export function useMonitorPanel() {
  const monitorOpen = usePersistedBooleanState('nexow-monitor-open')

  function openMonitor() {
    monitorOpen.value = true
  }

  return { monitorOpen, openMonitor }
}
