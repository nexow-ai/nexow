<script setup lang="ts">
import type { Dashboard, Widget } from '~/composables/widgets/useDashboards'
import { DEFAULT_PX } from '~/utils/dashboard/layout'
import { connectorPorts, type FracBox } from '~/utils/dashboard/connectorPath'
import { useAppearance } from '~/composables/settings/useAppearance'
import { isRecordingScreen } from '~/composables/ui-chrome/useScreenRecorder'
// The canvas's logic, one concern per module (~/widgets/dashboards/canvas). This
// file wires them together and keeps the template.
import { useCanvasBoxReveal } from '~/widgets/dashboards/canvas/useCanvasBoxReveal'
import { useCanvasSelection } from '~/widgets/dashboards/canvas/useCanvasSelection'
import { createCanvasLayout } from '~/widgets/dashboards/canvas/canvasLayout'
import { createCanvasGeometry } from '~/widgets/dashboards/canvas/canvasGeometry'
import { createCanvasPicking } from '~/widgets/dashboards/canvas/canvasPicking'
import { createCanvasWires } from '~/widgets/dashboards/canvas/canvasWires'
import { useCanvasCollab } from '~/widgets/dashboards/canvas/useCanvasCollab'
import { useCanvasMeasure } from '~/widgets/dashboards/canvas/useCanvasMeasure'
import { createCanvasDrop } from '~/widgets/dashboards/canvas/canvasDrop'
import { useCanvasFocus } from '~/widgets/dashboards/canvas/useCanvasFocus'
import { createCanvasBoardInsert } from '~/widgets/dashboards/canvas/canvasBoardInsert'
import { useCanvasRemoval } from '~/widgets/dashboards/canvas/useCanvasRemoval'
import { createCanvasMenuItems } from '~/widgets/dashboards/canvas/canvasMenu'
import { useCanvasViewport } from '~/widgets/dashboards/canvas/useCanvasViewport'
import { useConnectorCache } from '~/widgets/dashboards/canvas/useConnectorCache'
import { useBoardClipboard } from '~/widgets/dashboards/canvas/useBoardClipboard'
import { useBoardTools } from '~/widgets/dashboards/canvas/useBoardTools'

// `active` = this is the visible screen of its workspace. Defaults true so a
// standalone canvas (tests / non-workspace hosts) stays fully live.
const props = withDefaults(defineProps<{ dashboard: Dashboard; active?: boolean }>(), { active: true })
// The props as getters, for the canvas modules. Not named `dashboard` / `active`:
// a setup binding would shadow the props the template reads by those names.
const getDashboard = () => props.dashboard
const isActive = () => props.active


// Screens within the visible workspace stay MOUNTED (so horizontal switches don't
// reload), but only the active screen should POLL data. Narrow the pane's workspace
// flag to this screen and provide it as the DATA gate; WidgetRuntime pauses an
// off-screen widget's live subscriptions until its screen is shown again
// (SCALABILITY_FINDINGS #13). A Link CAN now cross screens/workspaces (see
// useLinkableWidgets.ts) — when it does, delivery to the far endpoint only happens
// while that endpoint is actually mounted (the same live-only limitation bot/agent
// signals already have via useWidgetBus.broadcast), not a guarantee this gate breaks.
//
// Eager marketplace / community detail previews take a live-preview DETAIL HOLD:
// park the canvas for the same reason feed tiles park — srcdoc sandboxes share
// the host main thread, and a listing's 3D game loop on top of a live Oanda
// screen is what used to freeze the close button.
const workspaceActive = useWidgetsActive()
const { detailHeld } = useLivePreviewBudget()
const screenVisible = computed(() => workspaceActive.value && props.active && !detailHeld.value)
provideWidgetVisible(screenVisible)

// Narrow the MOUNT gate one level further for the BOOT only: this workspace's
// off-screen screens wait for the first idle slice before building their runtimes,
// so the screen actually on display isn't queued behind every other screen's
// iframes (see useWidgetMountWarmup). After warm-up this is exactly the pane's own
// flag again, and a screen the user switches to mounts immediately either way.
// Off-workspace canvases skip the shared queue — they cannot mount anyway, and
// taking a slice would delay the visible workspace's background screens.
const warmedUp = useWidgetMountWarmup(workspaceActive.value)
// A screen that has been on display is warm for good: its runtimes were mounted for
// the user, and leaving it before its warm-up slice came round must not tear them
// down — measured, switching back re-mounted twelve sandboxes in one 1s task.
watch(() => props.active, (on) => { if (on) warmedUp.value = true }, { immediate: true })
// ...and for good, by the live budget: an off-screen screen keeps its runtimes only
// while the pane says it fits (~/widgets/screenBudget). The screen on display never
// waits on either.
const liveScreens = useScreenLiveSet()
const offScreenMayMount = computed(() => warmedUp.value && (liveScreens?.value.has(props.dashboard.id) ?? true))
provideWidgetsActive(computed(() => workspaceActive.value && (props.active || offScreenMayMount.value)))

const { t } = useI18n({ useScope: 'global' })

