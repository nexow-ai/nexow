import {
  getWidgetRecord,
  createWidgetRecord,
  snapshotWidgetForRecycle,
  restoreWidgetFromRecycle,
  type LibraryEntry,
  type RecycledWidget,
  type WidgetVersion
} from '~/widgets/db'
import {
  cascadeResize,
  dropGeometry,
  fillGaps,
  nextSlotGeometry,
  tileMembers,
  type FracGeom,
  type PxRect
} from '~/utils/dashboard/layout'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'
import { useGroupLibrary } from '~/composables/library/useGroupLibrary'
import type { GroupLibraryEntry } from '~/widgets/db'
import { safeLocalSet } from '~/utils/persistence/safeStorage'

export interface Widget {
  id: string
  // Geometry stored as fractions of the canvas (0..1) so the layout scales
  // proportionally with the screen and never overflows.
  //
  // DUAL MEANING: when `groupId` is set, these fractions are relative to the
  // owning Group's CONTENT area (mosaic tiling), NOT the canvas. A free widget's
  // fractions are canvas-relative as usual. All canvas-level placement/collision
  // therefore operates on FREE widgets + groups only (members are excluded).
  fx: number
  fy: number
  fw: number
  fh: number
  title: string
  // Per-widget read-only lock (independent of the dashboard-wide lock): blocks
  // dragging and resizing of just this widget.
  locked?: boolean
  // Hide the title/drag header to reclaim the space for the widget content.
  headerHidden?: boolean
  // Interior zoom factor for the running widget (1 = 100%). Scales the sandbox
  // content up/down via the context-menu zoom controls; the geometry/box size is
  // unchanged. Stepped + clamped in WidgetBox, applied in WidgetRuntime.
  contentZoom?: number
  // When set, this widget is a member of the Group with this id; it renders
  // inside the group box (not free on the canvas). See the geometry note above.
  groupId?: string
}

/**
 * A Group bundles several independent widgets into one container box with a
 * single shared header. Members keep their own code/version-history/links/state;
 * the group only positions them and fans header actions out to all of them.
 */
export interface Group {
  id: string
  // Group box geometry, fractions of the canvas (like a free widget).
  fx: number
  fy: number
  fw: number
  fh: number
  title: string
  // Three flavours:
  //  - 'group'  = "Group with…": a frozen layout box — members keep their
  //               ORIGINAL relative sizes/positions (single named header).
  //  - 'tabs'   = "Join with…": one member shown at a time (editable tab header).
  //  - 'mosaic' = "Join with…" tiled: all members re-tiled in a grid.
  // 'tabs'/'mosaic' are the two switchable Join layouts; 'group' has no switcher.
  layout: 'tabs' | 'mosaic' | 'group'
  // Ordered member widget ids (tab order / mosaic order).
  memberIds: string[]
  // Which member is shown in 'tabs' layout.
  activeWidgetId?: string
  locked?: boolean
  headerHidden?: boolean
}

export interface Dashboard {
  id: string
  name: string
  widgets: Widget[]
  // Widget groups on this screen. Optional so older persisted payloads (which
  // predate groups) load unchanged.
  groups?: Group[]
  // When locked, the dashboard is read-only: no drag, resize, add or remove.
  locked?: boolean
}

/**
 * A Workspace is a named collection of screens (dashboards) with its own active
 * screen. Workspaces stack on the VERTICAL axis (switched from the left rail; the
 * canvas area slides vertically between them), while screens within a workspace
 * stay on the HORIZONTAL axis (the header tabs). Together they form a 2D grid.
 */
export interface Workspace {
  id: string
  name: string
  dashboards: Dashboard[]
  activeDashboardId: string
  // Optional 1–2 char label shown in the rail. When unset, the rail derives it
  // from the name's first letter; setting it lets the user override that.
  icon?: string
}

// v1 of the workspace-shaped payload. The previous flat-dashboards payload
// (LEGACY_DASHBOARDS_KEY) is migrated into a single workspace on first load.
const STORAGE_KEY = 'nexow:workspaces:v1'
const LEGACY_DASHBOARDS_KEY = 'nexow:dashboards:v2'

// Ensures the localStorage persistence watcher is registered only once,
// no matter how many components call useDashboards().
let persistenceBound = false
// Trailing-debounce timer for the persist write: a drag/resize mutates the whole
// workspace tree every frame, and re-serializing + writing localStorage on each
// one was the main source of drag jank. Collapse a burst into one write.
let _persistTimer: ReturnType<typeof setTimeout> | null = null

// Snapshot of the top-level layout (free widgets + groups) taken when a resize
// gesture starts, so every frame's cascade is computed against the gesture's
// origin (no drift). `itemId` is the widget OR group being resized.
let resizeSnapshot: { dashboardId: string; itemId: string; items: TopGeom[] } | null = null

/** Minimal id+geometry of a canvas-level item (free widget or group). */
interface TopGeom {
  id: string
  fx: number
  fy: number
  fw: number
  fh: number
}

