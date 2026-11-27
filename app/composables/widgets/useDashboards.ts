import { createWidgetRecord, setWidgetTitle, type WidgetVersion } from '~/widgets/db'
import { MIN_PX, nextSlotGeometry, tileMembers, type Bounds, type FracGeom } from '~/utils/dashboard/layout'
import { CANVAS_ZOOM_DEFAULT, clampCanvasZoom, steppedCanvasZoom } from '~/utils/dashboard/zoom'
import { useGroupLibrary } from '~/composables/library/useGroupLibrary'
import { WINDOW_VIEW_KEY } from '~/utils/persistence/windowScope'
import { useUndoHistory } from '~/composables/widgets/useUndoHistory'
import { useRecycleBin } from '~/composables/widgets/useRecycleBin'
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'
import { useAppearancePrefs, MIN_WIDGET_WIDTHS } from '~/composables/settings/useAppearance'
import { isPhoneViewport } from '~/composables/ui-chrome/usePhoneLayout'
import {
  canvasScrollEnabled,
  clearWindowMode,
  createDashboard,
  createWorkspace,
  isDefaultWidgetTitle,
  occupancy,
  raiseWindow,
  touchesGeometry,
  uid
} from '~/utils/dashboard/tree'
import { load, loadWindowView, readWorkspacesFromStorage, type PersistedState, type WindowView } from '~/widgets/dashboards/schema'
import { bindWindowViewPersistence, bindWorkspacePersistence, cancelWorkspacesPersist } from '~/widgets/dashboards/persist'
import { createLayoutOps } from '~/widgets/dashboards/layoutOps'
import { createContentOps } from '~/widgets/dashboards/contentOps'
import { createDeployOps } from '~/widgets/dashboards/deployOps'
import { createResizeOps } from '~/widgets/dashboards/resizeOps'
import { createGroupOps } from '~/widgets/dashboards/groupOps'
import type { Dashboard, ScreenWidgetSpec, Widget, Workspace } from '~/widgets/dashboards/types'
import { beginWidgetDataOperation } from '~/widgets/db/operationScope'
import { notify } from '~/utils/notify'

// The workspace store's FACADE. The tree's shapes, pure helpers, schema/storage and the
// operation families live in leaf modules (~/widgets/dashboards/*, ~/utils/dashboard/tree)
// that never import this file; it keeps the reactive state, wires those modules to it,
// and re-exports the same public surface (and so the same auto-imports) as before.
export { COLLAB_WORKSPACE_ID } from '~/widgets/dashboards/types'
export type { Widget, Group, ScreenWidgetSpec, Dashboard, Workspace } from '~/widgets/dashboards/types'
export {
  isDefaultWidgetTitle,
  canvasScrollEnabled,
  DEFAULT_WORKSPACE_COUNT,
  DEFAULT_SCREEN_COUNT,
  isDefaultLayout
} from '~/utils/dashboard/tree'
export {
  SCHEMA_VERSION,
  createDefaultState,
  loadWindowView,
  migrate,
  normalize,
  readWorkspacesFromStorage
} from '~/widgets/dashboards/schema'
export type { PersistedState, WindowView } from '~/widgets/dashboards/schema'
export { cancelWorkspacesPersist } from '~/widgets/dashboards/persist'