const {
  activeDashboard,
  dashboards,
  workspaces,
  activeWorkspace,
  updateWidget,
  removeWidget,
  addWidget,
  resizeWidget,
  swapBoxes,
  makeRoomFor,
  swapMobileOrder,
  setMobileHeight,
  startResize,
  endResize,
  setCanvasSize,
  toggleLock,
  toggleAllowXScroll,
  toggleAllowYScroll,
  zoomCanvas,
  setCanvasZoom,
  resetCanvasZoom,
  toggleWidgetLock,
  toggleWidgetHeader,
  toggleWidgetHidden,
  showHiddenWidgets,
  focusWidget,
  setGroupActiveTab,
  toggleWidgetFloating,
  raiseFloatingWidget,
  clearWidgets,
  addFileWidget,
  addBoardElement,
  updateBoardElement,
  applyBoardPlan,
  deployFromLibrary,
  deployFromWidget,
  beginGesture,
  endGesture,
  undo,
  reshapeWidgetToPreset
} = useDashboards()

// A phone box snaps back to the handset shape when a resize ends: the snap runs
// inside the gesture's own snapshot, so the cascade base is the layout the drag
// started from and the whole thing stays one undo step.
const phoneWidgets = usePhoneWidgets()
function onResizeEnd(widgetId: string) {
  if (phoneWidgets.isPhoneWidget(widgetId)) {
    reshapeWidgetToPreset(props.dashboard.id, widgetId, 'phone', { withinGesture: true, fit: 'box' })
  }
  endResize()
}

/**
 * A screen recording is running and THIS is the screen it is aimed at.
 *
 * The id check is load-bearing, and `props.active` is not enough on its own:
 * every workspace keeps its own visible screen mounted and flagged active, so
 * `active` alone renders one camera circle PER WORKSPACE — all sharing the
 * recorder's single bubble position. `activeDashboard` names exactly the one
 * element `useScreenRecorder` crops to.
 */
const recordingThisScreen = computed(() =>
  isRecordingScreen() && activeDashboard.value?.id === props.dashboard.id)

const shareHost = useShareHost()
const { exportScreen, importScreen, exporting: exportingScreen, importing: importingScreen } = useScreenBundle()

const toast = useToast()

const auth = useAuth()
const { openAuth } = useAuthModal()
const { uploadDashboardImage } = useDashboardImageUpload()
const { library, widgetHasContent } = useWidgetLibrary()
const { readDrop, libraryDragging, endLibraryDrag } = useWidgetDnD()
const { links } = useLinks()
const linkPick = useLinkPick()
const selection = useWidgetSelection()
const { focusedWidgetId } = useWidgetFocus()

const { kbdsFor } = useShortcutConfig()
const { active: fullscreen, toggle: toggleFullscreen } = useFullscreen()
const { autoHide, toggleAutoHide } = useHeaderChrome()
const { railAutoHide, toggleAutoHide: toggleRailAutoHide } = useWorkspaceRail()
const { trayVisible, toggleTray } = useToolbar()
const { show: showReportBugModal } = useReportBugModal()

// Canvas-level items: free widgets render as WidgetBoxes; grouped widgets render
// INSIDE their GroupBox (so they're excluded from the flat loop below).
const freeWidgets = computed(() => props.dashboard.widgets.filter((w) => !w.groupId))
// Hidden widgets skip RENDERING only — they stay in freeWidgets so placement
// and collision keep reserving their spot (unhiding never overlaps anything).
const temporaryReveal = useState<string | null>('nexow-temporary-widget-reveal', () => null)
watch(() => props.active, on => { if (!on && props.dashboard.widgets.some(w => w.id === temporaryReveal.value)) temporaryReveal.value = null })
const visibleFreeWidgets = computed(() => freeWidgets.value.filter((w) => !w.hidden || w.id === temporaryReveal.value))
// Boxes mount in batches, not all in the first render (see useCanvasBoxReveal).
const { renderedFreeWidgets } = useCanvasBoxReveal(isActive, visibleFreeWidgets)
const groups = computed(() => props.dashboard.groups ?? [])
// Whiteboard annotation layer (see canvasBoardInsert for the inserts). Declared
// up here with the other canvas-level collections because the reflow layout
// reads it too: on a phone the content-bearing ones join the stack.
const boardElements = computed(() => props.dashboard.boardElements ?? [])

// Sibling set for both WidgetBox and GroupBox: every canvas-level box (free
// widgets + groups), reduced to the shape useWidgetDrag needs — geometry for the
// magnet, plus `locked` so a box that would refuse to be rearranged is never
// offered as a swap partner, and `floating` so a window is skipped the same way.
const topLevelItems = computed<Widget[]>(() => [
  ...freeWidgets.value.map((w) => ({ id: w.id, fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh, mobileFh: w.mobileFh, tiled: w.tiled, collapsed: w.collapsed, title: w.title, locked: w.locked, floating: w.floating, floatZ: w.floatZ })),
  ...groups.value.map((g) => ({ id: g.id, fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh, mobileFh: g.mobileFh, title: g.title, locked: g.locked }))
])

