// Per-WINDOW view state — the split that lets three Nexow windows (one per monitor)
// each sit on their own workspace/screen with their own panels open, while widget
// CONTENT still syncs live across all of them.
//
// The trick is the storage backend. Navigation + panel-view keys move from
// localStorage — which is SHARED across every tab/window of one browser profile AND
// travels in the cloud-sync bundle — to sessionStorage, which is scoped to a single
// window/tab, survives that window's reloads, and is cleared when it closes ("ephemeral
// per window"). Because sessionStorage isn't localStorage, these keys are automatically:
//   - excluded from the sync bundle (dumpLocal only reads localStorage), and
//   - never delivered by cross-tab `storage` events (fired for localStorage only).
// So one relocation makes them per-window AND device-local with no extra plumbing.
//
// The set is deliberately NARROW. Only genuine per-window VIEW state qualifies; per
// account PREFERENCES (panel button visibility, overlay/switcher/resizable/same-size behaviour,
// toolbar action visibility / header chrome, appearance, locale, AI model) stay in
// localStorage and keep syncing. The toolbar tray's EDGE POSITION is the exception
// among chrome geometry — device-local on purpose (see useToolbarPosition). The
// active workspace/screen pointers are handled separately in useDashboards (they
// were embedded in the content blob, not their own keys).

/**
 * Is this an owned key whose value is a per-WINDOW view concern (not synced content
 * nor a per-account preference)?
 *   - `<panel>-open`      — which panels are open (Library, Copilot, Bots, …, the
 *                           workspace rail). Every panel stores its open flag this way,
 *                           so the suffix rule stays correct as panels are added.
 *   - panel column widths — the per-window panel layout.
 *   - the maximized panel — a sheet over THIS window's canvas.
 */
export function isWindowScopedKey(key: string): boolean {
  if (!key.startsWith('nexow')) return false
  if (key.endsWith('-open')) return true
  if (key === 'nexow-panels-width' || key === 'nexow-panels-widths') return true
  // Which panel this window has maximized — as per-window as which ones it has open.
  if (key === 'nexow-panels-expanded') return true
  return false
}

/** The sessionStorage key holding this window's active workspace + per-workspace
 *  active screen (see useDashboards). Cleared alongside the other window-scoped keys. */
export const WINDOW_VIEW_KEY = 'nexow-window-view'

/**
 * The storage backend a key should read/write: sessionStorage for per-window view
 * state, localStorage for everything else. Returns undefined on the server (no DOM
 * storage). Callers keep their own try/catch — private-mode / disabled storage still
 * throws on access.
 */
export function backingStore(key: string): Storage | undefined {
  if (typeof window === 'undefined') return undefined
  return isWindowScopedKey(key) ? window.sessionStorage : window.localStorage
}

/**
 * One-time cleanup: window-scoped keys used to live in localStorage (shared + synced).
 * They now live in sessionStorage, so drop any stale localStorage copies left by an
 * older build — otherwise they'd keep leaking into the sync bundle. Idempotent; safe to
 * run on every client boot. Does NOT touch sessionStorage.
 */
export function migrateWindowScopedLocalStorage(): void {
  if (typeof localStorage === 'undefined') return
  try {
    const stale: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && isWindowScopedKey(k)) stale.push(k)
    }
    for (const k of stale) localStorage.removeItem(k)
  } catch {
    /* storage unavailable — nothing to clean */
  }
}

/**
 * Wipe THIS window's view state (open panels, panel widths, active workspace/screen).
 * Used on account switch so a freshly-adopted account starts with default panels and
 * the first workspace/screen instead of inheriting the previous account's view.
 */
export function clearWindowScopedSession(): void {
  if (typeof sessionStorage === 'undefined') return
  try {
    const keys: string[] = []
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i)
      if (k && (isWindowScopedKey(k) || k === WINDOW_VIEW_KEY)) keys.push(k)
    }
    for (const k of keys) sessionStorage.removeItem(k)
  } catch {
    /* storage unavailable — nothing to clear */
  }
}
