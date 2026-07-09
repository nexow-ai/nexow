// Shared, NON-reactive mirror of the "Realtime sync" preference (default ON), so
// plain modules and event handlers that run OUTSIDE a Nuxt setup context — the
// BroadcastChannel receivers (crossTab.ts), the workspaces storage listener
// (useDashboards) — can gate on it without calling useState()/usePersistedBooleanState
// (which need the Nuxt app instance and would throw in a message/storage handler).
//
// The reactive source of truth is usePersistedBooleanState(REALTIME_SYNC_KEY) in
// useSync; a watch there mirrors every change into setRealtimeSyncEnabled(). We also
// seed from localStorage at module load so early handlers read the persisted value
// before that watch first runs. Key is under `nexow-sync-*` → device-local, excluded
// from the sync bundle (like the auto-sync / secrets prefs).

export const REALTIME_SYNC_KEY = 'nexow-sync-realtime'

let _enabled = true

/** Whether live cross-tab + cross-device propagation is on (default true). */
export function realtimeSyncEnabled(): boolean {
  return _enabled
}

/** Mirror the reactive preference into this plain flag (called from useSync's watch). */
export function setRealtimeSyncEnabled(value: boolean): void {
  _enabled = value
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