// Everything a connector can attach to, by id (see useCanvasContext.boardBoxes).
const boardBoxes = computed<ReadonlyMap<string, FracBox>>(() => {
  const m = new Map<string, FracBox>()
  for (const b of topLevelItems.value) m.set(b.id, b)
  for (const e of boardElements.value) m.set(e.id, e)
  return m
})
// Arrows sharing a side of a box fan out along it (see connectorPorts).
const boardPorts = computed(() => connectorPorts(boardElements.value, boardBoxes.value, size.value))

// id -> widget index for this dashboard, rebuilt only when the widget list
// changes. Shared by membersByGroup and the link anchors so neither re-scans the
// whole widgets array with .find.
const byId = computed(() => new Map(props.dashboard.widgets.map((w) => [w.id, w])))

// The actual member widget objects of each group, in tab order.
//
// A fresh array per group per render is never `===` the last one, and `members` is a
// plain prop on GroupBox (no emit-listener exemption like the handlers get), so every
// group re-rendered on every canvas render — which is every frame of a drag, because the
// geometry a drag writes invalidates the canvas itself. The previous array is reused
// while its elements are identical, so a group only re-renders when its members change.
const NO_MEMBERS: Widget[] = []
let prevMembers = new Map<string, Widget[]>()
const membersByGroup = computed(() => {
  const idx = byId.value
  const next = new Map<string, Widget[]>()
  for (const g of groups.value) {
    const list = g.memberIds.map((id) => idx.get(id)).filter((w): w is Widget => !!w)
    const prev = prevMembers.get(g.id)
    next.set(g.id, prev && prev.length === list.length && prev.every((w, i) => w === list[i]) ? prev : list)
  }
  prevMembers = next
  return next
})

const canvasEl = ref<HTMLElement | null>(null)
// Live canvas size; widgets derive their pixel geometry from these + fractions,
// so they scale proportionally whenever the screen resizes.
//
// Owned by THIS canvas. Several are mounted at once — the live screens of the
// visible workspace, and every other workspace's screen on display — and they do
// not share a box: a scrollbar, a dormant pane, or a canvas that has not laid
// out yet is a different size. Copying the last one measured put the next
// canvas's widgets in the wrong place until its own ResizeObserver caught up.
// 0×0 stays invisible (`measured` below) instead of painting that wrong frame.
const size = ref({ w: 0, h: 0 })
const measured = computed(() => size.value.w > 0 && size.value.h > 0)

// Small-screen reflow, scroll axes and zoom live in canvasLayout.
const { prefs, effectivePrefs } = useAppearance()
// Backdrop reads the GATED prefs: the non-default patterns and the aurora are
// Supporter/Sponsor features, and this is where they turn into pixels.
const canvasPattern = computed(() => effectivePrefs.value.canvasPattern)
const canvasAurora = computed(() => effectivePrefs.value.canvasAurora)
const canvasVignette = computed(() => effectivePrefs.value.canvasVignette)
const { isPhone, viewportRevision } = usePhoneLayout()
const {
  reflow,
  stackedBoardElements,
  flow,
  reflowRects,
  allowXScroll,
  allowYScroll,
  zoom,
  contentSize,
  canvasOverflowClass,
  scrollContentStyle
} = createCanvasLayout({ dashboard: getDashboard, size, topLevelItems, boardElements, prefs, isPhone })

const { canvasPoint, pointFrac, edgeAutoScroll, visibleCanvasCenter } = createCanvasGeometry({ canvasEl, size, zoom })

// Pinch / Ctrl+wheel toward the pointer, and zoom to fit (also the agents' `focus`).
const { fit: zoomToFit } = useCanvasViewport({
  dashboardId: () => props.dashboard.id, canvasEl, size, zoom, reflow,
  boxes: () => [...topLevelItems.value, ...boardElements.value],
  setZoom: (z) => setCanvasZoom(z, props.dashboard.id)
})

const { picking, linkDragging, onPickMove, onSelectionClick, onPickUp } = createCanvasPicking({
  linkPick, selection, visibleFreeWidgets, reflow, reflowRects, canvasPoint, pointFrac
})

const { linkLines, NO_LINKS, offScreenLinksByWidget, wiredWidgetIds, dragLine } = createCanvasWires({
  dashboard: getDashboard, links, linkPick, workspaces, byId, groups, size, reflow, reflowRects, canvasEl, t
})

// ---- Live collaboration ----------------------------------------------------
// Declared HERE, below `reflow`, and not up with the other pointer helpers:
// useCollabSession watches its `enabled` getter immediately, so a `collabLive`
// defined above `reflow` reads it inside its own temporal dead zone and throws
// on mount.
const { collabInviteOpen, collabSession, isCollabGuest, collabCursors, onCollabPointerMove, collabViewer } =
  useCanvasCollab({ dashboard: getDashboard, screenVisible, reflow, pointFrac })

// Measuring the canvas (and the settled scroll position) lives in useCanvasMeasure.
const { view, onCanvasScroll } = useCanvasMeasure({
  canvasEl, size, zoom, allowXScroll, allowYScroll, active: isActive, workspaceActive, viewportRevision, setCanvasSize
})

// Read-only: a locked screen, or a viewer on a live shared screen (collabViewer).
const locked = computed(() => !!props.dashboard.locked || collabViewer.value)

