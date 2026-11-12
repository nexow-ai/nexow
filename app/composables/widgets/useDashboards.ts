import { effectScope } from 'vue'
import {
  getLibrary,
  getWidgetRecord,
  createWidgetRecord,
  deleteWidgetRecord,
  setWidgetChat,
  setWidgetTitle,
  type LibraryEntry,
  type WidgetChatMessage,
  type WidgetMeta,
  type WidgetVersion
} from '~/widgets/db'
import { commitFields, type WidgetFile } from '~/widgets/files'
import {
  adjacentSlotGeometry,
  BORDER_MERGE_PX,
  cascadeResizeEdge,
  contentExtents,
  dropGeometry,
  fillGaps,
  makeRoom,
  MIN_PX,
  nearestFreeRect,
  nextSlotGeometry,
  orderFlowItems,
  PHONE_REAL_PX,
  presetAspect,
  presetSlotGeometry,
  resizeScreenBounds,
  shapeSize,
  tileMembers,
  type Bounds,
  type FracGeom,
  type PxRect,
  type SizePreset
} from '~/utils/dashboard/layout'
import { CANVAS_ZOOM_DEFAULT, clampCanvasZoom, steppedCanvasZoom } from '~/utils/dashboard/zoom'
import { copiedLineage, type LineageInstall, type WidgetLineage } from '~/widgets/lineage'
import { remapChatVersions } from '~/widgets/commit'
import type { PublicCommit } from '~/widgets/history'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { autoLayout, zoomFrame, type LayoutBox, type LayoutStyle } from '~/utils/dashboard/autoLayout'
import { CANVAS_BOX_Z, FLOATING_Z_MAX } from '~/utils/dashboard/boxLayer'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'
import { useGroupLibrary } from '~/composables/library/useGroupLibrary'
import type { GroupLibraryEntry } from '~/widgets/db'
import type { WidgetIconSpec } from '~/widgets/widgetIcon'
import { safeLocalSet } from '~/utils/persistence/safeStorage'
import { cloudHydrated, registerWorkspacesAdopter } from '~/sync/replicator'
import { queueCollabPush, type CollabScreenNode } from '~/sync/collabLayoutSync'
import { registerCollabAdopter } from '~/sync/collabAdopt'
import { collabProjectedWidgetIds } from '~/sync/collabRouting'
import { isCloudMode } from '~/sync/mode'
import { isLayoutSyncActive, queueLayoutPush } from '~/sync/layoutSync'
import { notifyLocalChange } from '~/utils/persistence/crossTab'
import { realtimeSyncEnabled } from '~/sync/realtimePref'
import { WINDOW_VIEW_KEY } from '~/utils/persistence/windowScope'
import { useUndoHistory, onGestureSettled } from '~/composables/widgets/useUndoHistory'
import { markArranging, markArriving } from '~/composables/widgets/useLayoutChoreography'
import { useRecycleBin } from '~/composables/widgets/useRecycleBin'
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'
import { imageWidgetCode, imageWidgetTitle } from '~/utils/dashboard/imageWidget'
import { embedWidgetCode, embedWidgetTitle } from '~/utils/dashboard/embedWidget'
import { boardElementDefaults, boardElementHasContent, BOARD_ELEMENT_SIZES, type BoardElement, type BoardElementKind } from '~/utils/dashboard/boardElement'
import { useAppearancePrefs, MIN_WIDGET_WIDTHS } from '~/composables/settings/useAppearance'
import { isPhoneViewport } from '~/composables/ui-chrome/usePhoneLayout'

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
  // Height this widget takes in the small-screen flow layout, as a fraction of
  // flowRefHeight — the ONE piece of geometry a phone edit is allowed to write.
  // Absent = follow `fh`. Kept apart from the canvas fractions on purpose: a
  // phone shows a wrapped single-column stack, so a resize there means "make this
  // taller in my stack", not "rebuild the desktop layout" (see layout.ts).
  mobileFh?: number
  title: string
  // Per-widget read-only lock (independent of the dashboard-wide lock): blocks
  // dragging and resizing of just this widget.
  locked?: boolean
  // Hide the title/drag header to reclaim the space for the widget content.
  headerHidden?: boolean
  // Where the builder footer pill sits along the widget's bottom edge, 0 (left) .. 1
  // (right). Dragged by its grips (DashboardWidgetBoxFooter); absent = centred. Layout,
  // like headerHidden: it follows the widget across devices.
  footerPos?: number
  // Hidden widgets stay in the layout (their spot keeps blocking placement so
  // unhiding never overlaps) but don't render on the canvas. Toggled from the
  // widget's context menu and the library's On-canvas rows.
  hidden?: boolean
  // Interior zoom factor for the running widget (1 = 100%). Scales the sandbox
  // content up/down via the context-menu zoom controls; the geometry/box size is
  // unchanged. Stepped + clamped in WidgetBox, applied in WidgetRuntime.
  contentZoom?: number
  // Collapsed to an app-icon-sized square on the canvas: the body is unmounted
  // (so the sandbox stops working) and only an icon + title show. A single click
  // restores it to `tileRestore` — its size before collapsing — NOT to
  // maximize or full screen; those stay deliberate header actions.
  //
  // Persisted, unlike `maximized`: a tidied screen should still be tidy after a
  // reload.
  tiled?: boolean
  // Canvas fractions to restore when the tile is opened. Written when collapsing
  // so the widget returns to exactly the size it had.
  tileRestore?: { fw: number; fh: number }
  // When set, this widget is a member of the Group with this id; it renders
  // inside the group box (not free on the canvas). See the geometry note above.
  groupId?: string
  // Window mode: the box floats above the tiled layout. A drag keeps the spot
  // it was released on and does NOT shove neighbours (or swap with them) — it
  // overlaps freely, the way a desktop window does. `floatZ` is the stack
  // order among windows (higher paints closer). Cleared when the widget joins
  // a group, which is a tiled container again.
  floating?: boolean
  floatZ?: number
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
  // Small-screen flow height override — see Widget.mobileFh.
  mobileFh?: number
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

/** One widget createScreenWithWidgets places: code to mint a record from, or a
 *  record that already exists. */
export type ScreenWidgetSpec =
  | { title: string; code: string; prompt?: string }
  | { title: string; existingWidgetId: string }

export interface Dashboard {
  id: string
  name: string
  widgets: Widget[]
  // Widget groups on this screen. Optional so older persisted payloads (which
  // predate groups) load unchanged.
  groups?: Group[]
  // Whiteboard annotations (text, notes, shapes, lines) in their own layer over
  // or under the widgets. Optional for the same backward-compat reason.
  boardElements?: BoardElement[]
  // When locked, the dashboard is read-only: no drag, resize, add or remove.
  locked?: boolean
  // The canvas can grow (and scroll) past the viewport on that axis so widgets
  // can be placed beyond the initial screen bounds. Stored per screen.
  // Absent means ON — every canvas scrolls both ways until someone turns an
  // axis off. Only an explicit `false` disables it.
  allowXScroll?: boolean
  allowYScroll?: boolean
  // How big this screen's canvas is DRAWN (1 = 100%); see utils/dashboard/zoom.
  // A view transform, not geometry: every fraction below is still relative to
  // the unzoomed viewport, so a zoomed screen and an unzoomed one are the same
  // layout. Absent = 100%.
  zoom?: number
  // Stack order for the small-screen flow layout: canvas-level box ids (free
  // widgets + groups) top to bottom. Written ONLY by the phone arrange gesture,
  // read ONLY by the flow layout — the desktop canvas has no notion of order, so
  // rearranging on a phone leaves the big-screen layout exactly as it was. Ids
  // that aren't listed (a box added later, or on another device) fall in behind
  // the arranged ones in reading order; see orderFlowItems.
  mobileOrder?: string[]
  // The user has personally arranged this screen — they dragged, resized or
  // swapped a box on it. It exists so the Copilot's automatic composition can
  // STOP: adding a widget to a screen someone laid out by hand must not re-tile
  // their work, and locking every box one by one is not a discoverable opt-out.
  // Cleared by an explicit compose (the toolbar's Arrange, or asking the Copilot
  // to arrange), which is the user handing the layout back.
  handArranged?: boolean
  // ---- live collaboration (migration 0129) --------------------------------
  // The session projecting this screen. When set, this screen's GEOMETRY is
  // authoritative in `screen_collab_layout`, not in the workspace blob — see
  // contentBlob, which emits a geometry-free pointer for an owned one and drops
  // a joined one entirely.
  collabId?: string
  // This account owns the session. The owner keeps a pointer node in their own
  // durable tree (so the screen survives a reload and reaches their other
  // devices); a guest's node is ephemeral and never persisted.
  collabOwned?: boolean
  // Optional 1–2 char / emoji label shown on the tab. When unset, the tab
  // derives it from the name's first letter — same contract as Workspace.icon.
  icon?: string
}

/**
 * The synthetic workspace holding screens other people have shared with us.
 *
 * A REAL entry in the reactive tree — so the rail, the workspace pane and the
 * header need no special case — but never persisted: contentBlob drops it by id.
 * That is what keeps a workspace the guest does not own, cannot rename and cannot
 * reorder out of their own durable layout row.
 */
export const COLLAB_WORKSPACE_ID = 'collab:shared'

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

// Device-durable "last used" pointers, mirrored from `view` (see loadWindowView below).
// WINDOW_VIEW_KEY (sessionStorage) only survives THIS tab's own reloads; these two live
// in localStorage so a brand-new tab/window, or a PWA relaunch (fresh sessionStorage
// either way), resumes on the same workspace/screen instead of always landing on the
// first one. Replicated as settings docs (SETTINGS_DOC_KEYS) so a signed-in device opens
// where another device left off — same "opens where you left off" contract as
// nexow-copilot-active, and likewise not live-applied to an already-open window.
const LAST_ACTIVE_WORKSPACE_KEY = 'nexow-active-workspace'
const LAST_ACTIVE_SCREEN_KEY = 'nexow-active-screen'

// Ensures the localStorage persistence watcher is registered only once,
// no matter how many components call useDashboards().
let persistenceBound = false
// Same, for the per-window view (sessionStorage) watcher.
let viewPersistBound = false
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

// Undo/redo history (module-level stacks + snapshot/gesture) lives in useUndoHistory;
// the removed-widget recycle bin (SCALABILITY_FINDINGS #39) lives in useRecycleBin.
// Both are wired below via the orchestrator so consumers keep the same facade.

function uid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return Math.random().toString(36).slice(2, 11)
}

/**
 * The placeholder name a freshly-added widget gets (e.g. "Widget 3"), held only
 * until the first prompt names it. Derived from the highest existing number
 * rather than the widget count — as nextGroupTitle already does — so deleting a
 * box in the middle can't hand the same number out to two widgets.
 */