// Undo/redo history (module-level stacks + snapshot/gesture) lives in useUndoHistory;
// the removed-widget recycle bin (SCALABILITY_FINDINGS #39) lives in useRecycleBin.
// Both are wired below via the orchestrator so consumers keep the same facade.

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
  bindWindowViewPersistence(view)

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

  // Persist on any change + adopt cross-tab / remote / live-session blobs, registered
  // a single time per app (see ~/widgets/dashboards/persist).
  bindWorkspacePersistence({ persisted, isGesturing, endGesture, resetUndo })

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

  // The saved-group library: archive a group's config on close, before its member
  // widget records are deleted. (Widget archiving + the recycle bin — recycleAndArchive
  // / restoreMissingRecords — live in useRecycleBin, wired above.)
  const { archiveGroup: archiveGroupToLibrary } = useGroupLibrary()

  // Widget id currently highlighted from the side panel (hover, or a "locate"
  // click) — the matching canvas widget shows a highlight ring while it's set.
  const highlightWidgetId = useState<string | null>('nexow-highlight-widget', () => null)
  let highlightTimer: ReturnType<typeof setTimeout> | null = null

  const temporaryReveal = useState<string | null>('nexow-temporary-widget-reveal', () => null)

  /** Jump to a widget's screen and briefly highlight it so it's easy to spot. */
  function focusWidget(dashboardId: string, widgetId: string) {
    setActive(dashboardId)
    const widget = workspaces.value.flatMap(ws => ws.dashboards).find(d => d.id === dashboardId)?.widgets.find(w => w.id === widgetId)
    temporaryReveal.value = widget?.hidden ? widgetId : null
    highlightWidgetId.value = widgetId
    if (highlightTimer) clearTimeout(highlightTimer)
    highlightTimer = setTimeout(() => {
      if (highlightWidgetId.value === widgetId) highlightWidgetId.value = null
      highlightTimer = null
    }, 1500)
  }

  // ---- Operation families (~/widgets/dashboards/*): factories over the state above,
  // returning the same functions this composable has always exposed.
  const {
    arrangeWidgets,
    applyArrangeMoves,
    tidyLayout,
    applyAutoLayout,
    swapBoxes,
    makeRoomFor,
    swapMobileOrder,
    setMobileHeight
  } = createLayoutOps({ getDashboard, bounds, snapshot })

  const {
    applyBoardPlan,
    settleBoardOrigin,
    reorderBoardElements,
    addWidget,
    addImageWidget,
    addFileWidget,
    addSiteWidget,
    addPhoneWidget,
    applyStarterCode,
    applyInstalledWidget,
    addBoardElement,
    updateBoardElement,
    removeBoardElement
  } = createContentOps({ getDashboard, snapshot, placeOnScreen, avoidTinySlot })

  const {
    dashboardIdOf,
    removeWidget,
    deployFromLibrary,
    deployWidgetArtifact,
    moveWidgetToScreen,
    moveWidgetToWorkspace,
    recoverOrphanWidgets,
    placeOwnWidget,
    deployFromWidget
  } = createDeployOps({
    getDashboard,
    snapshot,
    placeOnScreen,
    avoidTinySlot,
    workspaces,
    dashboards,
    activeWorkspace,
    activeWorkspaceId,
    activeDashboard,
    activeScreenIdFor,
    setActiveWorkspace,
    focusWidget,
    isGesturing,
    recycleAndArchive,
    copyThumbnailTo
  })

  const {
    startResize,
    endResize,
    reshapeWidgetToPreset,
    resizeWidget,
    resizeGroup
  } = createResizeOps({ getDashboard, bounds, beginGesture, endGesture, makeRoomFor })

  const {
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
    deployGroup
  } = createGroupOps({
    getDashboard,
    snapshot,
    beginGesture,
    endGesture,
    placeOnScreen,
    avoidTinySlot,
    dashboards,
    activeDashboard,
    recycleAndArchive,
    archiveGroupToLibrary
  })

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

  /** Restore only hidden placements, in one undo step. Like hiding, this is a
   * display control and remains available on locked dashboards. */
  function showHiddenWidgets(dashboardId: string, widgetIds?: readonly string[]): number {
    const ids = widgetIds ? new Set(widgetIds) : null
    const targets = getDashboard(dashboardId)?.widgets.filter((w) => w.hidden && (!ids || ids.has(w.id))) ?? []
    if (!targets.length) return 0
    snapshot()
    for (const widget of targets) widget.hidden = false
    return targets.length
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
  async function clearWidgets(dashboardId?: string, opts: { assertCurrent?: () => void } = {}): Promise<boolean> {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return false
    const operation = beginWidgetDataOperation()
    const widgets = [...d.widgets]
    try {
      opts.assertCurrent?.()
      if (import.meta.client) await Promise.all(widgets.map(w => recycleAndArchive(w)))
      operation.assert()
      opts.assertCurrent?.()
      if (getDashboard(dashboardId) !== d || d.locked || d.widgets.length !== widgets.length
        || d.widgets.some((widget, index) => widget.id !== widgets[index]?.id)) return false
      snapshot()
      d.widgets = []
      d.groups = []
      return true
    } catch (error) {
      notify({ level: 'error', title: 'Widgets could not be closed', description: error instanceof Error ? error.message : 'Your widgets have been kept. Try again.' })
      return false
    } finally { operation.dispose() }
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
    addPhoneWidget,
    applyStarterCode,
    applyInstalledWidget,
    applyBoardPlan,
    settleBoardOrigin,
    reorderBoardElements,
    addBoardElement,
    updateBoardElement,
    removeBoardElement,
    arrangeWidgets,
    applyArrangeMoves,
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
    showHiddenWidgets,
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