// Focus and selection (and the canvas's keyboard handling) live in useCanvasFocus.
const { focusWidgetBox, selectedBoardId, selectedBoardIds, selectBoard, autoEditBoardId, onCanvasPointerDown, onKeydown } = useCanvasFocus({
  dashboard: getDashboard, canvasEl, focusedWidgetId, linkPick, selection, screenVisible, locked,
  raiseFloatingWidget, applyBoardPlan
})

// Copy / cut / paste / ⌘D for board elements (useBoardClipboard).
const { duplicate: duplicateBoardSelection } = useBoardClipboard({
  dashboard: getDashboard, selectedIds: selectedBoardIds, applyBoardPlan,
  enabled: () => screenVisible.value && !locked.value && !reflow.value
})

// Snap guides while a board element is dragged (drawn below, set by the element).
const boardGuides = ref<{ x?: number; y?: number } | null>(null)

const groupSelection = useCanvasSelection({
  dashboard: getDashboard, enabled: () => screenVisible.value && !props.dashboard.locked && !reflow.value,
  size, point: canvasPoint, selection, zoom: () => zoom.value, beginGesture, endGesture, edgeAutoScroll,
  update: (id, patch) => updateWidget(props.dashboard.id, id, patch),
  updateGroup: (id, patch) => { const g = props.dashboard.groups?.find(g => g.id === id); if (g && !g.locked) Object.assign(g, patch) },
  boardSelection: selectedBoardIds,
  updateBoard: (id, patch) => updateBoardElement(props.dashboard.id, id, patch, { withSnapshot: false })
})

// Boxes read the canvas size + sibling set + reflow state from here by inject,
// instead of having them prop-drilled (SCALABILITY_BACKLOG #21).
provideCanvasContext({
  size,
  contentSize,
  allowXScroll,
  allowYScroll,
  topLevelItems,
  reflow,
  reflowRects,
  zoom,
  view,
  toContentPoint: canvasPoint,
  edgeAutoScroll,
  startGroupDrag: groupSelection.startGroupDrag,
  groupDragIds: groupSelection.movingIds,
  boardElements,
  boardBoxes,
  boardPorts,
  boardSelection: selectedBoardIds,
  selectBoard,
  boardGuides
})

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('dragenter', onGlobalDragEnter)
  window.addEventListener('dragover', onGlobalDragOver)
  window.addEventListener('dragleave', onGlobalDragLeave)
  window.addEventListener('drop', onGlobalDrop)
  window.addEventListener('paste', onGlobalPaste)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('dragenter', onGlobalDragEnter)
  window.removeEventListener('dragover', onGlobalDragOver)
  window.removeEventListener('dragleave', onGlobalDragLeave)
  window.removeEventListener('drop', onGlobalDrop)
  window.removeEventListener('paste', onGlobalPaste)
  clearDropPreview()
})

// Bound arrows' stored boxes follow their boxes (for every reader of fx…fh).
useConnectorCache({
  boardElements, boardBoxes, size,
  enabled: () => screenVisible.value && !locked.value && !reflow.value && measured.value,
  update: (id, patch) => updateBoardElement(props.dashboard.id, id, patch, { withSnapshot: false })
})

// The drop-preview ghost (positioned by canvasDrop with direct DOM writes).
const dropPreviewEl = ref<HTMLElement | null>(null)
const {
  imageDropUploading,
  showDropShield,
  clearDropPreview,
  onDragEnter,
  onDragLeave,
  onDragOver,
  onDrop,
  onGlobalDragEnter,
  onGlobalDragOver,
  onGlobalDragLeave,
  onGlobalDrop,
  onGlobalPaste
} = createCanvasDrop({
  dashboard: getDashboard, active: isActive, locked, screenVisible, canvasEl, dropPreviewEl, contentSize,
  canvasPoint, visibleCanvasCenter, auth, openAuth, library, readDrop, libraryDragging, endLibraryDrag,
  importScreen, addFileWidget, deployFromLibrary, deployFromWidget, t
})


const {
  menuClientPoint,
  higgsfieldOpen,
  openHiggsfield,
  onHiggsfieldGenerated,
  generateFromPalette,
  onInsertBoardKind,
  insertFromPalette,
  startFromPalette
} = createCanvasBoardInsert({
  dashboard: getDashboard, auth, openAuth, uploadDashboardImage, imageDropUploading, selectedBoardId,
  autoEditBoardId, canvasPoint, visibleFreeWidgets, groups, addWidget, addFileWidget, addBoardElement, updateBoardElement, t
})

const {
  confirmClearOpen,
  confirmClear,
  confirmRemoveOpen,
  confirmRemoveDashboard,
  pendingRemove,
  widgetIsClosing,
  requestRemoveWidget,
  confirmRemoveWidget
} = useCanvasRemoval({
  dashboard: getDashboard, toast, isPhone, widgetHasContent, removeWidget, clearWidgets, undo, t
})