// ---- Undo / redo (client-only, module-level) ----
const _undoStack: string[] = []
const _redoStack: string[] = []
let _inGesture = false
let _gestureSnap: string | null = null
const _MAX_UNDO = 50
// Recycle bin: a removed widget's full IDB state (code/versions + runtime state +
// links), captured before deletion so an undo can restore the data, not just the
// layout box (SCALABILITY_FINDINGS #39). Bounded; in-memory, session-scoped.
const _recycleBin = new Map<string, RecycledWidget>()
const _MAX_RECYCLE = 100
// In-flight recycle snapshots, keyed by widget id. A removal kicks off an async
// snapshot-then-hard-delete; an immediate undo must wait for these so the recycle
// bin is populated (and the delete has landed) before it tries to restore records.
const _inFlightRecycle = new Map<string, Promise<void>>()

function uid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return Math.random().toString(36).slice(2, 11)
}

/** The placeholder name a freshly-added widget gets (e.g. "Widget 3"). */
function defaultWidgetTitle(index: number): string {
  return `Widget ${index}`
}

/**
 * Next available "Group N" / "Join N" title. The two sequences are counted
 * independently (frozen Groups vs tab/mosaic Joins) and derived from the highest
 * existing number rather than the group count, so the numbering stays correct
 * even after groups are removed or the two kinds are mixed.
 */
