// The persisted workspace blob: its shape, version + migration chain, invariant
// repair, and the READ side of its storage (localStorage tree, per-window view).
// The write side — debounced persist, cross-tab/remote adoption — is persist.ts.
import { WINDOW_VIEW_KEY } from '~/utils/persistence/windowScope'
import { createDashboard, createWorkspace, DEFAULT_SCREEN_COUNT, uid } from '~/utils/dashboard/tree'
import type { Dashboard, Workspace } from '~/widgets/dashboards/types'
import { sanitizeBoardElements } from '~/utils/dashboard/boardElement'

// v1 of the workspace-shaped payload. The previous flat-dashboards payload
// (LEGACY_DASHBOARDS_KEY) is migrated into a single workspace on first load.
export const STORAGE_KEY = 'nexow:workspaces:v1'
const LEGACY_DASHBOARDS_KEY = 'nexow:dashboards:v2'

// Device-durable "last used" pointers, mirrored from `view` (see loadWindowView below).
// WINDOW_VIEW_KEY (sessionStorage) only survives THIS tab's own reloads; these two live
// in localStorage so a brand-new tab/window, or a PWA relaunch (fresh sessionStorage
// either way), resumes on the same workspace/screen instead of always landing on the
// first one. Replicated as settings docs (SETTINGS_DOC_KEYS) so a signed-in device opens
// where another device left off — same "opens where you left off" contract as
// nexow-copilot-active, and likewise not live-applied to an already-open window.
export const LAST_ACTIVE_WORKSPACE_KEY = 'nexow-active-workspace'
export const LAST_ACTIVE_SCREEN_KEY = 'nexow-active-screen'

// Bump when the persisted shape changes structurally and add a migrate() step
// below. The version is embedded in the blob (not just the storage key) so the
// migration chain has a real input to branch on.
export const SCHEMA_VERSION = 1

export interface PersistedState {
  schemaVersion?: number
  workspaces: Workspace[]
  activeWorkspaceId: string
}

export function createDefaultState(): PersistedState {
  const workspaces = [
    createWorkspace('Workspace 1', DEFAULT_SCREEN_COUNT),
    createWorkspace('Workspace 2')
  ]
  return { schemaVersion: SCHEMA_VERSION, workspaces, activeWorkspaceId: workspaces[0]!.id }
}

/**
 * Per-WINDOW navigation: which workspace this window is on, and which screen within each
 * workspace. Lives in sessionStorage (WINDOW_VIEW_KEY) so three windows on one browser
 * profile — one per monitor — each keep their own active view while the workspace/screen
 * CONTENT below still syncs. `null` / a missing entry means "not chosen in this window
 * yet" → the getters fall back to the first workspace/screen.
 */
export interface WindowView {
  activeWorkspaceId: string | null
  /** workspaceId → active screen (dashboard) id, for this window. */
  activeScreen: Record<string, string>
}

export function loadWindowView(): WindowView {
  if (import.meta.client) {
    try {
      const raw = sessionStorage.getItem(WINDOW_VIEW_KEY)
      if (raw) {
        const p = JSON.parse(raw) as Partial<WindowView>
        return {
          activeWorkspaceId: typeof p.activeWorkspaceId === 'string' ? p.activeWorkspaceId : null,
          activeScreen: p.activeScreen && typeof p.activeScreen === 'object' ? p.activeScreen : {}
        }
      }
    } catch {
      /* fall through to the device-durable fallback below */
    }
    // No view for THIS window yet — a brand-new tab/window, or a PWA relaunch (fresh
    // sessionStorage either way). Fall back to wherever this device was last left
    // instead of always landing on the first workspace/screen.
    try {
      const workspaceId = localStorage.getItem(LAST_ACTIVE_WORKSPACE_KEY)
      const screenRaw = localStorage.getItem(LAST_ACTIVE_SCREEN_KEY)
      const activeScreen = screenRaw ? (JSON.parse(screenRaw) as unknown) : {}
      return {
        activeWorkspaceId: workspaceId || null,
        activeScreen: activeScreen && typeof activeScreen === 'object' ? activeScreen as Record<string, string> : {}
      }
    } catch {
      /* fall through to a fresh view */
    }
  }
  return { activeWorkspaceId: null, activeScreen: {} }
}

/**
 * Ordered, version-numbered migration chain. Each case upgrades vN -> vN+1; this
 * is where future structural changes (renamed/restructured Widget/Group fields)
 * live, instead of being smuggled into normalize() — which only repairs runtime
 * invariants, not schema shape. No structural migrations exist yet (v0 and v1 are
 * the same shape); the scaffold is here so the first one has a defined home
 * (SCALABILITY_FINDINGS #26, #61).
 */
export function migrate(state: PersistedState): PersistedState {
  const from = state.schemaVersion ?? 0
  // Apply structural steps in order as the schema grows, e.g.:
  //   if (from < 2) { /* transform v1 -> v2 */ }
  if (from < SCHEMA_VERSION) state.schemaVersion = SCHEMA_VERSION
  return state
}

/** Guarantee every workspace has ≥1 screen and a valid active screen/workspace. */
export function normalize(state: PersistedState): PersistedState {
  for (const ws of state.workspaces) {
    for (const d of ws.dashboards ?? []) {
      const board = sanitizeBoardElements(d.boardElements)
      if (board && board.length !== d.boardElements?.length) d.boardElements = board
    }
    if (!ws.dashboards?.length) {
      const d = createDashboard('Screen 1')
      ws.dashboards = [d]
      ws.activeDashboardId = d.id
    } else if (!ws.dashboards.some((d) => d.id === ws.activeDashboardId)) {
      ws.activeDashboardId = ws.dashboards[0]!.id
    }
  }
  if (!state.workspaces.some((w) => w.id === state.activeWorkspaceId)) {
    state.activeWorkspaceId = state.workspaces[0]!.id
  }
  return state
}

/** Read the workspace blob from localStorage (used after importBundle on account switch). */
export function readWorkspacesFromStorage(): PersistedState {
  return load()
}

export function load(): PersistedState {
  if (import.meta.client) {
    // Preferred: the workspace-shaped payload.
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as PersistedState
        if (parsed?.workspaces?.length) return normalize(migrate(parsed))
      }
    } catch (err) {
      // Keep the graceful fallback, but don't let corrupt layout vanish silently.
      console.warn('[nexow] saved workspace layout was unreadable; falling back to a fresh layout', err)
    }
    // Migration: wrap a legacy flat-dashboards payload into one workspace.
    try {
      const legacyRaw = localStorage.getItem(LEGACY_DASHBOARDS_KEY)
      if (legacyRaw) {
        const legacy = JSON.parse(legacyRaw) as { dashboards: Dashboard[]; activeId: string }
        if (legacy?.dashboards?.length) {
          const ws: Workspace = {
            id: uid(),
            name: 'Workspace 1',
            dashboards: legacy.dashboards,
            activeDashboardId: legacy.dashboards.some((d) => d.id === legacy.activeId)
              ? legacy.activeId
              : legacy.dashboards[0]!.id
          }
          return { schemaVersion: SCHEMA_VERSION, workspaces: [ws], activeWorkspaceId: ws.id }
        }
      }
    } catch (err) {
      console.warn('[nexow] legacy dashboard layout was unreadable; falling back to a fresh layout', err)
    }
  }
  return createDefaultState()
}