// Pen, find, minimap, presenting the frames, export (see useBoardTools).
const boardTools = useBoardTools({
  dashboardId: () => props.dashboard.id,
  dashboardName: () => props.dashboard.name,
  elements: boardElements,
  widgets: () => props.dashboard.widgets,
  canvasEl, size, zoom,
  point: canvasPoint,
  setZoom: (z) => setCanvasZoom(z, props.dashboard.id),
  locked: () => locked.value,
  active: () => screenVisible.value,
  applyBoardPlan,
  selectBoard: (id) => selectBoard(id),
  clearSelection: () => { selectedBoardIds.value = []; selection.clear() }
})
const { penOn, penPreview, penColor, penWidth, penDown } = boardTools

// Right-click context menu for the canvas.
const menuItems = createCanvasMenuItems({
  dashboard: getDashboard, t, kbdsFor, locked, reflow, zoom, allowXScroll, allowYScroll, boardElements,
  fullscreen, toggleFullscreen, autoHide, toggleAutoHide, railAutoHide, toggleRailAutoHide, trayVisible,
  toggleTray, showReportBugModal, exportingScreen, importingScreen, exportScreen, importScreen,
  isCollabGuest, collabSession, collabInviteOpen, shareHost, confirmClearOpen, confirmRemoveOpen,
  dashboards, activeWorkspace, addWidget, showHiddenWidgets, focusWidget, setGroupActiveTab, toggleLock, zoomCanvas, resetCanvasZoom, toggleAllowXScroll,
  toggleAllowYScroll, onInsertBoardKind, startFromPalette, openHiggsfield, zoomToFit, boardTools
})

// Right-click context menu for empty canvas areas (widgets handle their own).
const {
  open: canvasMenuOpen,
  x: canvasMenuX,
  y: canvasMenuY,
  show: showCanvasMenu,
  close: closeCanvasMenu
} = useScopedOverlayContextMenu(`canvas:${props.dashboard.id}`)

function onCanvasContextMenu(e: MouseEvent) {
  canvasEl.value?.focus({ preventScroll: true })
  menuClientPoint.value = { x: e.clientX, y: e.clientY }
  showCanvasMenu(e.clientX, e.clientY)
}

// Touch's way in to the same menu — a finger has no right button, and on a phone
// this menu is the only route to "Add widget" and the screen lock. Armed from the
// same pointerdown that clears the selection; a scroll or any drift cancels it, so
// panning the stack never sprouts a menu (see useLongPress).
const canvasLongPress = useLongPress(showCanvasMenu)

