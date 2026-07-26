// Shared, NON-reactive mirror of the "Realtime sync" preference (default ON), so
// plain modules and event handlers that run OUTSIDE a Nuxt setup context — the
// BroadcastChannel receivers (crossTab.ts), the workspaces storage listener
// (useDashboards) — can gate on it without calling useState()/usePersistedBooleanState
// (which need the Nuxt app instance and would throw in a message/storage handler).
//
// STATE OF THIS PREFERENCE. It has no in-app UI. The docstring here used to say the reactive
// source of truth was usePersistedBooleanState(REALTIME_SYNC_KEY) inside useSync, with a watch
// mirroring changes in — but useSync was deleted in the cloud-default rewrite, so nothing in the
// app ever called the setter and the flag was frozen at whatever the module-load seed produced.
// The gates that read it (crossTab, useDashboards) were therefore unreachable-by-design
// branches, and a future settings toggle would have silently not worked.
//
// It is kept rather than deleted because the capability is real and tested (turning off live
// cross-tab propagation), and setRealtimeSyncEnabled now PERSISTS — so wiring a toggle to it is
// a UI change only. Key is under `nexow-sync-*` → device-local, excluded from the sync bundle
// (like the auto-sync / secrets prefs).

export const REALTIME_SYNC_KEY = 'nexow-sync-realtime'

let _enabled = true

/** Whether live cross-tab + cross-device propagation is on (default true). */
export function realtimeSyncEnabled(): boolean {
  return _enabled
}

/**
 * Set the preference, and persist it so the module-load seed agrees on the next boot.
 *
 * It previously only assigned the in-memory flag, on the assumption that a reactive owner was
 * writing localStorage separately. That owner no longer exists, so without persisting here a
 * change would silently revert on reload.
 */
export function setRealtimeSyncEnabled(value: boolean): void {
  _enabled = value
  if (!import.meta.client) return
  try {
    localStorage.setItem(REALTIME_SYNC_KEY, value ? 'true' : 'false')
  } catch {
    /* the in-memory flag still holds for this session */
  }
}

// Seed from localStorage on the client so handlers bound before useSync's watch runs
// still read the user's persisted choice. Boolean is stored as 'true' / 'false' by
// usePersistedBooleanState; anything else (incl. absent) defaults to ON.
if (import.meta.client) {
  try {
    _enabled = localStorage.getItem(REALTIME_SYNC_KEY) !== 'false'
  } catch {
    /* default ON */
  }
}