function nextGroupTitle(d: Dashboard, kind: 'group' | 'join'): string {
  const prefix = kind === 'group' ? 'Group' : 'Join'
  const re = new RegExp(`^${prefix} (\\d+)$`)
  let max = 0
  for (const g of d.groups ?? []) {
    const m = re.exec(g.title)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `${prefix} ${max + 1}`
}

/** Project a member's content-relative geometry back onto the canvas using its
 *  group's box, so a released member appears where it sat in the mosaic. */
function projectMemberToCanvas(group: Group, member: Widget): FracGeom {
  return {
    fx: group.fx + member.fx * group.fw,
    fy: group.fy + member.fy * group.fh,
    fw: member.fw * group.fw,
    fh: member.fh * group.fh
  }
}

/** Canvas-level occupancy for placement: free widgets (real, so the "split the
 *  largest" fallback can shrink one) plus group boxes (copies, never mutated). */
function occupancy(d: Dashboard): FracGeom[] {
  return [
    ...d.widgets.filter((w) => !w.groupId),
    ...(d.groups ?? []).map((g) => ({ fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh }))
  ]
}

/** Id + geometry of every canvas-level item (free widgets + groups) for cascade. */
function topLevelGeom(d: Dashboard): TopGeom[] {
  const free = d.widgets.filter((w) => !w.groupId)
  return [...free, ...(d.groups ?? [])].map((it) => ({
    id: it.id,
    fx: it.fx,
    fy: it.fy,
    fw: it.fw,
    fh: it.fh
  }))
}

/** Re-tile a group's members into a proportional grid (content-relative). */
function retileGroup(d: Dashboard, group: Group) {
  const members = group.memberIds
    .map((id) => d.widgets.find((w) => w.id === id))
    .filter((w): w is Widget => !!w)
  const tiles = tileMembers(members.length)
  members.forEach((m, i) => {
    const t = tiles[i]
    if (t) Object.assign(m, t)
  })
}

/** Dissolve a group: project every member back onto the canvas (where it sat in
 *  the mosaic) and drop the group. Used by ungroup() and the auto-ungroup that
 *  fires when a group is left with a single member. */
function releaseGroup(d: Dashboard, group: Group) {
  for (const id of group.memberIds) {
    const m = d.widgets.find((w) => w.id === id)
    if (!m) continue
    Object.assign(m, projectMemberToCanvas(group, m))
    m.groupId = undefined
  }
  d.groups = (d.groups ?? []).filter((g) => g.id !== group.id)
}

/**
 * True when a title is still the auto-assigned "Widget N" placeholder — i.e. the
 * user hasn't named it. Used to decide whether to auto-name on the first prompt.
 */
export function isDefaultWidgetTitle(title: string): boolean {
  return /^Widget \d+$/.test(title.trim())
}

function createDashboard(name: string): Dashboard {
  return { id: uid(), name, widgets: [] }
}

function createWorkspace(name: string): Workspace {
  const first = createDashboard('Screen 1')
  return { id: uid(), name, dashboards: [first], activeDashboardId: first.id }
}

// Bump when the persisted shape changes structurally and add a migrate() step
// below. The version is embedded in the blob (not just the storage key) so the
// migration chain has a real input to branch on.
export const SCHEMA_VERSION = 1

export interface PersistedState {
  schemaVersion?: number
  workspaces: Workspace[]
  activeWorkspaceId: string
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

function load(): PersistedState {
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
  const ws = createWorkspace('Workspace 1')
  return { schemaVersion: SCHEMA_VERSION, workspaces: [ws], activeWorkspaceId: ws.id }
}

export function useDashboards() {
  // Top-level state is a list of WORKSPACES; each owns its own screens
  // (dashboards) and remembers which one is active. The rest of the app still
  // speaks "dashboards + activeId", so those are exposed below as writable
  // computeds proxied onto the active workspace — existing call sites unchanged.
  // One useState holds the whole persisted blob so `workspaces` and
  // `activeWorkspaceId` always come from the SAME load() snapshot — otherwise two
  // separate load() calls mint divergent default ids on a fresh install and
  // activeWorkspaceId points at a workspace that isn't in the list.
  const persisted = useState<PersistedState>('nexow-workspaces', () => load())
  const workspaces = computed<Workspace[]>({
    get: () => persisted.value.workspaces,
    set: (v) => {
      persisted.value.workspaces = v
    }
  })
  const activeWorkspaceId = computed<string>({
    get: () => persisted.value.activeWorkspaceId,
    set: (v) => {
      persisted.value.activeWorkspaceId = v
    }
  })

  const activeWorkspaceIndex = computed(() =>
    Math.max(0, workspaces.value.findIndex((w) => w.id === activeWorkspaceId.value))
  )
  const activeWorkspace = computed(() => workspaces.value[activeWorkspaceIndex.value]!)

  const dashboards = computed<Dashboard[]>({
    get: () => activeWorkspace.value.dashboards,
    set: (v) => {
      activeWorkspace.value.dashboards = v
    }
  })
  const activeId = computed<string>({
    get: () => activeWorkspace.value.activeDashboardId,
    set: (v) => {
      activeWorkspace.value.activeDashboardId = v
    }
  })

  // Live pixel size of the visible canvas, reported by DashboardCanvas.
  const canvasSize = useState('nexow-canvas-size', () => ({ w: 0, h: 0 }))

  // ---- Undo / redo ----
  const undoLen = useState('nexow-undo-len', () => 0)
  const redoLen = useState('nexow-redo-len', () => 0)
  const canUndo = computed(() => undoLen.value > 0)
  const canRedo = computed(() => redoLen.value > 0)

  function _snap(): string {
    return JSON.stringify({ workspaces: workspaces.value, activeWorkspaceId: activeWorkspaceId.value })
  }

  function _pushUndo(serialized: string) {
    _undoStack.push(serialized)
    if (_undoStack.length > _MAX_UNDO) _undoStack.shift()
    _redoStack.length = 0
    undoLen.value = _undoStack.length
    redoLen.value = 0
  }

  // Undo/redo history is scoped per workspace SESSION: an explicit workspace switch
  // (or adopting another tab's blob) starts fresh, so undo can never silently jump
  // the user back into a different workspace. Add/remove-workspace and undo/redo set
  // activeWorkspaceId directly (not via setActiveWorkspace), so their own history
  // entries survive — only an explicit navigation resets.
  function _resetUndo() {
    _undoStack.length = 0
    _redoStack.length = 0
    _inGesture = false
    _gestureSnap = null
    undoLen.value = 0
    redoLen.value = 0
  }

  function snapshot() {
    if (_inGesture) return
    _pushUndo(_snap())
  }

  function beginGesture() {
    if (!_inGesture) {
      _gestureSnap = _snap()
      _inGesture = true
    }
  }

  function endGesture() {
    if (_inGesture && _gestureSnap) {
      _pushUndo(_gestureSnap)
      _gestureSnap = null
    }
    _inGesture = false
  }

  async function undo(): Promise<boolean> {
    if (!_undoStack.length) return false
    _redoStack.push(_snap())
    const prev = JSON.parse(_undoStack.pop()!) as PersistedState
    await restoreMissingRecords(prev)
    workspaces.value = prev.workspaces
    activeWorkspaceId.value = prev.activeWorkspaceId
    undoLen.value = _undoStack.length
    redoLen.value = _redoStack.length
    return true
  }

  async function redo(): Promise<boolean> {
    if (!_redoStack.length) return false
    _undoStack.push(_snap())
    const next = JSON.parse(_redoStack.pop()!) as PersistedState
    await restoreMissingRecords(next)
    workspaces.value = next.workspaces
    activeWorkspaceId.value = next.activeWorkspaceId
    undoLen.value = _undoStack.length
    redoLen.value = _redoStack.length
    return true
  }

  // Persist on any change (client only), registered a single time. Debounced
  // (200ms trailing) so a drag/resize burst collapses into one write instead of
  // re-serializing the whole workspace tree every frame. A pending write is
  // flushed on tab hide/close so nothing in the debounce window is lost.
  if (import.meta.client && !persistenceBound) {
    persistenceBound = true
    const flushPersist = () => {
      if (_persistTimer) {
        clearTimeout(_persistTimer)
        _persistTimer = null
      }
      safeLocalSet(STORAGE_KEY, JSON.stringify(persisted.value))
    }
    watch(
      persisted,
      () => {
        if (_persistTimer) clearTimeout(_persistTimer)
        _persistTimer = setTimeout(flushPersist, 200)
      },
      { deep: true }
    )
    window.addEventListener('beforeunload', flushPersist)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushPersist()
    })

    // Cross-tab: another tab wrote the workspaces blob. Without this, two tabs hold
    // divergent in-memory copies and the last one to persist silently discards the
    // other's screens/widgets. We adopt the incoming blob (last-writer-wins, the
    // same model the localStorage persistence already uses) so this tab converges
    // instead of diverging. Skipped mid-gesture so an in-progress drag/resize isn't
    // clobbered; the adopted state invalidates the local undo history.
    window.addEventListener('storage', (e) => {
      if (e.key !== STORAGE_KEY || e.newValue == null || _inGesture) return
      try {
        const incoming = normalize(JSON.parse(e.newValue))
        if (JSON.stringify(incoming) === JSON.stringify(persisted.value)) return
        persisted.value = incoming
        _resetUndo()
      } catch {
        /* ignore an unreadable cross-tab payload */
      }
    })
  }

  const activeIndex = computed(() =>
    Math.max(0, dashboards.value.findIndex((d) => d.id === activeId.value))
  )

  const activeDashboard = computed(() => dashboards.value[activeIndex.value])

  function setCanvasSize(w: number, h: number) {
    if (w > 0 && h > 0 && (w !== canvasSize.value.w || h !== canvasSize.value.h)) {
      canvasSize.value = { w, h }
    }
  }

  function bounds() {
    if (canvasSize.value.w && canvasSize.value.h) return canvasSize.value
    if (import.meta.client) return { w: window.innerWidth, h: window.innerHeight - 40 }
    return { w: 1280, h: 720 }
  }

  function getDashboard(id?: string) {
    return id ? dashboards.value.find((d) => d.id === id) : activeDashboard.value
  }

  function setActive(id: string) {
    activeId.value = id
  }

  function goTo(index: number) {
    const d = dashboards.value[index]
    if (d) activeId.value = d.id
  }

  // ---- Workspaces -----------------------------------------------------------
  function setActiveWorkspace(id: string) {
    if (id === activeWorkspaceId.value) return
    if (workspaces.value.some((w) => w.id === id)) {
      activeWorkspaceId.value = id
      _resetUndo()
    }
  }

  function addWorkspace() {
    snapshot()
    const ws = createWorkspace(`Workspace ${workspaces.value.length + 1}`)
    workspaces.value.push(ws)
    activeWorkspaceId.value = ws.id
    return ws
  }

  function removeWorkspace(id: string) {
    if (workspaces.value.length <= 1) return
    const idx = workspaces.value.findIndex((w) => w.id === id)
    if (idx === -1) return
    snapshot()
    workspaces.value.splice(idx, 1)
    if (activeWorkspaceId.value === id) {
      const next = workspaces.value[Math.max(0, idx - 1)]
      if (next) activeWorkspaceId.value = next.id
    }
  }

  function renameWorkspace(id: string, name: string) {
    const ws = workspaces.value.find((w) => w.id === id)
    if (!ws) return
    const trimmed = name.trim() || ws.name
    if (trimmed === ws.name) return
    snapshot()
    ws.name = trimmed
  }

  /** Update a workspace's name and/or rail icon. A blank name keeps the old one;
   *  passing `icon` (including undefined) replaces the override, undefined clears
   *  it back to the auto-derived initial. */
  function updateWorkspace(id: string, patch: { name?: string; icon?: string }) {
    const ws = workspaces.value.find((w) => w.id === id)
    if (!ws) return
    const nextName = patch.name !== undefined && patch.name.trim() ? patch.name.trim() : ws.name
    const nextIcon = 'icon' in patch ? patch.icon?.trim() || undefined : ws.icon
    if (nextName === ws.name && nextIcon === ws.icon) return
    snapshot()
    ws.name = nextName
    ws.icon = nextIcon
  }

  /** Reorder workspaces by moving `fromId` to the slot currently held by `toId`. */
  function moveWorkspace(fromId: string, toId: string) {
    if (fromId === toId) return
    const from = workspaces.value.findIndex((w) => w.id === fromId)
    const to = workspaces.value.findIndex((w) => w.id === toId)
    if (from === -1 || to === -1) return
    const [moved] = workspaces.value.splice(from, 1)
    if (moved) workspaces.value.splice(to, 0, moved)
  }

  function addDashboard() {
    snapshot()
    const d = createDashboard(`Screen ${dashboards.value.length + 1}`)
    dashboards.value.push(d)
    activeId.value = d.id
    return d
  }

  function removeDashboard(id: string) {
    if (dashboards.value.length <= 1) return
    const idx = dashboards.value.findIndex((d) => d.id === id)
    if (idx === -1) return
    snapshot()
    dashboards.value.splice(idx, 1)
    if (activeId.value === id) {
      const next = dashboards.value[Math.max(0, idx - 1)]
      if (next) activeId.value = next.id
    }
  }

  function renameDashboard(id: string, name: string) {
    const d = dashboards.value.find((d) => d.id === id)
    if (!d) return
    const trimmed = name.trim() || d.name
    if (trimmed === d.name) return
    snapshot()
    d.name = trimmed
  }

  /** Reorder screens by moving `fromId` to the slot currently held by `toId`. */
  function moveDashboard(fromId: string, toId: string) {
    if (fromId === toId) return
    const from = dashboards.value.findIndex((d) => d.id === fromId)
    const to = dashboards.value.findIndex((d) => d.id === toId)
    if (from === -1 || to === -1) return
    const [moved] = dashboards.value.splice(from, 1)
    if (moved) dashboards.value.splice(to, 0, moved)
  }

  /**
   * Add a widget. Prefers an empty slot; if the board is full, it makes room by
   * splitting the largest widget in half — so adding never fails.
   */
  function addWidget(dashboardId?: string): boolean {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return false
    snapshot()
    const title = defaultWidgetTitle(d.widgets.length + 1)
    d.widgets.push({ id: uid(), title, ...nextSlotGeometry(occupancy(d), bounds()) })
    return true
  }

  // The saved-widget library is its own store; the dashboard store only needs
  // archiveWidget (to archive widgets on close/clear).
  const { archiveWidget } = useWidgetLibrary()
  // The saved-group library: archive a group's config on close, before its
  // member widget records are deleted.
  const { archiveGroup: archiveGroupToLibrary } = useGroupLibrary()

  // In-memory per-widget stores keyed by id; cleared on removal so they don't
  // retain entries for widgets that no longer exist (SCALABILITY_FINDINGS #49, #50).
  const widgetView = useWidgetView()
  const linkLogs = useLinkLogs()

  // Capture a widget's full IDB state into the recycle bin BEFORE archiveWidget
  // hard-deletes it, so an undo restores code + runtime state + links (not just the
  // empty layout box). Best-effort — archiving still runs even if the snapshot fails.
  function recycleAndArchive(widget: { id: string; title: string }): Promise<void> {
    const p = _doRecycleAndArchive(widget).finally(() => {
      if (_inFlightRecycle.get(widget.id) === p) _inFlightRecycle.delete(widget.id)
    })
    _inFlightRecycle.set(widget.id, p)
    return p
  }

  async function _doRecycleAndArchive(widget: { id: string; title: string }) {
    try {
      const snap = await snapshotWidgetForRecycle(widget.id)
      if (snap) {
        _recycleBin.set(widget.id, snap)
        if (_recycleBin.size > _MAX_RECYCLE) {
          const oldest = _recycleBin.keys().next().value
          if (oldest !== undefined) _recycleBin.delete(oldest)
        }
        // Drop log buckets for the links this removal cascades away.
        for (const l of snap.links) {
          const id = (l as { id?: string })?.id
          if (id) linkLogs.remove(id)
        }
      }
    } catch (err) {
      console.warn('[nexow] could not snapshot widget for undo recovery', err)
    }
    // Forget the removed widget's ephemeral view + generation state.
    widgetView.clear(widget.id)
    clearWidgetGeneration(widget.id)
    await archiveWidget(widget)
  }

  // Before applying a restored layout, recreate any IDB record an undo/redo brings
  // back that was deleted on removal. Runs before the layout is assigned so the
  // widget's box mounts against an already-restored record (no empty-flash race).
  async function restoreMissingRecords(state: PersistedState): Promise<void> {
    if (!import.meta.client) return
    // Wait for any in-flight removal to finish snapshotting into the bin (and to
    // finish its hard-delete) so a fast undo doesn't race it into an empty box.
    if (_inFlightRecycle.size) await Promise.allSettled([..._inFlightRecycle.values()])
    if (!_recycleBin.size) return
    const ids: string[] = []
    const seen = new Set<string>()
    for (const ws of state.workspaces)
      for (const d of ws.dashboards)
        for (const w of d.widgets)
          if (_recycleBin.has(w.id) && !seen.has(w.id)) {
            seen.add(w.id)
            ids.push(w.id)
          }
    for (const id of ids) {
      try {
        if (await getWidgetRecord(id)) continue
        await restoreWidgetFromRecycle(_recycleBin.get(id)!)
      } catch (err) {
        console.warn('[nexow] could not restore widget data on undo/redo', err)
      }
    }
  }

  function removeWidget(dashboardId: string, widgetId: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const idx = d.widgets.findIndex((w) => w.id === widgetId)
    if (idx === -1) return
    snapshot()
    const [removed] = d.widgets.splice(idx, 1)
    // If it was a group member, drop it from the group and auto-ungroup a group
    // left with a single member (a group of one is just a widget).
    if (removed?.groupId) {
      const group = (d.groups ?? []).find((g) => g.id === removed.groupId)
      if (group) {
        group.memberIds = group.memberIds.filter((id) => id !== widgetId)
        if (group.activeWidgetId === widgetId) group.activeWidgetId = group.memberIds[0]
        if (group.memberIds.length <= 1) releaseGroup(d, group)
        else retileGroup(d, group)
      }
    }
    if (import.meta.client && removed) void recycleAndArchive(removed)
  }

  /**
   * Place a fresh copy on the active screen. Writes the cloned record FIRST
   * (WidgetBox reads its code on mount), then drops it at `at` or the next slot.
   */
  async function placeCopy(title: string, versions: WidgetVersion[], activeVersionId: string | null, at?: { x: number; y: number }) {
    const d = activeDashboard.value
    if (!d || d.locked) return
    snapshot()
    const newId = uid()
    if (versions.length) await createWidgetRecord(newId, versions, activeVersionId)
    const b = bounds()
    const geom = at ? dropGeometry(at, b) : nextSlotGeometry(occupancy(d), b)
    d.widgets.push({ id: newId, title, ...geom })
  }

  /** Deploy a saved library widget as a fresh, independent copy. */
  async function deployFromLibrary(entry: LibraryEntry, at?: { x: number; y: number }) {
    await placeCopy(entry.title, entry.versions, entry.activeVersionId, at)
  }

  /** Deploy a copy of an already-open widget (dragged from the panel). */
  async function deployFromWidget(widgetId: string, at?: { x: number; y: number }) {
    const src = dashboards.value.flatMap((d) => d.widgets).find((w) => w.id === widgetId)
    if (!src) return
    const rec = await getWidgetRecord(widgetId)
    await placeCopy(src.title, rec?.versions ?? [], rec?.activeVersionId ?? null, at)
  }

  // Widget id currently highlighted from the side panel (hover, or a "locate"
  // click) — the matching canvas widget shows a highlight ring while it's set.
  const highlightWidgetId = useState<string | null>('nexow-highlight-widget', () => null)
  let highlightTimer: ReturnType<typeof setTimeout> | null = null

  /** Jump to a widget's screen and briefly highlight it so it's easy to spot. */
  function focusWidget(dashboardId: string, widgetId: string) {
    setActive(dashboardId)
    highlightWidgetId.value = widgetId
    if (highlightTimer) clearTimeout(highlightTimer)
    highlightTimer = setTimeout(() => {
      if (highlightWidgetId.value === widgetId) highlightWidgetId.value = null
      highlightTimer = null
    }, 1500)
  }

  /**
   * Toggle the read-only lock on a dashboard. The lock cascades to every widget
   * and group: locking the dashboard locks them all, and unlocking it unlocks
   * them all — so the per-widget lock state always mirrors the dashboard.
   */
  function toggleLock(dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d) return
    snapshot()
    d.locked = !d.locked
    for (const w of d.widgets) w.locked = d.locked
    if (d.groups) for (const g of d.groups) g.locked = d.locked
  }

  /**
   * Toggle the per-widget lock. No-op while the dashboard is locked: the
   * dashboard lock owns every widget, so per-widget locking only applies once
   * the dashboard itself is unlocked.
   */
  function toggleWidgetLock(dashboardId: string, widgetId: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const w = d.widgets.find((w) => w.id === widgetId)
    if (!w) return
    snapshot()
    w.locked = !w.locked
  }

  function toggleWidgetHeader(dashboardId: string, widgetId: string) {
    const w = getDashboard(dashboardId)?.widgets.find((w) => w.id === widgetId)
    if (!w) return
    snapshot()
    w.headerHidden = !w.headerHidden
  }

  /** Remove every widget (and group) from a dashboard (no-op when locked). */
  function clearWidgets(dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    snapshot()
    if (import.meta.client) for (const w of d.widgets) void recycleAndArchive(w)
    d.widgets = []
    d.groups = []
  }

  function updateWidget(dashboardId: string, widgetId: string, patch: Partial<Widget>) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const w = d.widgets.find((w) => w.id === widgetId)
    if (!w) return
    snapshot()
    Object.assign(w, patch)
  }

  function startResize(dashboardId: string, itemId: string) {
    beginGesture()
    const d = getDashboard(dashboardId)
    if (!d) return
    resizeSnapshot = { dashboardId, itemId, items: topLevelGeom(d) }
  }

  function endResize() {
    endGesture()
    resizeSnapshot = null
  }

  /**
   * Resize a canvas-level item (free widget OR group) with cascading push, then
   * write the result back to whichever it is. The cascade runs over the
   * top-level set (free widgets + groups); group members are never part of it.
   */
  function resizeItem(dashboardId: string, itemId: string, desiredW: number, desiredH: number) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const b = bounds()
    if (!b.w || !b.h) return
    // Compute against the gesture's starting layout so the cascade is stable
    // across frames (the "fixed" far edges don't drift as items move).
    const base = resizeSnapshot && resizeSnapshot.itemId === itemId ? resizeSnapshot.items : topLevelGeom(d)
    const rects: PxRect[] = base.map((it) => ({
      id: it.id,
      x: it.fx * b.w,
      y: it.fy * b.h,
      w: it.fw * b.w,
      h: it.fh * b.h
    }))
    const result = cascadeResize(rects, itemId, desiredW, desiredH, b)
    if (!result) return
    const groups = d.groups ?? []
    for (const [id, r] of result) {
      const frac = { fx: r.x / b.w, fy: r.y / b.h, fw: r.w / b.w, fh: r.h / b.h }
      const w = d.widgets.find((x) => x.id === id && !x.groupId)
      if (w) {
        Object.assign(w, frac)
        continue
      }
      const g = groups.find((x) => x.id === id)
      if (g) Object.assign(g, frac)
    }
  }

  /** Resize a free widget (back-compat name; delegates to the top-level cascade). */
  function resizeWidget(dashboardId: string, widgetId: string, desiredW: number, desiredH: number) {
    resizeItem(dashboardId, widgetId, desiredW, desiredH)
  }

  /** Resize a group box (cascades against other free widgets + groups). */
  function resizeGroup(dashboardId: string, groupId: string, desiredW: number, desiredH: number) {
    resizeItem(dashboardId, groupId, desiredW, desiredH)
  }

  // -------------------------------------------------------------------------
  // Groups
  // -------------------------------------------------------------------------

  function getGroup(groupId: string, dashboardId?: string): Group | undefined {
    return getDashboard(dashboardId)?.groups?.find((g) => g.id === groupId)
  }

  /** The group a widget belongs to, if any (searched across all screens). */
  function groupForWidget(widgetId: string): Group | undefined {
    for (const d of dashboards.value) {
      const g = (d.groups ?? []).find((x) => x.memberIds.includes(widgetId))
      if (g) return g
    }
    return undefined
  }

  /**
   * Bundle `widgetIds` (≥2 free widgets) into a new group whose box is their
   * bounding rect. `layout`:
   *  - 'group'  → PRESERVE each member's original size/position (content-relative
   *               to the bounding box) — a frozen layout container.
   *  - 'tabs' / 'mosaic' → a Join: members are re-tiled into a grid.
   * Returns the new group id, or null.
   */
  function createGroup(
    widgetIds: string[],
    dashboardId?: string,
    layout: 'tabs' | 'mosaic' | 'group' = 'tabs'
  ): string | null {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return null
    const members = widgetIds
      .map((id) => d.widgets.find((w) => w.id === id))
      .filter((w): w is Widget => !!w && !w.groupId)
    if (members.length < 2) return null
    snapshot()
    const minX = Math.min(...members.map((m) => m.fx))
    const minY = Math.min(...members.map((m) => m.fy))
    const maxX = Math.max(...members.map((m) => m.fx + m.fw))
    const maxY = Math.max(...members.map((m) => m.fy + m.fh))
    const gw = maxX - minX
    const gh = maxY - minY
    const group: Group = {
      id: uid(),
      fx: minX,
      fy: minY,
      fw: gw,
      fh: gh,
      title: nextGroupTitle(d, layout === 'group' ? 'group' : 'join'),
      layout,
      memberIds: members.map((m) => m.id),
      activeWidgetId: members[0]!.id
    }
    for (const m of members) m.groupId = group.id
    if (layout === 'group') {
      // Freeze the arrangement: each member's geometry becomes its position
      // relative to the bounding box…
      for (const m of members) {
        m.fx = (m.fx - minX) / gw
        m.fy = (m.fy - minY) / gh
        m.fw = m.fw / gw
        m.fh = m.fh / gh
      }
      // …then expand members to cover the whole box (no gaps), keeping arrangement.
      const filled = fillGaps(members.map((m) => ({ fx: m.fx, fy: m.fy, fw: m.fw, fh: m.fh })))
      members.forEach((m, i) => Object.assign(m, filled[i]))
    } else {
      retileGroup(d, group)
    }
    d.groups = [...(d.groups ?? []), group]
    return group.id
  }

  /** Add a free widget to an existing group. A 'group' (frozen-layout) container
   *  grows its box to include the widget at its current position; a Join re-tiles. */
  function addToGroup(groupId: string, widgetId: string, dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const group = (d.groups ?? []).find((g) => g.id === groupId)
    const widget = d.widgets.find((w) => w.id === widgetId)
    if (!group || !widget || widget.groupId) return
    snapshot()
    if (group.layout === 'group') {
      // Current canvas rects of existing members + the incoming (free) widget.
      const existing = group.memberIds
        .map((id) => d.widgets.find((w) => w.id === id))
        .filter((w): w is Widget => !!w)
        .map((m) => ({ m, rect: projectMemberToCanvas(group, m) }))
      const add = { fx: widget.fx, fy: widget.fy, fw: widget.fw, fh: widget.fh }
      const all = [...existing.map((e) => e.rect), add]
      const minX = Math.min(...all.map((r) => r.fx))
      const minY = Math.min(...all.map((r) => r.fy))
      const maxX = Math.max(...all.map((r) => r.fx + r.fw))
      const maxY = Math.max(...all.map((r) => r.fy + r.fh))
      const gw = maxX - minX
      const gh = maxY - minY
      group.fx = minX
      group.fy = minY
      group.fw = gw
      group.fh = gh
      for (const e of existing) {
        e.m.fx = (e.rect.fx - minX) / gw
        e.m.fy = (e.rect.fy - minY) / gh
        e.m.fw = e.rect.fw / gw
        e.m.fh = e.rect.fh / gh
      }
      widget.fx = (add.fx - minX) / gw
      widget.fy = (add.fy - minY) / gh
      widget.fw = add.fw / gw
      widget.fh = add.fh / gh
      widget.groupId = groupId
      group.memberIds.push(widgetId)
      // Re-expand all members to keep the box gap-free after growing.
      const allMembers = group.memberIds
        .map((id) => d.widgets.find((w) => w.id === id))
        .filter((w): w is Widget => !!w)
      const filled = fillGaps(allMembers.map((m) => ({ fx: m.fx, fy: m.fy, fw: m.fw, fh: m.fh })))
      allMembers.forEach((m, i) => Object.assign(m, filled[i]))
    } else {
      widget.groupId = groupId
      group.memberIds.push(widgetId)
      retileGroup(d, group)
    }
    if (!group.activeWidgetId) group.activeWidgetId = widgetId
  }

  /** Pull one widget out of its group, releasing it to the canvas. Auto-ungroups
   *  a group left with a single member. */
  function removeFromGroup(groupId: string, widgetId: string, dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const group = (d.groups ?? []).find((g) => g.id === groupId)
    const widget = d.widgets.find((w) => w.id === widgetId)
    if (!group || !widget || widget.groupId !== groupId) return
    snapshot()
    Object.assign(widget, projectMemberToCanvas(group, widget))
    widget.groupId = undefined
    group.memberIds = group.memberIds.filter((id) => id !== widgetId)
    if (group.activeWidgetId === widgetId) group.activeWidgetId = group.memberIds[0]
    if (group.memberIds.length <= 1) releaseGroup(d, group)
    else retileGroup(d, group)
  }

  /** Dissolve a group, keeping all its widgets on the canvas. */
  function ungroup(groupId: string, dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const group = (d.groups ?? []).find((g) => g.id === groupId)
    if (!group) return
    snapshot()
    releaseGroup(d, group)
  }

  // The Join layout switcher (tabs ↔ mosaic). Members already carry tiled
  // content-relative geometry from creation, so no re-tile is needed here.
  function setGroupLayout(groupId: string, layout: 'tabs' | 'mosaic', dashboardId?: string) {
    const d = getDashboard(dashboardId)
    const group = (d?.groups ?? []).find((g) => g.id === groupId)
    if (!d || d.locked || !group || group.layout === layout) return
    snapshot()
    group.layout = layout
  }

  /** Switch the visible member in 'tabs' layout. Ephemeral — no undo entry. */
  function setGroupActiveTab(groupId: string, widgetId: string, dashboardId?: string) {
    const group = (getDashboard(dashboardId)?.groups ?? []).find((g) => g.id === groupId)
    if (!group || !group.memberIds.includes(widgetId)) return
    group.activeWidgetId = widgetId
  }

  /** Toggle a group's read-only lock. No-op while the dashboard lock owns it. */
  function toggleGroupLock(groupId: string, dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const group = (d.groups ?? []).find((g) => g.id === groupId)
    if (!group) return
    snapshot()
    group.locked = !group.locked
  }

  function toggleGroupHeader(groupId: string, dashboardId?: string) {
    const group = (getDashboard(dashboardId)?.groups ?? []).find((g) => g.id === groupId)
    if (!group) return
    snapshot()
    group.headerHidden = !group.headerHidden
  }

  /** Patch a group (title, or fx/fy during a drag). */
  function updateGroup(groupId: string, patch: Partial<Group>, dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const group = (d.groups ?? []).find((g) => g.id === groupId)
    if (!group) return
    snapshot()
    Object.assign(group, patch)
  }

  /** Close a group: archive every member to the widget library, then drop the
   *  group and its members. Use ungroup() to keep the widgets on the canvas. */
  function removeGroup(groupId: string, dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const group = (d.groups ?? []).find((g) => g.id === groupId)
    if (!group) return
    snapshot()
    const members = d.widgets.filter((w) => group.memberIds.includes(w.id))
    // Member geometry is content-relative — preserved so a redeploy restores the
    // exact arrangement.
    const meta = {
      title: group.title,
      layout: group.layout,
      members: members.map((m) => ({ id: m.id, title: m.title, fx: m.fx, fy: m.fy, fw: m.fw, fh: m.fh }))
    }
    d.widgets = d.widgets.filter((w) => !group.memberIds.includes(w.id))
    d.groups = (d.groups ?? []).filter((g) => g.id !== groupId)
    // Persist the group to the library, THEN archive + delete each member record
    // (sequenced so the group archive reads each record before it's deleted).
    if (import.meta.client) {
      const widgetMeta = members.map((m) => ({ id: m.id, title: m.title }))
      void archiveGroupToLibrary(meta).finally(() => {
        for (const m of widgetMeta) void recycleAndArchive(m)
      })
    }
  }

  /** Deploy a saved group as fresh, independent widgets bundled into a new group,
   *  restoring its layout and each member's relative geometry. */
  async function deployGroup(entry: GroupLibraryEntry, at?: { x: number; y: number }) {
    const d = activeDashboard.value
    if (!d || d.locked || !entry.members.length) return
    beginGesture()
    snapshot()
    const b = bounds()
    const boxGeom = at ? dropGeometry(at, b) : nextSlotGeometry(occupancy(d), b)
    const group: Group = {
      id: uid(),
      ...boxGeom,
      title: nextGroupTitle(d, entry.layout === 'group' ? 'group' : 'join'),
      layout: entry.layout,
      memberIds: []
    }
    for (const m of entry.members) {
      const newId = uid()
      if (m.versions.length) await createWidgetRecord(newId, m.versions, m.activeVersionId)
      d.widgets.push({ id: newId, title: m.title, groupId: group.id, fx: m.fx, fy: m.fy, fw: m.fw, fh: m.fh })
      group.memberIds.push(newId)
    }
    group.activeWidgetId = group.memberIds[0]
    d.groups = [...(d.groups ?? []), group]
    endGesture()
  }

  return {
    workspaces,
    activeWorkspace,
    activeWorkspaceId,
    activeWorkspaceIndex,
    setActiveWorkspace,
    addWorkspace,
    removeWorkspace,
    renameWorkspace,
    updateWorkspace,
    moveWorkspace,
    dashboards,
    activeId,
    activeIndex,
    activeDashboard,
    canvasSize,
    setCanvasSize,
    setActive,
    goTo,
    addDashboard,
    removeDashboard,
    renameDashboard,
    moveDashboard,
    addWidget,
    removeWidget,
    toggleLock,
    toggleWidgetLock,
    toggleWidgetHeader,
    clearWidgets,
    updateWidget,
    startResize,
    endResize,
    resizeWidget,
    resizeGroup,
    getGroup,
    groupForWidget,
    createGroup,
    addToGroup,
    removeFromGroup,
    ungroup,
    setGroupLayout,
    setGroupActiveTab,
    toggleGroupLock,
    toggleGroupHeader,
    updateGroup,
    removeGroup,
    deployGroup,
    deployFromLibrary,
    deployFromWidget,
    highlightWidgetId,
    focusWidget,
    snapshot,
    beginGesture,
    endGesture,
    undo,
    redo,
    canUndo,
    canRedo
  }
}