// Hold Space, Ctrl or Shift and drag the empty canvas to grab and pan it (instead of the
// selection rectangle; Shift/Ctrl-click on an element still adds it to the selection).
// Scrolls the canvas element, so it honours zoom and axis limits.
const spaceHeld = ref(false)
const modHeld = ref(false)
const grabHeld = computed(() => spaceHeld.value || modHeld.value)
function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
}
function onSpaceKey(ev: KeyboardEvent) {
  modHeld.value = ev.ctrlKey || ev.shiftKey
  if (ev.code !== 'Space' || isTyping(ev.target)) return
  spaceHeld.value = ev.type === 'keydown'
  // Stop the page/canvas scrolling a screenful while Space is the pan modifier.
  if (spaceHeld.value && ev.target === canvasEl.value) ev.preventDefault()
}
const releaseSpace = () => { spaceHeld.value = false; modHeld.value = false }
onMounted(() => {
  window.addEventListener('keydown', onSpaceKey)
  window.addEventListener('keyup', onSpaceKey)
  window.addEventListener('blur', releaseSpace)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onSpaceKey)
  window.removeEventListener('keyup', onSpaceKey)
  window.removeEventListener('blur', releaseSpace)
})
function startGrabPan(e: PointerEvent) {
  const el = canvasEl.value
  if (!el) return
  e.preventDefault()
  el.focus({ preventScroll: true })
  let x = e.clientX
  let y = e.clientY
  const prevCursor = el.style.cursor
  el.style.cursor = 'grabbing'
  function move(ev: PointerEvent) {
    if (ev.pointerId !== e.pointerId || !el) return
    el.scrollLeft -= ev.clientX - x
    el.scrollTop -= ev.clientY - y
    x = ev.clientX
    y = ev.clientY
  }
  function end(ev: PointerEvent) {
    if (ev.pointerId !== e.pointerId) return
    if (el) el.style.cursor = prevCursor
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
}

function onCanvasPointerDownWithPress(e: PointerEvent) {
  if (e.button === 0 && (spaceHeld.value || e.ctrlKey || e.shiftKey) && e.pointerType !== 'touch') {
    startGrabPan(e)
    return
  }
  if (groupSelection.startRectangle(e)) {
    focusedWidgetId.value = null
    temporaryReveal.value = null
    canvasEl.value?.focus({ preventScroll: true })
    linkPick.reset()
    return
  }
  onCanvasPointerDown()
  // Long-press opens the same menu, so remember this point for board inserts.
  menuClientPoint.value = { x: e.clientX, y: e.clientY }
  canvasLongPress.start(e)
}

/**
 * Drop of an arrange gesture onto ANOTHER box — the substitution. While
 * reflowing, the two trade places in the PHONE stack and nothing else: the
 * desktop rects stay put, so rearranging a screen on a handset can't reshuffle
 * the layout it was built with. On the free canvas they trade whole rects
 * (position AND size), so one widget takes the other's spot on the screen.
 */
function onSwapBoxes(sourceId: string, targetId: string) {
  if (reflow.value) swapMobileOrder(props.dashboard.id, sourceId, targetId)
  else swapBoxes(props.dashboard.id, sourceId, targetId)
}
</script>

<template>
  <div
    ref="canvasEl"
    data-nexow-dashboard-canvas
    :data-dashboard-id="dashboard.id"
    :data-active="screenVisible ? 'true' : undefined"
    :data-no-ui-zoom="reflow ? undefined : ''"
    tabindex="-1"
    class="canvas-grid absolute inset-0 outline-none"
    :class="[canvasOverflowClass, grabHeld ? 'cursor-grab' : '']"
    @scroll.passive="onCanvasScroll"
    @pointermove="onCollabPointerMove"
    @pointerdown.self="onCanvasPointerDownWithPress"
    @contextmenu.self.prevent="onCanvasContextMenu"
    @dragenter.prevent="onDragEnter"
    @dragover.prevent="(e) => { if (!showDropShield) onDragOver(e) }"
    @dragleave="onDragLeave"
    @drop.prevent="(e) => { if (!showDropShield) onDrop(e) }"
  >
    <!-- Pattern rides this layer, not the scrollport: the same scale() that
         shrinks the widgets then also pushes the paper further away (tighter,
         smaller marks) and pulls it closer on zoom in. A viewport-fixed grid
         would keep the same screen-pixel pitch at every magnification. -->
    <div
      class="no-callout relative"
      :class="[`canvas-pattern--${canvasPattern}`, measured ? '' : 'invisible']"
      :style="scrollContentStyle"
      @pointerdown.self="onCanvasPointerDownWithPress"
      @contextmenu.self.prevent="onCanvasContextMenu"
    >
      <!-- Decorative back layer (grain / aurora). First child so it paints under
           every widget, and inside this wrapper — which is sized to the scroll
           content — so it covers the whole canvas, not just the first screenful. -->
      <DashboardCanvasBackdrop
        :pattern="canvasPattern"
        :aurora="canvasAurora"
        :vignette="canvasVignette"
        :inactive="!screenVisible"
      />

      <!-- Reflow scroll spacer: absolutely-positioned boxes don't grow the scroll
           height, so this in-flow block sizes the scroller to the wrapped content.
           The trailing pad keeps the last box's bottom resize grip clear of the
           floating dock and the home-indicator inset. -->
      <div
        v-if="reflow"
        aria-hidden="true"
        class="pointer-events-none w-px shrink-0"
        :style="{ height: `calc(${flow.height}px + 5rem + env(safe-area-inset-bottom, 0px))` }"
      />
      <div v-if="groupSelection.marquee.value" class="pointer-events-none absolute z-50 border border-blue-500 bg-blue-500/15" :style="{ left: groupSelection.marquee.value.x + 'px', top: groupSelection.marquee.value.y + 'px', width: groupSelection.marquee.value.w + 'px', height: groupSelection.marquee.value.h + 'px' }" />
      <div v-if="groupSelection.marquee.value || groupSelection.moving.value" class="absolute inset-0 z-40 cursor-move" />
      <!-- Cosmetic SVG layer: resting connection lines + the live drag line. -->
      <DashboardLinkLines :lines="linkLines" :drag-line="dragLine" />
      <!-- Empty state -->
      <div
        v-if="!props.dashboard.widgets.length && !boardElements.length"
        class="screen-empty pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4"
      >
        <DashboardAddPalette
          class="pointer-events-auto"
          :hint="$t('widget.screenEmpty')"
          :locked="locked"
          @add-widget="addWidget(props.dashboard.id)"
          @insert="insertFromPalette"
          @start="startFromPalette"
          @generate="generateFromPalette"
        />
      </div>

      <!-- Groups/joins first, then free widgets. Every box uses the same
           z-index scale (canvasBoxZIndex); at equal z, later siblings paint
           on top, so a fullscreen widget is never buried under a join. -->
      <DashboardGroupBox
        v-for="g in groups"
        :key="g.id"
        :group="g"
        :members="membersByGroup.get(g.id) ?? NO_MEMBERS"
        :active="focusedWidgetId === g.id"
        :locked="locked"
        :dashboard-id="props.dashboard.id"
        @focus="focusedWidgetId = g.id"
      />

      <DashboardWidgetBox
        v-for="w in renderedFreeWidgets"
        :key="w.id"
        :widget="w"
        :closing="widgetIsClosing(w.id)"
        :active="focusedWidgetId === w.id"
        :locked="locked"
        :off-screen-links="offScreenLinksByWidget.get(w.id) ?? NO_LINKS"
        :wired="wiredWidgetIds.has(w.id)"
        @focus="focusWidgetBox(w.id)"
        @update="updateWidget(props.dashboard.id, w.id, $event)"
        @drag-start="beginGesture()"
        @drag-end="endGesture()"
        @resize-start="startResize(props.dashboard.id, w.id)"
        @resize="resizeWidget(props.dashboard.id, w.id, $event.w, $event.h, $event.fromLeft, $event.fromTop)"
        @resize-end="onResizeEnd(w.id)"
        @swap="onSwapBoxes(w.id, $event)"
        @arrange="makeRoomFor(props.dashboard.id, w.id, $event)"
        @reset-mobile-height="setMobileHeight(props.dashboard.id, w.id, null)"
        @remove="requestRemoveWidget(w)"
        @toggle-lock="toggleWidgetLock(props.dashboard.id, w.id)"
        @toggle-header="toggleWidgetHeader(props.dashboard.id, w.id)"
        @toggle-hidden="toggleWidgetHidden(props.dashboard.id, w.id)"
        @toggle-floating="toggleWidgetFloating(props.dashboard.id, w.id)"
      />

      <!-- "Add screens": a skeleton at the slot of each example widget on this screen
           whose box has not mounted yet (batched reveal, a screen not yet shown). -->
      <DashboardSeedSkeletons :widgets="visibleFreeWidgets" />

      <!-- Whiteboard annotation layer: native freeform elements that overlap
           widgets and each other. Each box picks its own z-index (under or above
           the widgets). Reflowing, fraction geometry is meaningless, so only the
           elements carrying content take a stack slot (from the flow rects, like
           every other box) and the pure decoration sits the layout out. -->
      <DashboardBoardElementBox
        v-for="be in (reflow ? stackedBoardElements : boardElements)"
        :key="be.id"
        :element="be"
        :dashboard-id="dashboard.id"
        :locked="locked"
        :selected="selectedBoardIds.includes(be.id)"
        :solo="selectedBoardIds.length === 1"
        :auto-edit="autoEditBoardId === be.id"
        @select="(mode) => selectBoard(be.id, mode)"
      />

      <!-- Several board elements selected: align / order / duplicate / delete. -->
      <DashboardBoardSelectionBar
        v-if="selectedBoardIds.length > 1 && !locked && !reflow"
        :dashboard-id="dashboard.id"
        :ids="selectedBoardIds"
        :elements="boardElements"
        :size="size"
        :zoom="zoom"
        @duplicate="duplicateBoardSelection()"
        @cleared="selectedBoardIds = []"
      />

      <!-- The pen: over everything while it's on, so a stroke can start anywhere; draws
           in content px, like the element it becomes. -->
      <div
        v-if="penOn && !reflow"
        class="absolute inset-0 z-[55] cursor-crosshair touch-none"
        @pointerdown="penDown"
      >
        <svg class="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
          <path
            v-if="penPreview"
            :d="penPreview"
            fill="none"
            stroke-linecap="round"
            stroke-linejoin="round"
            :style="{ stroke: penColor || 'var(--ui-text, #334155)', strokeWidth: penWidth }"
          />
        </svg>
      </div>

      <!-- Snap guides (one per axis) while a board element is dragged. -->
      <template v-if="boardGuides">
        <div
          v-if="boardGuides.x !== undefined"
          aria-hidden="true"
          class="pointer-events-none absolute top-0 z-[47] w-px bg-primary/70"
          :style="{ left: `${boardGuides.x * size.w}px`, height: `${Math.max(contentSize.h, size.h / zoom)}px` }"
        />
        <div
          v-if="boardGuides.y !== undefined"
          aria-hidden="true"
          class="pointer-events-none absolute left-0 z-[47] h-px bg-primary/70"
          :style="{ top: `${boardGuides.y * size.h}px`, width: `${Math.max(contentSize.w, size.w / zoom)}px` }"
        />
      </template>

      <!-- Other people's pointers on a live screen.
           z-30: above the widget boxes, below the link-pick (z-50) and drop
           (z-40) shields — while YOU are dragging something, your own gesture
           should be the top layer, not somebody else's cursor.
           Sized to the VIEWPORT (size.w × size.h), not to the scroll content:
           canvas fractions are relative to the viewport, so an inset-0 layer
           would put every cursor in the wrong place on a scrollable screen. -->
      <CollabLiveCursors
        v-if="collabCursors.length"
        :cursors="collabCursors"
        layer-class="pointer-events-none absolute left-0 top-0 z-30 overflow-visible"
        :style="{ width: `${size.w}px`, height: `${size.h}px` }"
      />

      <!-- Shared screen: what your role is, or why it's paused. Above the
           cursors so it stays readable, below the pick/drop shields. -->
      <CollabScreenStatus v-if="dashboard.collabId" :dashboard="dashboard" />

      <!-- Hidden runtimes for inter-widget Links (no UI; they only wire events). -->
      <LinksHost />

      <!-- Bottom-right confirmation toast during a "Group with…" / "Join with…"
           multi-select. Sits above the selection shield so its buttons work. -->
      <DashboardSelectionToast :dashboard-id="props.dashboard.id" :locked="locked" />

      <!-- One shared shield keeps the multi-drag over opaque widget iframes. -->
      <Teleport to="body">
        <div v-if="groupSelection.moving.value" data-nexow-selection-drag-shield class="fixed inset-0 z-[100] cursor-grabbing touch-none" />
      </Teleport>

      <!-- Pointer-capturing shield while creating a link or a group. Sits above
           widgets/iframes so the move/release reaches the host; the target is
           resolved by geometry in onPickUp. -->
      <div
        v-if="picking"
        class="absolute inset-0 z-50"
        :class="linkDragging ? 'cursor-crosshair' : 'cursor-pointer'"
        @pointermove="onPickMove"
        @pointerup="onPickUp"
        @click="onSelectionClick"
      />

      <!-- Drop shield + preview while dragging a library widget or image file onto
           this screen. Sits above widget iframes so dragover/drop stay smooth. -->
      <div
        v-if="showDropShield"
        class="absolute inset-0 z-40"
        :class="locked ? 'cursor-not-allowed' : 'cursor-copy'"
        @dragenter.prevent
        @dragover.prevent="onDragOver"
        @dragleave="onDragLeave"
        @drop.prevent.stop="onDrop"
      >
        <div
          v-show="!locked"
          ref="dropPreviewEl"
          class="pointer-events-none absolute left-0 top-0 rounded-xl border-2 border-dashed border-primary/50 bg-primary/5"
          :style="{ width: `${DEFAULT_PX.w}px`, height: `${DEFAULT_PX.h}px` }"
        />
      </div>
    </div>

    <!-- The webcam circle for a screen recording. A child of the canvas element
         itself, NOT of the scroll-content wrapper above: the crop is this
         element's box, and positions are stored as a fraction of the frame the
         circle is dragged in. Anchored to a scrollable inner wrapper it would
         drift out of the recorded region as soon as the canvas scrolled. -->
    <CaptureCameraBubble v-if="recordingThisScreen" />
  </div>

  <!-- "Add screens" is still building: the centred loader with what is on its way.
       Only the screen on display, like the quick insert below, so one run draws one. -->
  <DashboardSeedProgress
    v-if="active && workspaceActive"
    :raised="!props.dashboard.widgets.length && !boardElements.length"
  />

  <!-- Toolbar "Quick insert": the same add composition, flashed over this screen
       for a few seconds. Only the screen you are looking at renders it — every
       other screen in the workspace stays mounted, and they must not all answer
       the one toolbar press. -->
  <DashboardQuickInsert
    v-if="active && workspaceActive && !locked"
    @add-widget="addWidget(props.dashboard.id)"
    @insert="insertFromPalette"
    @start="startFromPalette"
    @generate="generateFromPalette"
  />

  <!-- Tiles strewn about: a one-time offer to arrange them (never moves anything itself). -->
  <DashboardTidySuggestion
    v-if="active && workspaceActive && !reflow"
    :dashboard="props.dashboard"
    :locked="locked"
  />

  <!-- Find, the presenter's bar, the pen's palette, the minimap — over the screen on display. -->
  <DashboardBoardTools
    v-if="active && workspaceActive && !reflow"
    :tools="boardTools"
    :elements="boardElements"
    :boxes="topLevelItems"
    :size="size"
    :zoom="zoom"
    :canvas-el="canvasEl"
  />

  <!-- Mounted only while open: closing unmounts it, which stops its poll. -->
  <DashboardAiGenerateModal
    v-if="higgsfieldOpen"
    v-model:open="higgsfieldOpen"
    @generated="onHiggsfieldGenerated"
  />

  <UiContextMenu
    :open="canvasMenuOpen"
    :x="canvasMenuX"
    :y="canvasMenuY"
    :items="menuItems"
    :show-report-bug="false"
    @close="closeCanvasMenu"
  />

  <!-- Live collaboration: same dialog the screen-tab "Collaborate live…" opens. -->
  <CollabInviteModal
    v-if="collabInviteOpen"
    :open="collabInviteOpen"
    :dashboard="dashboard"
    :workspace-id="activeWorkspace.id"
    @update:open="(v: boolean) => { if (!v) collabInviteOpen = false }"
  />

  <UiConfirmModal
    v-model:open="confirmClearOpen"
    :title="$t('widget.cleanDashboardConfirm')"
    :description="$t('widget.cleanDashboardDescription', { count: props.dashboard.widgets.length, name: props.dashboard.name })"
    :confirm-label="$t('widget.removeAll')"
    @confirm="confirmClear"
  />

  <UiConfirmModal
    v-model:open="confirmRemoveOpen"
    :title="$t('widget.closeScreenConfirm')"
    :description="$t('widget.closeScreenDescription', { count: props.dashboard.widgets.length, name: props.dashboard.name })"
    :confirm-label="$t('widget.closeScreen')"
    @confirm="confirmRemoveDashboard"
  />

  <UiConfirmModal
    :open="!!pendingRemove"
    :title="$t('widget.closeWidgetConfirm')"
    :description="$t('widget.closeWidgetDescription', { name: pendingRemove?.title ?? '' })"
    :confirm-label="$t('widget.closeWidget')"
    @update:open="(v: boolean) => { if (!v) pendingRemove = null }"
    @confirm="confirmRemoveWidget"
  />
</template>

<style scoped>
/* Only the empty state's own entrance lives here — the add composition inside it
   (DashboardAddPalette) carries its own styles, because the quick-insert flash
   shows the same thing over a screen that isn't empty. */
.screen-empty {
  animation: screen-empty-in 0.55s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes screen-empty-in {
  from {
    opacity: 0;
    transform: scale(0.98);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .screen-empty {
    animation: none !important;
  }
}
</style>