function defaultWidgetTitle(d: Dashboard): string {
  let max = 0
  for (const w of d.widgets) {
    const m = /^Widget (\d+)$/.exec(w.title.trim())
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `Widget ${max + 1}`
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
/** Does this patch move or resize a box? (Renames, locks and hides do not.) */
function touchesGeometry(patch: Partial<FracGeom>): boolean {
  return patch.fx !== undefined || patch.fy !== undefined || patch.fw !== undefined || patch.fh !== undefined
}

function occupancy(d: Dashboard): FracGeom[] {
  return [
    // A window doesn't reserve a tile — new boxes may land underneath it.
    ...d.widgets.filter((w) => !w.groupId && !w.floating),
    ...(d.groups ?? []).map((g) => ({ fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh }))
  ]
}

/** Free widgets currently floating above the tiling. They are absent from every
 *  collision pass (make-room, cascade, auto-layout) so a drop never shoves them
 *  and they never punch a hole in the arrangement underneath. */
function windowIds(d: Dashboard): Set<string> {
  return new Set(d.widgets.filter((w) => !w.groupId && w.floating).map((w) => w.id))
}

/** Highest stack rank that still maps inside the floating z-band. */
const FLOAT_RANK_MAX = FLOATING_Z_MAX - CANVAS_BOX_Z.floating

/** Put `w` on top of the other windows on this screen, compacting ranks when
 *  the band is full so the front window always paints strictly above the rest. */
function raiseWindow(d: Dashboard, w: Widget) {
  const peers = d.widgets.filter((x) => x.floating && !x.groupId && x.id !== w.id)
  const max = peers.reduce((m, x) => Math.max(m, x.floatZ ?? 0), -1)
  if ((w.floatZ ?? -1) > max && (w.floatZ ?? 0) <= FLOAT_RANK_MAX) return
  if (max + 1 > FLOAT_RANK_MAX) {
    // The band is full. Keep the most recently raised peers, park the rest at
    // the back, and give this window the front rank so it paints strictly above.
    const ordered = [...peers].sort((a, b) => (a.floatZ ?? 0) - (b.floatZ ?? 0))
    const keep = ordered.slice(-FLOAT_RANK_MAX)
    for (const x of ordered.slice(0, ordered.length - keep.length)) x.floatZ = 0
    keep.forEach((x, i) => { x.floatZ = i })
    w.floatZ = keep.length
    return
  }
  w.floatZ = max + 1
}

function clearWindowMode(w: Widget) {
  delete w.floating
  delete w.floatZ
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

/** An axis scrolls unless this screen has explicitly turned it off. */
export function canvasScrollEnabled(flag: boolean | undefined): boolean {
  return flag !== false
}

/** Out-of-the-box layout for a first visit (no saved localStorage). */
export const DEFAULT_WORKSPACE_COUNT = 2
export const DEFAULT_SCREEN_COUNT = 3

function createScreens(count: number): Dashboard[] {
  return Array.from({ length: count }, (_, i) => createDashboard(`Screen ${i + 1}`))
}

function createWorkspace(name: string, screenCount = 1): Workspace {
  const dashboards = createScreens(screenCount)
  return { id: uid(), name, dashboards, activeDashboardId: dashboards[0]!.id }
}

/** True when the workspace tree is still the untouched first-run default: two
 *  workspaces, three empty screens in the first, one empty screen in the second. */
export function isDefaultLayout(workspaces: Workspace[]): boolean {
  if (workspaces.length !== DEFAULT_WORKSPACE_COUNT) return false
  const expectedScreens = [DEFAULT_SCREEN_COUNT, 1]
  for (let wi = 0; wi < workspaces.length; wi++) {
    const ws = workspaces[wi]!
    if (ws.name !== `Workspace ${wi + 1}`) return false
    if (ws.dashboards.length !== expectedScreens[wi]) return false
    for (let si = 0; si < ws.dashboards.length; si++) {
      const d = ws.dashboards[si]!
      if (d.name !== `Screen ${si + 1}`) return false
      if (d.widgets.length !== 0) return false
      if (d.groups?.length) return false
    }
  }
  return true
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
 * The synced/persisted projection of the workspace tree: CONTENT only. The active
 * workspace + per-workspace active screen are per-window view state (see WindowView) and
 * are deliberately stripped here so they neither ride the cloud-sync bundle nor drag a
 * sibling tab to the same screen via the cross-tab `storage` adoption below.
 */
function contentBlob(state: PersistedState): { schemaVersion?: number; workspaces: Omit<Workspace, 'activeDashboardId'>[] } {
  return {
    schemaVersion: state.schemaVersion,
    workspaces: state.workspaces
      // Screens shared WITH us live in a synthetic workspace that is not ours to
      // keep. Dropping it here is why leaving every session leaves no empty
      // workspace behind.
      .filter((ws) => ws.id !== COLLAB_WORKSPACE_ID)
      .map(({ activeDashboardId: _drop, ...ws }) => ({
      ...ws,
      dashboards: ws.dashboards
        // A screen someone else shared with us is EPHEMERAL. Keeping it out of
        // the durable tree is what guarantees leaving a session leaves no
        // phantom screen behind, and that a guest's own layout row never
        // contains a foreign screen id. Structural, not procedural.
        .filter((d) => !d.collabId || d.collabOwned)
        // The OWNER keeps a POINTER: enough to re-bind the screen after a reload
        // and on their other devices, with no geometry at all. Shipping the
        // widgets here too would create a second authority for the same screen
        // and a CAS race between two tables.
        .map((d) => (d.collabId
          ? { id: d.id, name: d.name, icon: d.icon, collabId: d.collabId, collabOwned: true, widgets: [] }
          : d))
    }))
  }
}

/** The node a live session's row carries: the screen minus the local-only tags
 *  that say which session it belongs to, and minus the zoom — a live session
 *  shares the LAYOUT, not how close each person is sitting to it. */
function collabNodeOf(d: Dashboard) {
  const { collabId: _id, collabOwned: _owned, zoom: _zoom, ...node } = d
  return node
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

/**
 * Re-apply the geometry a local gesture changed (relative to its base snapshot) on top
 * of an adopted remote blob, so the peer's concurrent edit and the user's drag BOTH
 * survive the replay of a gesture-deferred adoption. Only frames can change during a
 * gesture — the canvas rect (fx/fy/fw/fh), plus the phone-layout height and stack
 * order, which are what the small-screen gestures write instead — so that is all the
 * overlay carries; an id missing from the remote blob (the peer deleted it mid-drag)
 * is simply not restored — a delete beats a move. Mutates and returns `remote`.
 */
function overlayGestureFrames(
  remote: PersistedState,
  local: PersistedState,
  baseSnap: string | null
): PersistedState {
  if (!baseSnap) return remote
  let base: PersistedState
  try {
    base = JSON.parse(baseSnap) as PersistedState
  } catch {
    return remote
  }
  type Frame = { fx: number; fy: number; fw: number; fh: number; mobileFh?: number }
  const sameFrame = (a: Frame, b: Frame) =>
    a.fx === b.fx && a.fy === b.fy && a.fw === b.fw && a.fh === b.fh && a.mobileFh === b.mobileFh
  const frames = (s: PersistedState) => {
    const m = new Map<string, Frame>()
    for (const ws of s.workspaces ?? []) {
      for (const d of ws.dashboards ?? []) {
        for (const w of d.widgets) m.set(`w:${w.id}`, { fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh, mobileFh: w.mobileFh })
        for (const g of d.groups ?? []) m.set(`g:${g.id}`, { fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh, mobileFh: g.mobileFh })
      }
    }
    return m
  }
  // Phone stack order is per-screen, not per-box, so it rides along separately.
  const orders = (s: PersistedState) => {
    const m = new Map<string, string | undefined>()
    for (const ws of s.workspaces ?? []) {
      for (const d of ws.dashboards ?? []) m.set(d.id, d.mobileOrder ? d.mobileOrder.join('|') : undefined)
    }
    return m
  }
  const before = frames(base)
  const moved = new Map<string, Frame>()
  for (const [id, now] of frames(local)) {
    const was = before.get(id)
    if (was && !sameFrame(was, now)) moved.set(id, now)
  }
  const orderBefore = orders(base)
  const reordered = new Set<string>()
  for (const [id, now] of orders(local)) {
    if (orderBefore.has(id) && orderBefore.get(id) !== now) reordered.add(id)
  }
  if (!moved.size && !reordered.size) return remote
  const localOrder = new Map<string, string[] | undefined>()
  for (const ws of local.workspaces ?? []) {
    for (const d of ws.dashboards ?? []) localOrder.set(d.id, d.mobileOrder)
  }
  for (const ws of remote.workspaces ?? []) {
    for (const d of ws.dashboards ?? []) {
      if (reordered.has(d.id)) d.mobileOrder = localOrder.get(d.id)
      for (const w of d.widgets) {
        const f = moved.get(`w:${w.id}`)
        if (f) Object.assign(w, f)
      }
      for (const g of d.groups ?? []) {
        const f = moved.get(`g:${g.id}`)
        if (f) Object.assign(g, f)
      }
    }
  }
  return remote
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

/** Read the workspace blob from localStorage (used after importBundle on account switch). */
export function readWorkspacesFromStorage(): PersistedState {
  return load()
}

/** Cancel a pending debounced persist so a storage swap isn't overwritten. */
export function cancelWorkspacesPersist(): void {
  if (_persistTimer) {
    clearTimeout(_persistTimer)
    _persistTimer = null
  }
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
  return createDefaultState()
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

  // Per-window active workspace/screen (sessionStorage), kept out of `persisted` so it
  // never syncs and never cross-tab-adopts. Persisted once, deep, on this window only.
  const view = useState<WindowView>(WINDOW_VIEW_KEY, loadWindowView)
  if (import.meta.client && !viewPersistBound) {
    viewPersistBound = true
    // DETACHED effect scope: these once-per-app watchers are registered from
    // whichever component calls useDashboards() first, and a plain watch()
    // would die with that component's scope on unmount (navigating to a public
    // page silently killed persistence, and stale state later clobbered the
    // live workspace). A detached scope outlives every component.
    effectScope(true).run(() => {
      watch(
        view,
        (v) => {
          try { sessionStorage.setItem(WINDOW_VIEW_KEY, JSON.stringify(v)) } catch { /* storage unavailable */ }
          // Mirror the device-durable "last used" pointers too (see loadWindowView)
          // so the NEXT window/tab/PWA relaunch on this device resumes here.
          try {
            if (v.activeWorkspaceId) localStorage.setItem(LAST_ACTIVE_WORKSPACE_KEY, v.activeWorkspaceId)
            localStorage.setItem(LAST_ACTIVE_SCREEN_KEY, JSON.stringify(v.activeScreen))
          } catch { /* storage unavailable */ }
        },
        { deep: true }
      )
    })
  }

  const workspaces = computed<Workspace[]>({
    get: () => persisted.value.workspaces,
    set: (v) => {
      persisted.value.workspaces = v
    }
  })
  const activeWorkspaceId = computed<string>({
    // This window's chosen workspace, validated against the current list; a fresh window
    // (or one whose workspace another window deleted) falls back to the first.
    get: () => {
      const list = persisted.value.workspaces
      const wanted = view.value.activeWorkspaceId
      if (wanted && list.some((w) => w.id === wanted)) return wanted
      return list[0]!.id
    },
    set: (v) => {
      view.value = { ...view.value, activeWorkspaceId: v }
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

  /** This window's active screen id for a given workspace, validated against its screens
   *  (fresh/stale → first). Used by WorkspacePane to render the right screen per window. */
  function activeScreenIdFor(workspaceId: string): string {
    const ws = workspaces.value.find((w) => w.id === workspaceId)
    if (!ws?.dashboards.length) return ''
    const wanted = view.value.activeScreen[workspaceId]
    return wanted && ws.dashboards.some((d) => d.id === wanted) ? wanted : ws.dashboards[0]!.id
  }

  const activeId = computed<string>({
    get: () => activeScreenIdFor(activeWorkspace.value.id),
    set: (v) => {
      const wsId = activeWorkspace.value.id
      view.value = { ...view.value, activeScreen: { ...view.value.activeScreen, [wsId]: v } }
    }
  })

  // Live pixel size of the canvas on display, reported by that DashboardCanvas
  // only. Other mounted canvases keep a private size so they cannot seed or
  // overwrite this one.
  const canvasSize = useState('nexow-canvas-size', () => ({ w: 0, h: 0 }))

  // ---- Removed-widget recovery + undo/redo history, both extracted to focused
  // modules and wired here so the useDashboards facade is unchanged (#18/#19).
  // recycleAndArchive is used by removeWidget/clearWidgets/removeGroup; undo/redo
  // consume restoreMissingRecords to recreate records a restored layout brings back.
  // `resetUndo`/`isGesturing` are used by setActiveWorkspace + the cross-tab listener.
  const { recycleAndArchive, restoreMissingRecords } = useRecycleBin()
  // Carry a widget's rendered preview onto its fresh copies (deploy/drag) so the
  // new on-canvas row shows the same image without waiting for a re-capture.
  const { copyThumbnailTo } = useWidgetThumbnails()
  const {
    snapshot: _snapshot,
    beginGesture,
    endGesture,
    undo,
    redo,
    canUndo: _canUndo,
    canRedo: _canRedo,
    resetUndo,
    isGesturing
  } = useUndoHistory({ workspaces, activeWorkspaceId, restoreMissingRecords })

  /**
   * UNDO IS OFF ON A LIVE SHARED SCREEN.
   *
   * Undoing your own move after a collaborator moved the same box has no coherent
   * meaning against a blob CAS — you would be re-asserting a state neither of you
   * is in — and adoptBlob's resetUndo() fires on every peer edit anyway, so the
   * stack would be empty most of the time regardless. Refusing honestly beats a
   * button that silently does the wrong thing.
   *
   * Only the ACTIVE screen matters: undo on your own screens keeps working while a
   * different screen is live.
   *
   * `beginGesture` is deliberately NOT disabled. It owns `isGesturing()`, which
   * gates the layout-push hold and the parking of peer edits that arrive mid-drag
   * — the two things a shared screen needs MOST during a gesture. Only the undo
   * snapshot is skipped.
   */
  const collabActive = computed(() => {
    const ws = persisted.value.workspaces.find((w) => w.id === activeWorkspaceId.value)
    return !!ws?.dashboards.find((d) => d.id === ws.activeDashboardId)?.collabId
  })
  const snapshot: typeof _snapshot = (...args) => {
    if (collabActive.value) return
    return _snapshot(...args)
  }
  const canUndo = computed(() => !collabActive.value && _canUndo.value)
  const canRedo = computed(() => !collabActive.value && _canRedo.value)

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
      // Persist CONTENT only — the active workspace/screen pointers are per-window
      // (sessionStorage), so they must not reach localStorage (shared + synced).
      const blob = contentBlob(persisted.value)
      // The device write ALWAYS happens, gesture or not: it is synchronous, local and
      // free, and it is what a crash/kill mid-drag recovers from. (Holding it too — an
      // earlier version of this guard did — meant a gesture that never delivered its
      // `dragend` silently stopped saving the canvas entirely.)
      safeLocalSet(STORAGE_KEY, JSON.stringify(blob))
      // Signed-in cloud mode: the DIRECT push to the workspace_layouts row is the
      // durable write (localStorage above is only the warm-boot cache). No-op when
      // the sync isn't started (privacy mode / signed out).
      //
      // Held mid-gesture, and only mid-gesture: the tree is in transit frame-by-frame,
      // so pushing would (a) burn a rev bump + account-wide realtime fan-out per
      // debounce window of a multi-second drag, and (b) — when a remote adoption is
      // parked behind this very gesture — overwrite the peer's NEWER row with a tree
      // that never saw it, under a rev layoutSync has already advanced past. The
      // gesture-settled hook below re-arms the flush, so the final state always lands.
      if (!isGesturing()) queueLayoutPush(blob)
      // SECOND SINK: each live shared screen pushes its own CAS'd node to
      // screen_collab_layout, because the blob above deliberately carries only a
      // pointer for it. Same `!isGesturing()` gate, for the same two reasons — a
      // multi-second drag must not burn a rev + fan-out per debounce window, and
      // must not overwrite a peer's newer row with a tree that never saw it. The
      // gesture-settled hook re-arms this flush, so the final state always lands.
      if (!isGesturing()) {
        for (const ws of persisted.value.workspaces) {
          for (const d of ws.dashboards) {
            if (d.collabId) queueCollabPush(d.collabId, collabNodeOf(d))
          }
        }
      }
      // Other tabs adopt this via the `storage` event below; also nudge the realtime
      // cloud-push scheduler in this tab (layout doesn't ride the cross-tab channel).
      notifyLocalChange()
    }
    // DETACHED scope — same reason as the view watcher above: this is THE
    // writer for both localStorage and the cloud push scheduler; it must
    // survive the unmount of whichever component happened to register it.
    effectScope(true).run(() => {
      watch(
        persisted,
        () => {
          if (_persistTimer) clearTimeout(_persistTimer)
          _persistTimer = setTimeout(flushPersist, 200)
        },
        { deep: true }
      )
    })
    // Leaving (tab close, backgrounding) SETTLES a live gesture first, then persists.
    // Without the settle, flushPersist would hold the cloud push exactly when it is the
    // last chance to make it — a drag interrupted by closing the tab would live on in
    // localStorage and never reach the account. Settling also lands any adoption parked
    // behind that gesture, so what gets pushed is the merged tree, not a pre-merge one.
    const flushOnExit = () => {
      if (isGesturing()) endGesture()
      flushPersist()
    }
    window.addEventListener('beforeunload', flushOnExit)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushOnExit()
    })

    // ---- Remote / cross-tab adoption, gesture-safe. ----
    //
    // A blob can arrive while a drag/resize is in flight. Adopting on the spot would
    // yank the widget out from under the pointer — but DROPPING it (the old behavior)
    // was silent data destruction: layoutSync records the remote rev as seen before
    // the adopter runs, so the next local push would beat the CAS with a tree that
    // never contained the peer's change and erase it account-wide. Park the NEWEST
    // incoming blob instead and replay it when the gesture settles, overlaying the
    // frames the gesture itself moved so neither side loses.
    //
    // Compare CONTENT only: a difference in the (inert) active pointers must not force
    // a needless adopt + undo reset. Adopting incoming content leaves this window's
    // `view` untouched, so a peer's edits arrive without yanking this window to
    // another screen; the active-pointer getters re-validate against the new list.
    let pendingAdoption: PersistedState | null = null
    // Peer edits to a shared screen that landed mid-gesture, keyed by session.
    // Parked rather than applied, then replayed with this gesture's own frames
    // overlaid — see the settle hook below.
    const pendingCollabAdoption = new Map<string, Dashboard>()

    const adoptBlob = (incoming: PersistedState) => {
      if (JSON.stringify(contentBlob(incoming)) === JSON.stringify(contentBlob(persisted.value))) return
      persisted.value = incoming
      resetUndo()
    }
    const adoptOrDefer = (incoming: PersistedState) => {
      if (isGesturing()) {
        pendingAdoption = incoming
        return
      }
      pendingAdoption = null
      adoptBlob(incoming)
    }

    onGestureSettled((baseSnap) => {
      const parked = pendingAdoption
      pendingAdoption = null
      if (parked) {
        adoptBlob(overlayGestureFrames(parked, persisted.value, baseSnap))
      }
      // Peer edits to a shared screen that arrived mid-drag. Replayed through the
      // same overlay so the peer's change and this user's drag both survive: wrap
      // the one screen into a one-workspace tree, overlay the frames this gesture
      // actually moved, unwrap. An id the peer deleted is simply not restored —
      // a delete beats a move, which is overlayGestureFrames' own rule.
      for (const [sessionId, node] of pendingCollabAdoption) {
        const target = findByCollabId(sessionId)
        if (!target) continue
        const wrapped = { workspaces: [{ id: 'x', name: 'x', activeDashboardId: node.id, dashboards: [node] }] } as PersistedState
        const merged = overlayGestureFrames(wrapped, persisted.value, baseSnap)
        const screen = merged.workspaces[0]?.dashboards[0]
        if (screen) spliceDashboard(target.id, screen)
      }
      pendingCollabAdoption.clear()
      // The persist debounce may have fired (and been refused) while the gesture was
      // held — re-arm it so the settled state always reaches disk and the cloud.
      if (_persistTimer) clearTimeout(_persistTimer)
      _persistTimer = setTimeout(flushPersist, 200)
    })

    // Cross-tab: another tab wrote the workspaces blob. Without this, two tabs hold
    // divergent in-memory copies and the last one to persist silently discards the
    // other's screens/widgets. We adopt the incoming blob (last-writer-wins, the
    // same model the localStorage persistence already uses) so this tab converges
    // instead of diverging. The adopted state invalidates the local undo history.
    window.addEventListener('storage', (e) => {
      if (e.key !== STORAGE_KEY || e.newValue == null) return
      // Live cross-tab layout adoption is a Realtime-sync feature; skip while it's off
      // (the tab still keeps its own edits, just doesn't auto-adopt another tab's).
      if (!realtimeSyncEnabled()) return
      // Signed-in cloud mode: sibling tabs converge through the workspace_layouts
      // realtime channel, whose rows carry a rev (stale ones are dropped). This raw
      // storage event has NO recency information — a tab stuck holding an old tree
      // (a gesture whose dragend never fired keeps rewriting the mirror on every
      // persist tick) would force every sibling onto that old tree, and the siblings
      // would then push it cloud-ward under fresh revs: deleted widgets resurrected
      // account-wide, tab-vs-tab layout ping-pong. Only the rev-guarded channel may
      // adopt here; the storage path remains for privacy mode / signed-out tabs,
      // where no cloud channel exists.
      if (isLayoutSyncActive()) return
      try {
        adoptOrDefer(normalize(JSON.parse(e.newValue)))
      } catch {
        /* ignore an unreadable cross-tab payload */
      }
    })

    // Cloud mode: the replicator applies REMOTE layout changes (another device, or a
    // sibling tab converging through its own realtime feed) via this same adoption
    // path — content-compare + gesture deferral, in place, no reload. The blob arrives
    // assembled from the doc cache, so it is cloned before entering the reactive
    // tree: canvas mutations must never write into the cache behind the outbox.
    registerWorkspacesAdopter((blob) => {
      try {
        adoptOrDefer(normalize(structuredClone(blob) as PersistedState))
      } catch {
        /* ignore an unreadable remote payload */
      }
    })

    // A LIVE SHARED SCREEN arrives on its own channel and replaces ONE dashboard
    // node — a splice, not the root-replacing adoptBlob, because the rest of the
    // tree belongs to this account and has nothing to do with the session.
    //
    // Deliberately does NOT resetUndo(): adoptBlob does, and firing that on every
    // peer edit would make undo useless on every OTHER screen too. (Undo on the
    // shared screen itself is disabled — see `snapshot`.)
    registerCollabAdopter((sessionId, node) => {
      const target = findByCollabId(sessionId)
      if (!target) return
      const next = {
        ...(structuredClone(node) as CollabScreenNode),
        // The local id and tags are OURS: the projection carries the owner's
        // screen id, and overwriting a guest's would orphan the node in their
        // own tree.
        id: target.id,
        collabId: sessionId,
        ...(target.collabOwned ? { collabOwned: true } : {}),
        // Ours too, and for the same reason: the projection carries no zoom, so
        // adopting one would reset a guest's view on every peer edit.
        ...(target.zoom === undefined ? {} : { zoom: target.zoom })
      } as Dashboard
      if (JSON.stringify(collabNodeOf(target)) === JSON.stringify(node)) return
      if (isGesturing()) {
        pendingCollabAdoption.set(sessionId, next)
        return
      }
      spliceDashboard(target.id, next)
    })
  }

  /** The screen bound to a live session, if this tree holds one. */
  function findByCollabId(sessionId: string): Dashboard | undefined {
    for (const ws of persisted.value.workspaces) {
      for (const d of ws.dashboards) if (d.collabId === sessionId) return d
    }
    return undefined
  }

  /** Replace one dashboard node in place, preserving its position in the tree. */
  function spliceDashboard(dashboardId: string, next: Dashboard): void {
    for (const ws of persisted.value.workspaces) {
      const i = ws.dashboards.findIndex((d) => d.id === dashboardId)
      if (i >= 0) {
        ws.dashboards[i] = next
        return
      }
    }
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

  /**
   * Place a NEW box on screen `d` as that screen is SEEN at its canvas zoom.
   *
   * Fractions are relative to the unzoomed viewport (canvas zoom is a view
   * transform), so every slot search used to look only at the 100% area: at 50%
   * that is the top-left quarter of what is on screen — a zoomed-out board that
   * looks half empty would still split a widget to "make room" — and at 200% it
   * reaches past the screen's edges. `place` runs in the zoomed space instead
   * (bounds ÷ zoom, existing boxes × zoom, `toView` for any other fraction it is
   * handed, e.g. an anchor) and its result is mapped back. A content-pixel point
   * (a drop, a paste) needs no conversion: it is already in that space.
   *
   * A full board makes room by halving its largest box IN PLACE (splitLargest);
   * that write lands on the zoomed copy, so it is carried back to the original.
   */
  function placeOnScreen(
    d: Dashboard,
    place: (items: FracGeom[], b: Bounds, toView: (g: FracGeom) => FracGeom) => FracGeom
  ): FracGeom {
    const b = bounds()
    const items = occupancy(d)
    const z = clampCanvasZoom(d.zoom)
    if (z === 1) return place(items, b, (g) => g)
    const toView = (g: FracGeom): FracGeom => ({ fx: g.fx * z, fy: g.fy * z, fw: g.fw * z, fh: g.fh * z })
    const zoomed = items.map(toView)
    const geom = place(zoomed, { w: b.w / z, h: b.h / z }, toView)
    zoomed.forEach((v, i) => {
      const it = items[i]!
      const was = toView(it)
      if (v.fx !== was.fx || v.fy !== was.fy || v.fw !== was.fw || v.fh !== was.fh) {
        Object.assign(it, { fx: v.fx / z, fy: v.fy / z, fw: v.fw / z, fh: v.fh / z })
      }
    })
    return { fx: geom.fx / z, fy: geom.fy / z, fw: geom.fw / z, fh: geom.fh / z }
  }

  // Appearance → Minimum widget width (drives the small-screen reflow).
  const appearancePrefs = useAppearancePrefs()

  /** With a minimum widget width configured, the MIN_PX fallback slot (140px
   *  wide) would itself violate that minimum and flip the canvas straight into
   *  the flex-wrap reflow, where it renders as a ~100px sliver — the "tiny
   *  widget at the top" trap on phones. Placement skips that fallback and
   *  splits the largest widget instead (see nextSlotGeometry's avoidTiny).
   *  A phone is always reflowing whatever the pref says, so it falls into the
   *  same trap with the pref off — hence the device check alongside it. */
  function avoidTinySlot(): boolean {
    return (MIN_WIDGET_WIDTHS[appearancePrefs.value.minWidgetWidth] ?? 0) > MIN_PX.w || isPhoneViewport()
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
      resetUndo()
    }
  }

  /** Re-read layout state from storage after an account switch (no page reload). */
  function reloadFromStorage() {
    cancelWorkspacesPersist()
    persisted.value = readWorkspacesFromStorage()
    // A new account's workspace ids don't match this window's remembered view → reset it
    // so the getters fall back to the fresh account's first workspace/screen.
    view.value = { activeWorkspaceId: null, activeScreen: {} }
    resetUndo()
    canvasSize.value = { w: 0, h: 0 }
    highlightWidgetId.value = null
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
    // Capture "was this the active workspace" BEFORE the splice: activeWorkspaceId is a
    // validated getter that stops returning `id` the moment it leaves the list.
    const wasActive = activeWorkspaceId.value === id
    workspaces.value.splice(idx, 1)
    if (wasActive) {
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
    // Search every workspace, not just the active one — the widgets panel's
    // On-canvas tree renames screens across all of them.
    const d = workspaces.value.flatMap((ws) => ws.dashboards).find((d) => d.id === id)
    if (!d) return
    const trimmed = name.trim() || d.name
    if (trimmed === d.name) return
    snapshot()
    d.name = trimmed
  }

  /** Update a screen's name and/or tab icon. A blank name keeps the old one;
   *  passing `icon` (including undefined) replaces the override, undefined clears
   *  it back to the auto-derived initial. Mirrors updateWorkspace. */
  function updateDashboard(id: string, patch: { name?: string; icon?: string }) {
    const d = workspaces.value.flatMap((ws) => ws.dashboards).find((row) => row.id === id)
    if (!d) return
    const nextName = patch.name !== undefined && patch.name.trim() ? patch.name.trim() : d.name
    const nextIcon = 'icon' in patch ? patch.icon?.trim() || undefined : d.icon
    if (nextName === d.name && nextIcon === d.icon) return
    snapshot()
    d.name = nextName
    d.icon = nextIcon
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
   * splitting the largest widget in half — so adding never fails. An optional
   * size preset (Copilot) aims for a content-shaped slot instead of the default.
   *
   * Returns the new widget's id, or null when the board refused it (missing or
   * locked). Callers that only care whether it worked can still treat this as a
   * boolean — null is falsy — but having the id lets a caller address the box it
   * just made (onboarding seeds its composer draft; see useOnboardingStarter).
   */
  function addWidget(dashboardId?: string, opts?: { size?: SizePreset }): string | null {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return null
    snapshot()
    const title = defaultWidgetTitle(d)
    const geom = placeOnScreen(d, (items, b) => opts?.size
      ? presetSlotGeometry(items, b, opts.size, { avoidTiny: avoidTinySlot() })
      : nextSlotGeometry(items, b, { avoidTiny: avoidTinySlot() }))
    const id = uid()
    d.widgets.push({ id, title, ...geom })
    // A new box materializes onto the canvas rather than blinking into it.
    markArriving(id)
    return id
  }

  /**
   * Apply a declarative layout (fractions of the canvas) to several free widgets
   * at once — one undo step, no cascade. Group members are skipped (their
   * fractions are group-relative). Sizes are clamped to the widget minimum and,
   * unless the matching scroll axis is enabled, positions are clamped to the
   * viewport. Returns how many widgets were actually moved.
   *
   * `gapless` (what the Copilot passes) treats the requested fractions as INTENT
   * rather than as final pixels: the reading order and the relative shapes are
   * taken from them, and the whole screen — including boxes the caller never
   * mentioned — is then re-tiled edge to edge by the same justified-rows engine
   * the toolbar's Arrange tool uses. A generated dashboard therefore can never
   * land with holes between the cards or one widget on top of another, however
   * approximate the numbers a model produced were. Off by default, because a
   * caller placing exact rects (a restore, a test fixture) means them literally.
   */
  function arrangeWidgets(
    items: { id: string; fx: number; fy: number; fw: number; fh: number }[],
    dashboardId?: string,
    opts?: { gapless?: boolean }
  ): number {
    const d = getDashboard(dashboardId)
    if (!d || d.locked || !items.length) return 0
    const b = bounds()
    const minW = MIN_PX.w / b.w
    const minH = MIN_PX.h / b.h
    const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)
    const targets = items
      .map((it) => ({ it, w: d.widgets.find((w) => w.id === it.id && !w.groupId) }))
      // A window is outside the tiling: a compose must not yank it into a slot.
      .filter((t): t is { it: (typeof items)[number]; w: Widget } => !!t.w && !t.w.floating)
    if (!targets.length) return 0
    snapshot()
    for (const { it, w } of targets) {
      const fw = clamp(it.fw, minW, 1)
      const fh = clamp(it.fh, minH, 1)
      w.fw = fw
      w.fh = fh
      w.fx = canvasScrollEnabled(d.allowXScroll) ? Math.max(it.fx, 0) : clamp(it.fx, 0, 1 - fw)
      w.fy = canvasScrollEnabled(d.allowYScroll) ? Math.max(it.fy, 0) : clamp(it.fy, 0, 1 - fh)
    }
    // Re-tile from the intent just written. `snapshot: false` keeps the whole
    // arrangement a single undo step.
    if (opts?.gapless) applyAutoLayout('auto', d.id, { single: true, snapshot: false })
    return targets.length
  }

  /**
   * Tidy a screen into a gapless, full-bleed composition — the Copilot's
   * "compose the dashboard" step, run after it adds a widget so the canvas is
   * always a designed layout instead of a pile of preset slots.
   *
   * Unlike the toolbar tool this also fills a screen holding a SINGLE box, which
   * is the difference between one generated widget floating in a card-sized slot
   * and one generated widget that owns the screen.
   *
   * And unlike the toolbar tool it REFUSES a screen the user arranged by hand:
   * an automatic tidy is a helpful default on a screen nobody has composed, and
   * vandalism on one somebody did. `skipped` says which happened, so the Copilot
   * can tell the user their layout was left alone rather than silently adding a
   * widget into a gap. `force` is the explicit ask ("arrange my dashboard").
   */
  function tidyLayout(
    dashboardId?: string,
    opts?: { style?: LayoutStyle, force?: boolean }
  ): { moved: number, skipped: boolean } {
    const d = getDashboard(dashboardId)
    if (d?.handArranged && !opts?.force) return { moved: 0, skipped: true }
    return { moved: applyAutoLayout(opts?.style ?? 'auto', dashboardId, { single: true }), skipped: false }
  }

  /**
   * The toolbar's layout tool: re-arrange the whole screen into a balanced,
   * gapless composition. Every top-level box (free widget, group, or board
   * element — images, videos, notes, shapes…) is re-ordered in reading order
   * and re-sized to fill the canvas edge to edge; group members follow their
   * box for free (their fractions are group-relative). Individually locked
   * boxes stay exactly where they are and the rest are packed around them.
   * One undo step, no cascade. Returns how many boxes actually moved.
   */
  function applyAutoLayout(
    style: LayoutStyle = 'auto',
    dashboardId?: string,
    opts?: { single?: boolean; snapshot?: boolean }
  ): number {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return 0
    const free = d.widgets.filter((w) => !w.groupId)
    const groups = d.groups ?? []
    const board = d.boardElements ?? []
    const boxes: LayoutBox[] = [
      // A tiled widget is pinned like a locked one: it's an app-icon square, and
      // the arranger would inflate it to MIN_PX like any other box, quietly
      // undoing the collapse. It still acts as an obstacle, so nothing lands
      // on top of it.
      // Windows overlay the composition; they are neither moved nor obstacles,
      // so the tiles underneath still meet edge to edge.
      ...free.filter((w) => !w.floating).map((w) => ({ id: w.id, fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh, locked: w.locked || w.tiled, hidden: w.hidden })),
      ...groups.map((g) => ({ id: g.id, fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh, locked: g.locked })),
      ...board.map((e) => ({ id: e.id, fx: e.fx, fy: e.fy, fw: e.fw, fh: e.fh, locked: e.locked }))
    ]
    // The toolbar tool refuses a one-box screen (arranging it would just inflate a
    // single card the user sized by hand). The Copilot's tidy WANTS that: a screen
    // whose only widget it just generated should be filled by it, not framed by gaps.
    if (boxes.length < (opts?.single ? 1 : 2)) return 0

    const byId = new Map<string, Widget | Group | BoardElement>()
    for (const w of free) byId.set(w.id, w)
    for (const g of groups) byId.set(g.id, g)
    for (const e of board) byId.set(e.id, e)

    const same = (a: FracGeom, p: FracGeom) =>
      Math.abs(a.fx - p.fx) < 1e-4 && Math.abs(a.fy - p.fy) < 1e-4
      && Math.abs(a.fw - p.fw) < 1e-4 && Math.abs(a.fh - p.fh) < 1e-4

    // Composed into the canvas the screen SHOWS at its zoom — at 50% that runs to
    // twice the unzoomed viewport, at 200% to half of it — so the arrangement meets
    // all four corners the user is looking at, not the 100% frame.
    const moved = autoLayout(boxes, bounds(), style, zoomFrame(clampCanvasZoom(d.zoom))).filter((p) => {
      const target = byId.get(p.id)
      return !!target && !same(target, p)
    })
    // Composing the screen hands the layout back: whatever the user had arranged
    // by hand is gone now, so automatic tidies are welcome again until they move
    // something themselves. This is the ONLY way to clear the flag, which makes
    // "Arrange layout" (or asking the Copilot to arrange) the discoverable reset.
    // Cleared BEFORE the no-op bail: a screen that already matches the composition
    // is composed, whether or not this call had to move anything to prove it.
    d.handArranged = false
    if (!moved.length) return 0

    if (opts?.snapshot !== false) snapshot()
    for (const p of moved) {
      Object.assign(byId.get(p.id)!, { fx: p.fx, fy: p.fy, fw: p.fw, fh: p.fh })
    }
    // Tell the canvas these boxes are gliding to a composed position, so they can
    // be painted as a choreographed arrangement rather than a silent jump.
    markArranging(moved.map((p) => p.id))
    return moved.length
  }

  /**
   * Trade the canvas rects of two top-level boxes (free widget or group) — the
   * reflow (small-screen) arrange gesture: dropping box A onto box B swaps their
   * spots in the flow order AND in the free-canvas layout. Swapping whole rects
   * (position + size) can never create an overlap, so a phone rearrangement
   * always lands as a valid desktop layout. Individually locked boxes refuse.
   */
  function swapBoxes(dashboardId: string, aId: string, bId: string) {
    if (aId === bId) return
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const find = (id: string): Widget | Group | undefined =>
      d.widgets.find((w) => w.id === id && !w.groupId) ?? (d.groups ?? []).find((g) => g.id === id)
    const a = find(aId)
    const b = find(bId)
    if (!a || !b || a.locked || b.locked) return
    // A window isn't a tile to trade places with — the drop that would have
    // swapped is refused by the gesture, and this is the same refusal.
    if ((a as Widget).floating || (b as Widget).floating) return
    snapshot()
    d.handArranged = true
    const tmp = { fx: a.fx, fy: a.fy, fw: a.fw, fh: a.fh }
    Object.assign(a, { fx: b.fx, fy: b.fy, fw: b.fw, fh: b.fh })
    Object.assign(b, tmp)
  }

  /**
   * Settle the free canvas after a drag drop: `boxId` KEEPS the spot the user
   * released it on, and every box it landed on top of is shoved out of the way,
   * the push cascading outward (see makeRoom).
   *
   * This is the other half of what makes the canvas drag free. The gesture itself
   * stopped treating neighbours as walls — you can carry a widget straight across
   * the screen — which means a drop routinely lands on occupied ground; this is
   * where that overlap is resolved, once, on release. Individually locked boxes
   * are pinned: a lock means "nothing rearranges this", including someone else's
   * drop. When the canvas is too packed to shove (or the only escape route is
   * through a locked box), only the dropped box moves, to the nearest free spot.
   *
   * `prefer` is the axis the drop travelled along, so a widget pushed sideways
   * pushes its row-mates sideways rather than dropping one out of the row to save
   * a handful of pixels.
   *
   * Windows are not part of this pass. Dropping one is a no-op here (it keeps
   * the overlap), and dropping a tile on top of one does not shove the window
   * or treat it as occupied ground.
   */
  function makeRoomFor(
    dashboardId: string,
    boxId: string,
    prefer: 'x' | 'y' | null = null,
    opts?: { snapshot?: boolean }
  ) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const windows = windowIds(d)
    // The dropped box is a window: the overlap is the point, so nothing moves.
    if (windows.has(boxId)) return
    const b = bounds()
    if (!b.w || !b.h) return
    const screen = resizeScreenBounds(b, { allowX: canvasScrollEnabled(d.allowXScroll), allowY: canvasScrollEnabled(d.allowYScroll) })
    const before = topLevelGeom(d)
      .filter((it) => !windows.has(it.id))
      .map((it) => ({
        id: it.id,
        x: it.fx * b.w,
        y: it.fy * b.h,
        w: it.fw * b.w,
        h: it.fh * b.h
      }))
    const groups = d.groups ?? []
    const immovable = [
      ...d.widgets.filter((w) => !w.groupId && w.locked),
      ...groups.filter((g) => g.locked)
    ].map((x) => x.id)

    let result = makeRoom(before, boxId, screen, { merge: BORDER_MERGE_PX, immovable, prefer })
    if (!result) {
      const slid = nearestFreeRect(before, boxId, screen, { merge: BORDER_MERGE_PX })
      // Nowhere on the canvas fits it: leave the drop as it landed rather than
      // yanking the widget somewhere the user didn't aim.
      if (!slid) return
      result = new Map([[boxId, slid]])
    }

    const origin = new Map(before.map((r) => [r.id, r]))
    const moved: string[] = []
    for (const [id, r] of result) {
      const was = origin.get(id)
      if (!was || (Math.abs(was.x - r.x) < 0.5 && Math.abs(was.y - r.y) < 0.5)) continue
      const frac = { fx: r.x / b.w, fy: r.y / b.h }
      const w = d.widgets.find((x) => x.id === id && !x.groupId)
      if (w) {
        Object.assign(w, frac)
        moved.push(id)
        continue
      }
      const g = groups.find((x) => x.id === id)
      if (g) {
        Object.assign(g, frac)
        moved.push(id)
      }
    }
    if (!moved.length) return
    // No-op inside the drag gesture that called this (it already snapshotted);
    // a programmatic caller still gets its own undo entry. `snapshot: false`
    // folds the shove into a caller that already snapshotted (leaving window mode).
    if (opts?.snapshot !== false) snapshot()
    d.handArranged = true
    // The dropped box was placed by hand — only the boxes it displaced should
    // read as "the screen rearranging itself" around it.
    markArranging(moved.filter((id) => id !== boxId))
  }

  /** Every box that takes a slot in the phone stack — free widgets, groups, and
   *  the board elements that carry content (photos, videos, notes; see
   *  boardElementHasContent) — in current stack order. Annotations belong in this
   *  list even though nothing drags them there: leave them out and the first swap
   *  writes a mobileOrder without them, which sends every photo on the screen to
   *  the bottom of the stack. */
  function mobileStack(d: Dashboard): string[] {
    const items = [
      ...d.widgets.filter((w) => !w.groupId).map((w) => ({ id: w.id, fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh })),
      ...(d.groups ?? []).map((g) => ({ id: g.id, fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh })),
      ...(d.boardElements ?? [])
        .filter(boardElementHasContent)
        .map((el) => ({ id: el.id, fx: el.fx, fy: el.fy, fw: el.fw, fh: el.fh }))
    ]
    return orderFlowItems(items, d.mobileOrder).map((it) => it.id)
  }

  /**
   * The phone twin of {@link swapBoxes}: trade two boxes' slots in the SMALL-SCREEN
   * stack only. Where swapBoxes rewrites canvas rects (and so changes what a
   * desktop shows), this writes nothing but `mobileOrder` — so a rearrangement
   * made on a phone survives, is visible on that phone, and leaves the desktop
   * layout its author designed completely untouched. Locked screens and locked
   * boxes refuse, exactly like the free-canvas gestures.
   */
  function swapMobileOrder(dashboardId: string, aId: string, bId: string) {
    if (aId === bId) return
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    // A stacked board element is a swap partner like any other box — on a phone
    // it is just another card in the column, so dropping a widget on it has to
    // trade slots rather than quietly do nothing.
    const find = (id: string): Widget | Group | BoardElement | undefined =>
      d.widgets.find((w) => w.id === id && !w.groupId)
      ?? (d.groups ?? []).find((g) => g.id === id)
      ?? (d.boardElements ?? []).find((el) => el.id === id && boardElementHasContent(el))
    const a = find(aId)
    const b = find(bId)
    if (!a || !b || a.locked || b.locked) return
    const stack = mobileStack(d)
    const ia = stack.indexOf(aId)
    const ib = stack.indexOf(bId)
    if (ia < 0 || ib < 0) return
    snapshot()
    stack[ia] = bId
    stack[ib] = aId
    d.mobileOrder = stack
  }

  /**
   * Commit a phone-side height for a canvas-level box (see Widget.mobileFh).
   * `null` clears the override so the box follows its canvas fraction again.
   */
  function setMobileHeight(dashboardId: string, boxId: string, fh: number | null) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const box: Widget | Group | undefined =
      d.widgets.find((w) => w.id === boxId && !w.groupId) ?? (d.groups ?? []).find((g) => g.id === boxId)
    if (!box || box.locked) return
    snapshot()
    if (fh === null || !(fh > 0)) delete box.mobileFh
    else box.mobileFh = fh
  }

  async function addImageWidget(
    input: { url: string; title?: string; at?: { x: number; y: number } },
    dashboardId?: string
  ): Promise<boolean> {
    const d = getDashboard(dashboardId)
    if (!d || d.locked || !input.url.trim()) return false
    snapshot()
    const title = imageWidgetTitle(input.title)
    const widgetId = uid()
    const version: WidgetVersion = {
      id: uid(),
      prompt: `Dropped image: ${title}`,
      code: imageWidgetCode({ url: input.url, title }),
      createdAt: Date.now()
    }
    await createWidgetRecord(widgetId, [version], version.id)
    const geom = placeOnScreen(d, (items, b) =>
      input.at ? dropGeometry(input.at, b) : nextSlotGeometry(items, b, { avoidTiny: avoidTinySlot() }))
    d.widgets.push({ id: widgetId, title, ...geom })
    return true
  }

  /**
   * Drop a File widget on the canvas: one uploaded file (its bytes already stored — see
   * ~/widgets/assetStore) shown by the host's file viewer. Shaped like addImageWidget, one
   * snapshot so one undo removes it. The tree comes from ~/files/fileWidgetTree.
   */
  async function addFileWidget(
    input: {
      tree: { code: string; files: WidgetFile[]; title: string; prompt: string }
      at?: { x: number; y: number }
      /** Starting size in canvas pixels (~/files/fileWidgetTree fileWidgetSize). */
      size?: { w: number; h: number }
    },
    dashboardId?: string
  ): Promise<boolean> {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return false
    snapshot()
    const widgetId = uid()
    const version: WidgetVersion = {
      id: uid(),
      prompt: input.tree.prompt,
      ...commitFields({ code: input.tree.code, files: input.tree.files }),
      createdAt: Date.now()
    }
    await createWidgetRecord(widgetId, [version], version.id)
    const geom = placeOnScreen(d, (items, b) =>
      input.at ? dropGeometry(input.at, b, input.size) : nextSlotGeometry(items, b, { avoidTiny: avoidTinySlot() }))
    d.widgets.push({ id: widgetId, title: input.tree.title, ...geom })
    return true
  }

  /** Canvas-space rect of the widget a link was clicked in, for placing its child
   *  next to it. A GROUP MEMBER's fractions are relative to the group's content
   *  area, not the canvas, so the group's own rect is the right anchor — using the
   *  member's would place the new box somewhere unrelated. */
  function canvasAnchorFor(d: Dashboard, widgetId: string): FracGeom | null {
    const w = d.widgets.find((x) => x.id === widgetId)
    if (!w) return null
    if (w.groupId) {
      const g = (d.groups ?? []).find((x) => x.id === w.groupId)
      return g ? { fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh } : null
    }
    return { fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh }
  }

  /**
   * Drop a website widget on the canvas — a link inside another widget, or in a
   * copilot answer, was clicked (see useSiteLaunch).
   *
   * Always the ordinary web-embed starter, the same module the "Insert web page"
   * dialog writes. A site that refuses to be framed is NOT a special payload: the
   * embed runtime's blocked panel is what offers the server-rendered preview and
   * the remote browser, and a widget that never calls ctx.embed.web can't reach
   * either of them.
   *
   * Modelled on addImageWidget rather than composed from addWidget +
   * applyStarterCode, because those snapshot separately: one click would cost the
   * user TWO undo presses. Placed beside `near` when there is room, since the new
   * widget is semantically that widget's child. Deliberately does NOT markArriving
   * — the launcher hides the box and reveals it when the flyer lands.
   *
   * A full canvas is never a refusal: a screen with a scroll axis enabled grows
   * its content layer to take the new box, and one with both axes off makes room
   * the way every other placement does — by halving its largest widget. Landing
   * the site is what the click asked for, and undo is one press away either way.
   *
   * Returns the new widget's id, or null when the dashboard is locked or missing.
   */
  async function addSiteWidget(
    input: { url: string; title?: string; near?: string },
    dashboardId?: string
  ): Promise<string | null> {
    const d = getDashboard(dashboardId)
    if (!d || d.locked || !input.url.trim()) return null

    // Snapshot BEFORE placement: adjacentSlotGeometry may halve the largest
    // widget in place when the canvas is full and cannot scroll. Capturing
    // after that would make one undo drop the new site and leave the neighbor
    // permanently half-sized.
    snapshot()
    const anchor = input.near ? canvasAnchorFor(d, input.near) : null
    // 'phone', not 'tall': a website is a page, and the web that a page is
    // designed for is a handset — the mobile layout is the one that fits a box
    // this size, and the shape says "this is a site" at a glance on the canvas.
    const geom = placeOnScreen(d, (items, b, toView) => adjacentSlotGeometry(anchor && toView(anchor), items, b, 'phone', {
      avoidTiny: avoidTinySlot(),
      // Where the room comes from on a full canvas: a scrollable screen just gets
      // taller (or wider) and nothing already placed is touched.
      grow: { x: canvasScrollEnabled(d.allowXScroll), y: canvasScrollEnabled(d.allowYScroll) }
    }))
    const title = (input.title ?? '').trim() || embedWidgetTitle(input.url)
    const widgetId = uid()
    const version: WidgetVersion = {
      id: uid(),
      prompt: `Opened link: ${input.url}`,
      code: embedWidgetCode({ url: input.url, title }),
      createdAt: Date.now()
    }
    await createWidgetRecord(widgetId, [version], version.id)
    d.widgets.push({ id: widgetId, title, ...geom })

    // On a phone the canvas reflows into a vertical stack ordered by mobileOrder,
    // and anything missing from it falls in at the BOTTOM — potentially thousands
    // of pixels below the link that was just tapped. Slot the child in right after
    // its parent instead. Only meaningful once an order exists (the user has
    // rearranged); otherwise reading order already puts it near the source.
    if (input.near && d.mobileOrder?.length) {
      const at = d.mobileOrder.indexOf(input.near)
      if (at >= 0) d.mobileOrder = [...d.mobileOrder.slice(0, at + 1), widgetId, ...d.mobileOrder.slice(at + 1)]
    }

    return widgetId
  }

  /**
   * Give an EMPTY widget already on the canvas its first version straight from a
   * pre-built code module — no AI turn, no new widget: the empty-hero's photo /
   * camera / embed tiles (EmptyHero.vue) use this so their widget id and geometry
   * stay the one already placed, unlike addImageWidget which always drops a fresh
   * widget. Mirrors addImageWidget/createScreenWithWidgets' "record written
   * directly" pattern. Returns false when the dashboard is locked, the widget
   * can't be found, or it already has a version (never clobber a widget mid-build).
   */
  async function applyStarterCode(
    widgetId: string,
    /** `files` carries a multi-file source across (the Library tile can hand over a widget
     *  the agent had split); without it the copy is index.js alone and fails on its first
     *  relative import. Absent for the single-file starters, which stay exactly as they were. */
    input: { code: string; prompt: string; title?: string; files?: WidgetFile[] },
    dashboardId?: string
  ): Promise<boolean> {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return false
    const w = d.widgets.find((widget) => widget.id === widgetId)
    if (!w) return false
    const existing = await getWidgetRecord(widgetId)
    if (existing?.versions.length) return false
    snapshot()
    const version: WidgetVersion = {
      id: uid(),
      prompt: input.prompt,
      ...commitFields({ code: input.code, files: input.files }),
      createdAt: Date.now()
    }
    await createWidgetRecord(widgetId, [version], version.id)
    if (input.title) w.title = input.title
    return true
  }

  /**
   * Give an EMPTY widget already on the canvas a published install — the community
   * gallery uses this so "browse, then use" fills the box the hero is sitting in
   * instead of dropping a second widget beside it. Same guards as applyStarterCode.
   * The versions, lineage and origin are the install's own (already stamped by the
   * caller); this only places them.
   */
  async function applyInstalledWidget(
    widgetId: string,
    input: {
      title: string
      versions: WidgetVersion[]
      activeVersionId: string | null
      meta?: WidgetMeta
      lineage?: WidgetLineage
      ancestry?: PublicCommit[]
      origin?: AssetOrigin
      api?: WidgetApiSpec
      chat?: WidgetChatMessage[]
    },
    dashboardId?: string
  ): Promise<boolean> {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return false
    const w = d.widgets.find((widget) => widget.id === widgetId)
    if (!w) return false
    if (!input.versions.length) return false
    const existing = await getWidgetRecord(widgetId)
    if (existing?.versions.length) return false
    snapshot()
    await createWidgetRecord(
      widgetId,
      input.versions,
      input.activeVersionId,
      input.meta,
      input.lineage,
      input.ancestry,
      input.origin,
      input.api
    )
    if (input.chat?.length) await setWidgetChat(widgetId, input.chat)
    if (input.title) w.title = input.title
    return true
  }

  /**
   * Drop a whiteboard board element (text, sticky note, shape, line…) on the
   * screen. NOT a widget: it joins the screen's annotation layer, overlaps
   * freely (no collision) and paints under or above the widget boxes. Centred
   * on `at` when given, else on the canvas centre. Returns the new id.
   */
  function addBoardElement(
    input: { kind: BoardElementKind; at?: { x: number; y: number }; src?: string },
    dashboardId?: string
  ): string | null {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return null
    snapshot()
    const size = BOARD_ELEMENT_SIZES[input.kind]
    // No point given: the middle of the canvas as the screen shows it.
    const geom = placeOnScreen(d, (_items, b) => dropGeometry(input.at ?? { x: b.w / 2, y: b.h / 2 }, b, size))
    const el: BoardElement = {
      id: uid(),
      ...boardElementDefaults(input.kind),
      ...geom,
      ...(input.src ? { src: input.src } : {})
    }
    ;(d.boardElements ??= []).push(el)
    return el.id
  }

  /**
   * Patch a board element. Gesture-driven geometry writes pass
   * `withSnapshot: false` (the drag start already snapshotted via beginGesture)
   * so undo lands on whole gestures, not per-frame steps; likewise per-keystroke
   * content edits, so typing doesn't flood the undo stack.
   */
  function updateBoardElement(
    dashboardId: string,
    elementId: string,
    patch: Partial<Omit<BoardElement, 'id' | 'kind'>>,
    opts: { withSnapshot?: boolean } = {}
  ) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const el = (d.boardElements ?? []).find((e) => e.id === elementId)
    if (!el || (el.locked && patch.locked === undefined)) return
    if (opts.withSnapshot !== false) snapshot()
    Object.assign(el, patch)
  }

  function removeBoardElement(dashboardId: string, elementId: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const list = d.boardElements ?? []
    const idx = list.findIndex((e) => e.id === elementId)
    if (idx === -1 || list[idx]!.locked) return
    snapshot()
    list.splice(idx, 1)
  }

  // The saved-group library: archive a group's config on close, before its member
  // widget records are deleted. (Widget archiving + the recycle bin — recycleAndArchive
  // / restoreMissingRecords — live in useRecycleBin, wired above.)
  const { archiveGroup: archiveGroupToLibrary } = useGroupLibrary()

  /** The screen a widget sits on, or null when no screen holds it. */
  function dashboardIdOf(widgetId: string): string | null {
    for (const d of dashboards.value) {
      if (d.widgets.some((w) => w.id === widgetId)) return d.id
    }
    return null
  }

  /**
   * Remove a widget from its screen. By default its record is archived to the
   * Library (closing useful work is non-destructive); `archive: false` deletes
   * the record instead — for a starter module whose resource is gone (a deleted
   * phone), which has nothing to come back to.
   */
  function removeWidget(dashboardId: string, widgetId: string, opts: { archive?: boolean } = {}) {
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
    if (import.meta.client && removed) {
      if (opts.archive === false) void deleteUnlessInstalled(widgetId)
      else void recycleAndArchive(removed)
    }
  }

  /** An installed app points at its record, so even a delete that skips the archive spares it. */
  async function deleteUnlessInstalled(widgetId: string): Promise<void> {
    let installed = false
    try {
      installed = !!(await getWidgetRecord(widgetId))?.pwa
    } catch {
      /* An unreadable record is deleted as it always was. */
    }
    if (!installed) await deleteWidgetRecord(widgetId)
  }

  /**
   * The conversation THIS user already has for a widget lineage, if any.
   *
   * The library is per-account and local, so everything in it is the holder's own
   * work — which is what makes this safe: it can only ever return a thread the user
   * typed themselves. Matching is by lineage id, the one identity that survives the
   * publish → install round trip (widget ids and version ids are both re-minted).
   *
   * Returns undefined for a widget with no lineage, and for one whose archive holds
   * no thread — the common case for someone else's widget, which never had one here.
   */
  async function ownChatForLineage(lineage?: WidgetLineage): Promise<WidgetChatMessage[] | undefined> {
    if (!import.meta.client || !lineage?.id) return undefined
    try {
      const entries = await getLibrary()
      // Newest archive wins: it is the furthest the conversation got.
      const match = entries
        .filter((e) => e.lineage?.id === lineage.id && e.chat?.length)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      return match?.chat
    } catch {
      // A library read failing must never block an install — the widget still works,
      // it just arrives without the thread.
      return undefined
    }
  }

  /**
   * Place a fresh copy on the active screen. Writes the cloned record FIRST
   * (WidgetBox reads its code on mount), then drops it at `at` or the next slot.
   */
  async function placeCopy(
    title: string,
    versions: WidgetVersion[],
    activeVersionId: string | null,
    at?: { x: number; y: number },
    fromThumbId?: string,
    /** Restore this conversation onto the new widget. For the owner's own archive
     *  coming back (a resumed draft, or a library entry redeployed), and for the one
     *  case where someone else's thread may travel: a widget whose author explicitly
     *  chose to publish the conversation with it. Never inferred — createWidgetRecord
     *  still drops chat, and a payload without `scope.chat` carries none. */
    resumeChat?: WidgetChatMessage[],
    /** Discovery metadata describing the copied code (carried, unlike the chat). */
    meta?: WidgetMeta,
    /** The source's identity — a copy is the same widget somewhere else, so it keeps
     *  the lineage even though this instance's id is freshly minted. */
    lineage?: WidgetLineage,
    /** Commits that predate this copy (metadata only — see ~/widgets/history). */
    ancestry?: PublicCommit[],
    /** Provenance of the copied code (marketplace install / feed import) — carried on
     *  the live record so a later archive + republish keeps the lineage. */
    origin?: AssetOrigin,
    /** The source's declared API, carried onto the copy as a DRAFT (see
     *  WidgetRecord.api). A copy is the same widget somewhere else, so it arrives
     *  with the spec its author wrote — publishing it is the holder's own act. */
    api?: WidgetApiSpec,
    /** The picture its owner chose. A copy still looks like the widget it came from. */
    icon?: WidgetIconSpec
  ): Promise<string | undefined> {
    const d = activeDashboard.value
    if (!d || d.locked) return undefined
    snapshot()
    const newId = uid()
    if (versions.length) await createWidgetRecord(newId, versions, activeVersionId, meta, lineage, ancestry, origin, api, icon)
    // Resuming a draft: the conversation IS the payload, so write it explicitly.
    // View.vue then finds a chat with no code and opens the thread rather than the
    // welcome hero, so the user picks the build up where they left off.
    //
    // Reinstalling a widget you built: the thread is not in the payload — it never
    // travels — but it may still be in YOUR OWN archive, and the lineage id is what
    // finds it. Without this, installing your own published widget on a new device
    // handed you the code with the conversation that produced it apparently gone.
    const chat = resumeChat?.length ? resumeChat : await ownChatForLineage(lineage)
    if (chat?.length) {
      // The copy's version ids are freshly minted, so a turn's "Widget updated" link is
      // re-pointed through its commit id — without this every link in a copied thread
      // named a version this widget does not have.
      const copied = versions.length ? (await getWidgetRecord(newId))?.versions ?? [] : []
      await setWidgetChat(newId, remapChatVersions(chat, versions, copied))
    }
    // Clone the source's rendered preview onto the copy so its panel row shows an
    // image right away (until its own next codegen re-captures one).
    if (fromThumbId) await copyThumbnailTo(fromThumbId, newId)
    const geom = placeOnScreen(d, (items, b) =>
      at ? dropGeometry(at, b) : nextSlotGeometry(items, b, { avoidTiny: avoidTinySlot() }))
    d.widgets.push({ id: newId, title, ...geom })
    return newId
  }

  /** Deploy a saved library widget as a fresh, independent copy — or, for a DRAFT
   *  entry (an archived conversation with no build yet), resume that conversation on
   *  a fresh widget so a widget closed mid-chat can be picked back up. */
  async function deployFromLibrary(entry: LibraryEntry, at?: { x: number; y: number }) {
    // A library entry is THIS user's own archived widget, so redeploying it brings
    // back the conversation as well as the code — not only for a draft, which is all
    // it used to restore. Closing a widget and putting it back handed you the code
    // with the thread that produced it silently dropped: the owner lost their own
    // history to an ordinary round trip.
    //
    // The trade-off is deliberate: deploying one entry twice yields two widgets that
    // start from the same thread and then diverge. That is the owner's own text in
    // both copies, which is a far smaller harm than destroying it. It stays limited
    // to the LIBRARY path — an installed or community-added widget carries no chat to
    // inherit, because publishing never puts one on the wire.
    const resumeChat = entry.chat?.length ? entry.chat : undefined
    await placeCopy(
      entry.title,
      entry.versions,
      entry.activeVersionId,
      at,
      entry.id,
      resumeChat,
      entry.meta,
      entry.lineage,
      entry.ancestry,
      entry.origin,
      entry.api,
      entry.icon
    )
  }

  /**
   * Deploy a shared community-marketplace widget artifact straight onto the canvas
   * as a fresh copy. No thumbnail source (the code came from another user, not the
   * local library), so its panel row re-captures a preview on first codegen.
   */
  async function deployWidgetArtifact(
    artifact: {
      title: string
      versions: WidgetVersion[]
      activeVersionId: string | null
      meta?: WidgetMeta
      /** The published widget's identity + the commits that predate this copy. Both
       *  are carried onto the record so the added widget shows the whole history it
       *  came with, and stays traceable to the lineage it belongs to. */
      lineage?: WidgetLineage
      ancestry?: PublicCommit[]
      /** The build conversation, when the author published one with it. */
      chat?: WidgetChatMessage[]
      /** The author's declared API, arriving as this copy's DRAFT (see
       *  LibraryEntry.api): visible in its API tab, live for nobody until the new
       *  holder publishes it under their own username. */
      api?: WidgetApiSpec
      /** The widget's icon, so the copy still looks like the widget it came from. */
      icon?: WidgetIconSpec
    },
    at?: { x: number; y: number },
    /** How this copy arrived, stamped onto the carried lineage. */
    install?: LineageInstall,
    origin?: AssetOrigin
  ): Promise<string | undefined> {
    return placeCopy(
      artifact.title,
      artifact.versions,
      artifact.activeVersionId,
      at,
      undefined,
      artifact.chat,
      artifact.meta,
      artifact.lineage && install ? copiedLineage(artifact.lineage, install) : artifact.lineage,
      artifact.ancestry,
      origin,
      artifact.api,
      artifact.icon
    )
  }

  /**
   * MOVE a free widget to another screen — possibly in another workspace. The
   * widget keeps its id, so its record (code/versions/links/state/thumbnail)
   * travels untouched; only the geometry entry changes owner, re-slotted into
   * the target's next free spot. Group members don't move (their group owns
   * their layout), and locked screens refuse on either end.
   *
   * Returns where it landed (so the caller can name the destination in a toast),
   * or null when the move was refused.
   */
  function moveWidgetToScreen(
    widgetId: string,
    targetDashboardId: string
  ): { screenName: string; workspaceName: string } | null {
    let source: Dashboard | null = null
    let target: Dashboard | null = null
    let targetWorkspace: Workspace | null = null
    for (const ws of workspaces.value) {
      for (const d of ws.dashboards) {
        if (d.widgets.some((w) => w.id === widgetId)) source = d
        if (d.id === targetDashboardId) {
          target = d
          targetWorkspace = ws
        }
      }
    }
    if (!source || !target || source.id === target.id) return null
    if (source.locked || target.locked) return null
    const idx = source.widgets.findIndex((w) => w.id === widgetId)
    const w = source.widgets[idx]
    if (!w || w.groupId) return null
    snapshot()
    source.widgets.splice(idx, 1)
    // Drop it from the source's phone stack order too — that array is a list of
    // ids, so a departed widget would otherwise sit in it forever and silently
    // re-claim its old slot if it ever came back.
    if (source.mobileOrder?.includes(widgetId)) {
      source.mobileOrder = source.mobileOrder.filter((id) => id !== widgetId)
    }
    Object.assign(w, placeOnScreen(target, (items, b) => nextSlotGeometry(items, b, { avoidTiny: avoidTinySlot() })))
    target.widgets.push(w)
    return { screenName: target.name, workspaceName: targetWorkspace?.name ?? '' }
  }

  /**
   * MOVE a free widget to another WORKSPACE, landing on whichever of its screens
   * this window last had open (its first, on a window that has never opened it).
   * Thin wrapper over moveWidgetToScreen — the drag-onto-the-rail gesture names a
   * workspace, not a screen, and picking the one the user will actually see when
   * they switch is what makes the widget "still there" on arrival.
   */
  function moveWidgetToWorkspace(
    widgetId: string,
    targetWorkspaceId: string
  ): { screenName: string; workspaceName: string } | null {
    const screenId = activeScreenIdFor(targetWorkspaceId)
    if (!screenId) return null
    return moveWidgetToScreen(widgetId, screenId)
  }

  /**
   * Rescue widget records that no screen references, archiving them into the library.
   *
   * A widget's presence on the canvas lives ONLY in the layout tree, so a lost layout push
   * (tab closed inside its debounce, a failed upsert, a lost concurrent write) — or the
   * server-side build sweep creating a record for a widget whose box never landed — leaves a
   * record nothing renders and no UI can reach. This is the only place that can spot it,
   * because it needs BOTH the full set of placed ids (here) and the record store (the library).
   *
   * Enumerates across EVERY workspace, not just the active one: a widget on another
   * workspace's screen is placed, and treating it as an orphan would archive a live widget.
   */
  async function recoverOrphanWidgets(): Promise<number> {
    // A widget is an "orphan" only relative to the ACCOUNT's layout — and recovery
    // DELETES the record it rescues. On a second device the two halves of a new
    // widget arrive over different channels: the docs (chat, versions) can land
    // seconds before the layout blob that places them. Sweeping in that window
    // classifies a widget another device just built as an orphan, archives it, and
    // tombstones its head + versions + chat + state + thumbnail + links — which
    // replicates back and empties the widget on the device that made it. That is the
    // "I built it on my phone and the desktop ate it" failure.
    //
    // So the layout must be provably current before anything is judged unplaced:
    //  * the doc cache must hold a complete hydration (a partial one hides records
    //    AND placements alike);
    //  * no gesture may be in flight, since an adoption parked behind one leaves
    //    `workspaces` deliberately stale;
    //  * and the authoritative row is re-read here, not assumed. If that read fails
    //    we do nothing: a missed orphan is a stray record, a wrong sweep is lost work.
    if (isCloudMode()) {
      if (!cloudHydrated().value) return 0
      if (isGesturing()) return 0
      const { ensureLayoutFresh } = await import('~/sync/layoutSync')
      if (!(await ensureLayoutFresh())) return 0
      // A LIVE SHARED SCREEN'S geometry lives in screen_collab_layout, and the
      // pointer node in the tree above carries `widgets: []`. Without the two
      // steps below, every widget on every shared screen looks unplaced —
      // opening the Library would archive and tombstone the lot, and replicate
      // that back to everyone in the session. Same rule as the account layout:
      // a read we could not complete means DO NOTHING.
      const { ensureCollabLayoutFresh } = await import('~/sync/collabLayoutSync')
      const live = new Set<string>()
      for (const ws of workspaces.value) {
        for (const d of ws.dashboards) if (d.collabId) live.add(d.collabId)
      }
      for (const sessionId of live) {
        if (!(await ensureCollabLayoutFresh(sessionId))) return 0
      }
    }
    const placed = new Set<string>()
    for (const ws of workspaces.value) {
      for (const d of ws.dashboards) {
        for (const w of d.widgets) placed.add(w.id)
      }
    }
    // Anything a live session is projecting is PLACED — it is just placed on a
    // screen whose geometry this tree deliberately does not carry.
    for (const id of collabProjectedWidgetIds()) placed.add(id)
    // A custom panel's forked widget lives on NO screen by design — the panel
    // registry is its placement. Sweeping it would delete the panel's content.
    for (const p of useCustomPanels().panels.value) placed.add(p.widgetId)
    return useWidgetLibrary().recoverOrphans(placed)
  }

  /**
   * Put one of this account's OWN widget records on the canvas, by id — the record
   * itself, not a copy — and focus it. Used by `/?widget=<id>` when that id is on no
   * screen yet: a widget accepted from a private share (/ws/<id>, 0156) is filed
   * server-side as a `widget` head + version with no box anywhere, and a box whose id
   * matches is exactly what makes it a placed widget rather than an orphan.
   *
   *   'focused' — it was already on a screen; that screen is now showing.
   *   'placed'  — a box for it now sits on the active screen.
   *   'missing' — no record with that id (yet): replication may still be bringing it.
   *   'blocked' — the layout is not provably current, or there is no screen that can
   *               take a box (locked, or a live shared screen, which is not ours to
   *               add private widgets to).
   *
   * The layout must be CURRENT before "on no screen" is believed — the same bar
   * recoverOrphanWidgets sets: a box pushed into a pre-hydration tree is overwritten
   * by the adopted row, and one pushed next to a stale copy of a screen that already
   * holds this id would place it twice.
   */
  async function placeOwnWidget(widgetId: string): Promise<'focused' | 'placed' | 'missing' | 'blocked'> {
    const locate = () => {
      for (const ws of workspaces.value) {
        if (ws.id === COLLAB_WORKSPACE_ID) continue
        const board = ws.dashboards.find((d) => d.widgets.some((w) => w.id === widgetId))
        if (board) return { ws, board }
      }
      return null
    }
    const focusFound = (found: NonNullable<ReturnType<typeof locate>>) => {
      if (found.ws.id !== activeWorkspaceId.value) setActiveWorkspace(found.ws.id)
      focusWidget(found.board.id, widgetId)
      return 'focused' as const
    }

    const early = locate()
    if (early) return focusFound(early)

    if (isCloudMode()) {
      if (!cloudHydrated().value || isGesturing()) return 'blocked'
      const { ensureLayoutFresh } = await import('~/sync/layoutSync')
      if (!(await ensureLayoutFresh())) return 'blocked'
    }
    const rec = await getWidgetRecord(widgetId)
    if (!rec) return 'missing'

    // Everything above awaited: the tree may have moved under us.
    const found = locate()
    if (found) return focusFound(found)

    const d = activeDashboard.value
    if (!d || d.locked || d.collabId || activeWorkspace.value?.id === COLLAB_WORKSPACE_ID) return 'blocked'
    // The server files the share's title on the head (0156 accept_widget_share);
    // WidgetMeta does not declare it, so it is read loosely.
    const headTitle = (rec as { meta?: { title?: unknown } }).meta?.title
    const title = (typeof headTitle === 'string' && headTitle.trim())
      || rec.versions.find((v) => v.id === rec.activeVersionId)?.prompt?.trim().slice(0, 60)
      || 'Widget'
    snapshot()
    const geom = placeOnScreen(d, (items, b) => nextSlotGeometry(items, b, { avoidTiny: avoidTinySlot() }))
    d.widgets.push({ id: widgetId, title, ...geom })
    focusWidget(d.id, widgetId)
    return 'placed'
  }

  /** Deploy a copy of an already-open widget (dragged from the panel). */
  async function deployFromWidget(widgetId: string, at?: { x: number; y: number }) {
    const src = dashboards.value.flatMap((d) => d.widgets).find((w) => w.id === widgetId)
    if (!src) return
    const rec = await getWidgetRecord(widgetId)
    await placeCopy(src.title, rec?.versions ?? [], rec?.activeVersionId ?? null, at, widgetId, undefined, undefined, undefined, undefined, undefined, undefined, rec?.icon)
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

  function toggleAllowXScroll(dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d) return
    snapshot()
    d.allowXScroll = !canvasScrollEnabled(d.allowXScroll)
  }

  function toggleAllowYScroll(dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d) return
    snapshot()
    d.allowYScroll = !canvasScrollEnabled(d.allowYScroll)
  }

  /**
   * Set how big this screen's canvas is DRAWN. Purely a view transform — no
   * widget geometry moves — so unlike every other screen setting it takes no
   * undo snapshot: pressing ⌘Z after zooming out should undo the last thing you
   * BUILT, not put the magnification back. A locked screen still zooms, for the
   * same reason: looking closer is not editing.
   */
  function setCanvasZoom(zoom: number, dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d) return
    d.zoom = clampCanvasZoom(zoom)
  }

  /** Zoom one 10% step in or out. */
  function zoomCanvas(direction: 1 | -1, dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d) return
    d.zoom = steppedCanvasZoom(d.zoom, direction)
  }

  function resetCanvasZoom(dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d) return
    d.zoom = CANVAS_ZOOM_DEFAULT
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

  /** Hide/show a widget on the canvas (display-only, allowed on locked
   *  dashboards — geometry is untouched, so this never reflows anything). */
  function toggleWidgetHidden(dashboardId: string, widgetId: string) {
    const w = getDashboard(dashboardId)?.widgets.find((w) => w.id === widgetId)
    if (!w) return
    snapshot()
    w.hidden = !w.hidden
  }

  /**
   * Window mode for one free widget. On: it floats above the tiling and a later
   * drag will not reorganize the screen. Off: it rejoins the tiling, and if it
   * was sitting on top of something that overlap is resolved (the same shove a
   * normal drop would do) as part of this one undo step.
   */
  function toggleWidgetFloating(dashboardId: string, widgetId: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const w = d.widgets.find((x) => x.id === widgetId && !x.groupId)
    if (!w || w.locked) return
    snapshot()
    if (w.floating) {
      clearWindowMode(w)
      makeRoomFor(dashboardId, widgetId, null, { snapshot: false })
      return
    }
    w.floating = true
    raiseWindow(d, w)
  }

  /** Bring a window to the front of the floating stack. Not an undo step — a
   *  click shouldn't litter history with z-order. No-op for a tiled box. */
  function raiseFloatingWidget(dashboardId: string, widgetId: string) {
    const d = getDashboard(dashboardId)
    if (!d) return
    const w = d.widgets.find((x) => x.id === widgetId)
    if (!w?.floating || w.groupId) return
    raiseWindow(d, w)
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
    // A drag lands here as a geometry patch; a rename/lock/hide does not. Only the
    // former means "I arranged this screen" (see Dashboard.handArranged).
    if (touchesGeometry(patch)) d.handArranged = true
    const renamed = typeof patch.title === 'string' && patch.title !== w.title
    Object.assign(w, patch)
    // The box's label is layout; the widget's NAME lives on its record (meta.title), where
    // the phone, the server, a share and a publish all read it. Every rename path — header,
    // tile, library row, group member, the first-build auto-title — lands here, so this is
    // the one place that keeps the two in step. The numbered placeholder is never filed.
    if (renamed && w.title.trim() && !isDefaultWidgetTitle(w.title)) {
      void setWidgetTitle(widgetId, w.title).catch(() => { /* cosmetic — the box keeps its label */ })
    }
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
  function resizeItem(
    dashboardId: string,
    itemId: string,
    desiredW: number,
    desiredH: number,
    fromLeft = false,
    fromTop = false
  ) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const b = bounds()
    if (!b.w || !b.h) return
    // A hand resize is an arrangement (see Dashboard.handArranged).
    d.handArranged = true
    const screen = resizeScreenBounds(b, { allowX: canvasScrollEnabled(d.allowXScroll), allowY: canvasScrollEnabled(d.allowYScroll) })
    const windows = windowIds(d)
    // A window resizes over whatever is underneath; neighbours stay put.
    if (windows.has(itemId)) {
      const self = d.widgets.find((x) => x.id === itemId && !x.groupId)
      if (!self) return
      const fw = Math.max(MIN_PX.w, desiredW) / b.w
      const fh = Math.max(MIN_PX.h, desiredH) / b.h
      const right = self.fx + self.fw
      const bottom = self.fy + self.fh
      Object.assign(self, {
        fx: fromLeft ? right - fw : self.fx,
        fy: fromTop ? bottom - fh : self.fy,
        fw,
        fh
      })
      return
    }
    // Compute against the gesture's starting layout so the cascade is stable
    // across frames (the "fixed" far edges don't drift as items move).
    // Windows are left out: they aren't tiles, so a resize must neither push
    // them nor refuse because it grew underneath one.
    const base = resizeSnapshot && resizeSnapshot.itemId === itemId ? resizeSnapshot.items : topLevelGeom(d)
    const rects: PxRect[] = base
      .filter((it) => !windows.has(it.id))
      .map((it) => ({
        id: it.id,
        x: it.fx * b.w,
        y: it.fy * b.h,
        w: it.fw * b.w,
        h: it.fh * b.h
      }))
    // Push neighbours from whichever edge is dragged (fromLeft/fromTop pick the
    // fixed corner), overlapping them by 1px so borders merge into a single seam
    // (matching the drag magnet) instead of a doubled 2px divider.
    const result = cascadeResizeEdge(rects, itemId, desiredW, desiredH, screen, {
      fromLeft,
      fromTop,
      merge: BORDER_MERGE_PX
    })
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

  /** Header strip + the box borders, in px — what sits above a widget's body. */
  const BOX_CHROME_PX = 30

  /**
   * Reshape a free widget to a shaped preset (the handset). Two fits:
   *
   *   * `lifeSize` (default) — creating a Phone element and its "Fit to phone
   *     size" menu item. The BODY becomes PHONE_REAL_PX, shrunk only when the
   *     canvas itself is too small, whatever size the box was before: a phone is
   *     meant to look like a phone. The box slides up/left if life size would run
   *     off the canvas, and whatever it now overlaps is shoved aside with the same
   *     makeRoom a drop uses — the box itself is pinned.
   *   * `box` — the snap at the end of a hand resize. The handset that fits INSIDE
   *     the size the user just dragged to, top-left fixed, through the resize
   *     cascade; springing back to life size would undo the resize.
   *
   * Width never drops below MIN_PX and the height is re-derived from the final
   * width, so the shape survives the clamp. One undo step: the action opens its
   * own gesture unless the caller is already inside one (`withinGesture`).
   *
   * No-op for a group member (its fractions are group-relative), a locked board,
   * and the phone-class viewport (the reflow layout owns heights there).
   */
  function reshapeWidgetToPreset(
    dashboardId: string | undefined,
    widgetId: string,
    preset: SizePreset = 'phone',
    opts: { withinGesture?: boolean; fit?: 'lifeSize' | 'box' } = {}
  ): boolean {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return false
    const w = d.widgets.find((x) => x.id === widgetId)
    if (!w || w.groupId) return false
    if (isPhoneViewport()) return false
    const aspect = presetAspect(preset)
    if (!aspect) return false
    const b = bounds()
    if (!b.w || !b.h) return false
    const chrome = w.headerHidden ? 0 : BOX_CHROME_PX
    const fit = opts.fit ?? 'lifeSize'
    const gesture = !opts.withinGesture

    if (fit === 'box') {
      const cur = { w: w.fw * b.w, h: w.fh * b.h }
      const body = shapeSize(preset, {
        w: Math.min(Math.max(MIN_PX.w, cur.w), b.w),
        h: Math.min(Math.max(MIN_PX.h, cur.h - chrome), b.h - chrome)
      })
      const width = Math.max(MIN_PX.w, body.w)
      const height = (width === body.w ? body.h : Math.round(width / aspect)) + chrome
      if (gesture) startResize(d.id, widgetId)
      resizeItem(d.id, widgetId, width, height)
      if (gesture) endResize()
      return true
    }

    // Life size, bounded by the canvas (a scrollable axis does not bound it).
    const body = shapeSize(preset, {
      w: Math.min(PHONE_REAL_PX.w, d.allowXScroll ? PHONE_REAL_PX.w : b.w),
      h: Math.min(PHONE_REAL_PX.h, d.allowYScroll ? PHONE_REAL_PX.h : b.h - chrome)
    })
    const width = Math.max(MIN_PX.w, body.w)
    // shapeSize already fitted the body height; re-deriving it from a rounded
    // width can land a pixel past the limit. Only the MIN_PX bump needs a re-derive.
    const height = (width === body.w ? body.h : Math.round(width / aspect)) + chrome
    const x = w.fx * b.w
    const y = w.fy * b.h
    const nx = Math.max(0, d.allowXScroll ? x : Math.min(x, b.w - width))
    const ny = Math.max(0, d.allowYScroll ? y : Math.min(y, b.h - height))
    if (gesture) beginGesture()
    // A hand-made arrangement, like any resize (see Dashboard.handArranged).
    d.handArranged = true
    Object.assign(w, { fx: nx / b.w, fy: ny / b.h, fw: width / b.w, fh: height / b.h })
    makeRoomFor(d.id, widgetId, null)
    if (gesture) endGesture()
    return true
  }

  /** Resize a free widget (back-compat name; delegates to the top-level cascade). */
  function resizeWidget(
    dashboardId: string,
    widgetId: string,
    desiredW: number,
    desiredH: number,
    fromLeft = false,
    fromTop = false
  ) {
    resizeItem(dashboardId, widgetId, desiredW, desiredH, fromLeft, fromTop)
  }

  /** Resize a group box (cascades against other free widgets + groups). */
  function resizeGroup(
    dashboardId: string,
    groupId: string,
    desiredW: number,
    desiredH: number,
    fromLeft = false,
    fromTop = false
  ) {
    resizeItem(dashboardId, groupId, desiredW, desiredH, fromLeft, fromTop)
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
    for (const m of members) {
      m.groupId = group.id
      // A group is a tiled container again — window mode doesn't survive the join.
      clearWindowMode(m)
    }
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
    clearWindowMode(widget)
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
    if (touchesGeometry(patch)) d.handArranged = true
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
    const boxGeom = placeOnScreen(d, (items, b) =>
      at ? dropGeometry(at, b) : nextSlotGeometry(items, b, { avoidTiny: avoidTinySlot() }))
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

  /**
   * Create a fresh screen pre-populated with code-carrying widgets, tiled into a
   * proportional grid, and make it active. Each spec's `code` is a render(ctx)
   * module written straight into a widget record (like addImageWidget) — so this
   * is the no-AI path for programmatically spinning up a whole dashboard. A spec
   * may instead name an `existingWidgetId` whose record the caller already wrote
   * (the automations migration converts first, places second): it is placed as-is,
   * nothing is minted. Returns the screen id, or null when there's nothing to
   * place. Records are written BEFORE the boxes are pushed so a mounting WidgetBox
   * always finds its code.
   */
  async function createScreenWithWidgets(
    name: string,
    widgets: ScreenWidgetSpec[],
    opts?: { reuse?: boolean }
  ): Promise<string | null> {
    // With `reuse`, a screen of that name (any workspace) takes the widgets instead of
    // a new one, and a record already on SOME screen is left where the user put it.
    const placedIds = new Set<string>()
    if (opts?.reuse) {
      for (const ws of workspaces.value) for (const s of ws.dashboards) for (const w of s.widgets) placedIds.add(w.id)
    }
    const pending = widgets.filter((spec) => !('existingWidgetId' in spec) || !placedIds.has(spec.existingWidgetId))
    const existing = opts?.reuse ? findScreenByName(name) : null
    if (!pending.length) return existing?.screen.id ?? null
    snapshot()
    const d = existing?.screen ?? createDashboard(name)
    const tiles = existing ? null : tileMembers(pending.length)
    for (let i = 0; i < pending.length; i++) {
      const spec = pending[i]!
      let widgetId: string
      if ('existingWidgetId' in spec) {
        widgetId = spec.existingWidgetId
      } else {
        widgetId = uid()
        const version: WidgetVersion = {
          id: uid(),
          prompt: spec.prompt ?? spec.title,
          code: spec.code,
          createdAt: Date.now()
        }
        await createWidgetRecord(widgetId, [version], version.id)
      }
      // A fresh screen is tiled proportionally; a reused one keeps its layout and the
      // newcomers take the next free slots.
      const t = tiles
        ? (tiles[i] ?? { fx: 0, fy: 0, fw: 1, fh: 1 })
        : placeOnScreen(d, (items, pb) => nextSlotGeometry(items, pb, { avoidTiny: avoidTinySlot() }))
      d.widgets.push({ id: widgetId, title: spec.title, fx: t.fx, fy: t.fy, fw: t.fw, fh: t.fh })
    }
    if (!existing) {
      dashboards.value.push(d)
      activeId.value = d.id
    } else if (existing.workspace.id === activeWorkspace.value.id) {
      activeId.value = d.id
    }
    return d.id
  }

  /** A screen by (trimmed) name, searching the active workspace first. */
  function findScreenByName(name: string): { screen: Dashboard; workspace: Workspace } | null {
    const wanted = name.trim()
    const ordered = [activeWorkspace.value, ...workspaces.value.filter((w) => w.id !== activeWorkspace.value.id)]
    for (const ws of ordered) {
      const screen = ws.dashboards.find((s) => s.name.trim() === wanted)
      if (screen) return { screen, workspace: ws }
    }
    return null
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
    activeScreenIdFor,
    activeIndex,
    activeDashboard,
    canvasSize,
    setCanvasSize,
    setActive,
    goTo,
    addDashboard,
    removeDashboard,
    renameDashboard,
    updateDashboard,
    moveDashboard,
    addWidget,
    addImageWidget,
    addFileWidget,
    addSiteWidget,
    applyStarterCode,
    applyInstalledWidget,
    addBoardElement,
    updateBoardElement,
    removeBoardElement,
    arrangeWidgets,
    applyAutoLayout,
    tidyLayout,
    swapBoxes,
    makeRoomFor,
    swapMobileOrder,
    setMobileHeight,
    removeWidget,
    dashboardIdOf,
    reshapeWidgetToPreset,
    toggleLock,
    toggleAllowXScroll,
    toggleAllowYScroll,
    setCanvasZoom,
    zoomCanvas,
    resetCanvasZoom,
    toggleWidgetLock,
    toggleWidgetHeader,
    toggleWidgetHidden,
    toggleWidgetFloating,
    raiseFloatingWidget,
    moveWidgetToScreen,
    moveWidgetToWorkspace,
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
    createScreenWithWidgets,
    deployFromLibrary,
    deployWidgetArtifact,
    deployFromWidget,
    placeOwnWidget,
    recoverOrphanWidgets,
    highlightWidgetId,
    reloadFromStorage,
    focusWidget,
    snapshot,
    beginGesture,
    endGesture,
    // Exposed alongside begin/end so a caller can ask whether a gesture is live —
    // and because asking is what settles a stuck one (see useUndoHistory).
    isGesturing,
    undo,
    redo,
    canUndo,
    canRedo
  }
}
