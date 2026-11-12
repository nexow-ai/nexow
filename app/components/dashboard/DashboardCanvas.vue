<script setup lang="ts">
import { whenIdle } from '~/utils/idle'
import { bootSplashUp } from '~/widgets/bootGate'
import type { ContextMenuItem } from '@nuxt/ui'
import { canvasScrollEnabled, type Dashboard, type Widget } from '~/composables/widgets/useDashboards'
import { activeLinkCode } from '~/widgets/db/linkDb'
import { edgeSegment, wireDirection, type Rect, type WireDirection, type WireLine } from '~/widgets/wireLines'
import { DEFAULT_PX, computeFlowLayout, contentExtents, shouldReflow, type FlowItem } from '~/utils/dashboard/layout'
import { CANVAS_ZOOM_DEFAULT, CANVAS_ZOOM_MAX, CANVAS_ZOOM_MIN, clampCanvasZoom } from '~/utils/dashboard/zoom'
import { useAppearance, MIN_WIDGET_WIDTHS } from '~/composables/settings/useAppearance'
import { assetKindOf } from '~/widgets/assets'
import { AssetStoreError, putAsset } from '~/widgets/assetStore'
import { assetErrorMessage, fileWidgetSize, fileWidgetTree } from '~/files/fileWidgetTree'
import { fileDropTargetAt } from '~/files/dropTargets'
import type { PaletteStarter } from '~/components/dashboard/DashboardAddPalette.vue'
import { BOARD_INSERT_MENU, boardElementHasContent, isBoardMediaKind, type BoardElementKind } from '~/utils/dashboard/boardElement'
import {
  claimDashboardImagePasteEvent,
  clipboardImageFiles,
  DASHBOARD_IMAGE_ACCEPT,
  DASHBOARD_VIDEO_ACCEPT,
  isDashboardImageFile,
  isDashboardVideoFile,
  isEditablePasteTarget
} from '~/utils/dashboard/mediaInput'
import { notify } from '~/utils/notify'
import { isRecordingScreen } from '~/composables/ui-chrome/useScreenRecorder'
import type { OffScreenLinkEntry } from '~/composables/links/useLinkableWidgets'
import { CLOSE_MOTION_MS } from '~/composables/widgets/useScreenClose'

// `active` = this is the visible screen of its workspace. Defaults true so a
// standalone canvas (tests / non-workspace hosts) stays fully live.
const props = withDefaults(defineProps<{ dashboard: Dashboard; active?: boolean }>(), { active: true })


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
  resetCanvasZoom,
  toggleWidgetLock,
  toggleWidgetHeader,
  toggleWidgetHidden,
  toggleWidgetFloating,
  raiseFloatingWidget,
  clearWidgets,
  addFileWidget,
  addBoardElement,
  updateBoardElement,
  removeBoardElement,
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

/** Focus a free widget, and if it is a window bring it to the front of that stack. */
function focusWidgetBox(id: string) {
  focusedWidgetId.value = id
  raiseFloatingWidget(props.dashboard.id, id)
}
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
const visibleFreeWidgets = computed(() => freeWidgets.value.filter((w) => !w.hidden))

// BOXES IN BATCHES. A box is a header, a menu, a body and a hundred-odd nodes of chrome,
// and a screen that mounts for the first time (a cold screen switch, a boot) built every
// one of them in the same task — measured, 24 boxes were one 800ms freeze landing on
// the frame the slide started on. The first batch mounts at once; each idle slice adds
// the next, so the whole screen is up within a few frames with the browser free in
// between. A widget added into a slot the window already covers shows at once; the
// one that would extend the window waits for the next idle slice, same as the tail
// of a cold mount. The mount queue keeps ordering the runtimes themselves.
const BOX_BATCH = 8
// Only the screen on display opens with a batch in its first render. A live screen
// that is NOT on display (a neighbour kept warm by the budget, the other workspace's
// active screen) starts with no boxes and takes them one batch per idle slice —
// measured, every live canvas opening with eight boxes put ~30 boxes into the boot's
// first task (one 1.4s task, most of a cold boot's blocking time) for screens nobody
// was looking at. Becoming active promotes the opening batch at once.
const revealedBoxes = ref(!import.meta.client ? Number.POSITIVE_INFINITY : props.active ? BOX_BATCH : 0)
watch(() => props.active, (on) => {
  if (on && revealedBoxes.value < BOX_BATCH) {
    revealedBoxes.value = BOX_BATCH
    revealBoxes()
  }
})
const renderedFreeWidgets = computed(() =>
  revealedBoxes.value >= visibleFreeWidgets.value.length
    ? visibleFreeWidgets.value
    : visibleFreeWidgets.value.slice(0, revealedBoxes.value)
)
let stopReveal: (() => void) | null = null
function revealBoxes() {
  stopReveal?.()
  stopReveal = null
  if (revealedBoxes.value >= visibleFreeWidgets.value.length) return
  stopReveal = whenIdle(() => {
    stopReveal = null
    revealedBoxes.value = Math.min(visibleFreeWidgets.value.length, revealedBoxes.value + BOX_BATCH)
    revealBoxes()
  }, 80)
}
watch(() => visibleFreeWidgets.value.length, (n, prev) => {
  // A single widget added inside the already-open window shows at once. The
  // immediate run has no previous length — that is the opening batch, which
  // starts at BOX_BATCH and must not grow until an idle slice.
  // `revealed >= prev` is one past that window: with 8 shown, prev is 8 too, so
  // the 9th box mounted in this same task, ahead of the idle callback the
  // batching exists to wait for. Strictly greater means the new index is
  // already inside the slice, so the bump does not extend the window.
  if (prev !== undefined && n === prev + 1 && revealedBoxes.value > prev) {
    revealedBoxes.value = Math.max(revealedBoxes.value, n)
  }
  revealBoxes()
}, { immediate: true })
onBeforeUnmount(() => { stopReveal?.(); stopReveal = null })
const groups = computed(() => props.dashboard.groups ?? [])
// Whiteboard annotation layer (see the insert handlers further down). Declared
// up here with the other canvas-level collections because the reflow layout
// reads it too: on a phone the content-bearing ones join the stack.
const boardElements = computed(() => props.dashboard.boardElements ?? [])

// Sibling set for both WidgetBox and GroupBox: every canvas-level box (free
// widgets + groups), reduced to the shape useWidgetDrag needs — geometry for the
// magnet, plus `locked` so a box that would refuse to be rearranged is never
// offered as a swap partner, and `floating` so a window is skipped the same way.
const topLevelItems = computed<Widget[]>(() => [
  ...freeWidgets.value.map((w) => ({ id: w.id, fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh, mobileFh: w.mobileFh, title: w.title, locked: w.locked, floating: w.floating, floatZ: w.floatZ })),
  ...groups.value.map((g) => ({ id: g.id, fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh, mobileFh: g.mobileFh, title: g.title, locked: g.locked }))
])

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

// Clicking empty canvas (or Escape) cancels an in-progress pick + clears the
// multi-select.
function onCanvasPointerDown() {
  focusedWidgetId.value = null
  // Widget iframes keep keyboard focus after a click on this non-focusable
  // layer. Pull focus here so +/− reach the parent shortcut listener.
  canvasEl.value?.focus({ preventScroll: true })
  linkPick.reset()
  selection.clear()
  selectedBoardId.value = null
}
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    if (linkPick.sourceId.value) linkPick.reset()
    selection.clear()
    selectedBoardId.value = null
    return
  }
  // Delete/Backspace removes the selected board element — but never while the
  // keystroke belongs to a text field (editing an element's content, an input…).
  if ((e.key === 'Delete' || e.key === 'Backspace') && selectedBoardId.value && screenVisible.value && !locked.value) {
    const t = e.target as HTMLElement | null
    if (t && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return
    removeBoardElement(props.dashboard.id, selectedBoardId.value)
    selectedBoardId.value = null
  }
}

// While a pick is active (link drag/menu OR "Group with…"), a full-canvas overlay
// captures pointer events — without it, a widget's sandboxed iframe would swallow
// the move/release and the pick would never resolve. The target is found by
// geometry (which box contains the pointer), not elementFromPoint.
const linkPicking = computed(() => !!linkPick.sourceId.value)
// The shield is also up during the "Group with…" / "Join with…" multi-select so
// clicks anywhere on a widget (even over its iframe) toggle selection.
const picking = computed(() => linkPicking.value || selection.selecting.value)
const linkDragging = computed(() => linkPick.dragging.value)

// The canvas point as fractions (0..1), or null when unmeasured / off-canvas.
function canvasPoint(clientX: number, clientY: number): { x: number; y: number } | null {
  const el = canvasEl.value
  if (!el) return null
  const rect = el.getBoundingClientRect()
  // Scroll offsets are in SCREEN pixels, like the rect — the zoom lives on the
  // content layer inside the scroller — so divide once, at the end, to land in
  // the canvas's own coordinate space. This is the single conversion the whole
  // subtree uses (drag, resize, hit-testing, collab cursors), which is why zoom
  // needs no special case anywhere else.
  const z = zoom.value
  return {
    x: (clientX - rect.left + el.scrollLeft) / z,
    y: (clientY - rect.top + el.scrollTop) / z
  }
}

function pointFrac(clientX: number, clientY: number): { fx: number; fy: number } | null {
  const pt = canvasPoint(clientX, clientY)
  if (!pt || !size.value.w || !size.value.h) return null
  return { fx: pt.x / size.value.w, fy: pt.y / size.value.h }
}


// Free, visible widget under the pointer (members live inside groups, not on
// the canvas, so they're excluded). Used by link-pick and multi-select.
// While reflowing, boxes are laid out by pixel rects — fraction geometry would
// miss/mis-hit, so prefer those rects when present.
function widgetAt(clientX: number, clientY: number): string | null {
  const ws = visibleFreeWidgets.value
  if (reflow.value) {
    const pt = canvasPoint(clientX, clientY)
    if (!pt) return null
    const rects = reflowRects.value
    for (let i = ws.length - 1; i >= 0; i--) {
      const w = ws[i]
      if (!w) continue
      const r = rects.get(w.id)
      if (r && pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h) return w.id
    }
    return null
  }
  const p = pointFrac(clientX, clientY)
  if (!p) return null
  for (let i = ws.length - 1; i >= 0; i--) {
    const w = ws[i]
    if (w && p.fx >= w.fx && p.fx <= w.fx + w.fw && p.fy >= w.fy && p.fy <= w.fy + w.fh) return w.id
  }
  return null
}

function onPickMove(e: PointerEvent) {
  if (linkPick.dragging.value) linkPick.movePointer(e.clientX, e.clientY)
}
// Multi-select uses click (not pointerup) so the context-menu click that
// entered the mode — whose pointerup can land on the freshly-mounted shield —
// does not immediately unselect the seed widget.
function onSelectionClick(e: MouseEvent) {
  if (!selection.selecting.value) return
  const wid = widgetAt(e.clientX, e.clientY)
  if (wid) selection.toggle(wid)
}
function onPickUp(e: PointerEvent) {
  if (selection.selecting.value) return
  // Link pick.
  const tid = widgetAt(e.clientX, e.clientY)
  if (tid && tid !== linkPick.sourceId.value) linkPick.choose(tid)
  else linkPick.reset()
  linkPick.endDrag()
}

// Lines between wired widgets (both endpoints on this screen). Drawn behind the
// widgets; purely cosmetic, no interaction. Each runs from one box's edge to the
// other's (see edgeSegment) and carries arrowheads for the way its code sends.
//
// Which way a wire sends depends only on its code, never on geometry — a separate
// computed, so a drag (which re-runs linkLines every frame) doesn't re-scan code.
const wireDirections = computed(() => {
  const m = new Map<string, WireDirection>()
  for (const l of links.value) {
    const code = activeLinkCode(l)
    if (code) m.set(l.id, wireDirection(code, l.bidirectional))
  }
  return m
})

const linkLines = computed(() => {
  const w = size.value.w
  const h = size.value.h
  if (!w || !h) return []
  // Reflow lays boxes out by the flow engine, not their fractions, so the
  // fraction-based anchors below would be wrong — drop the cosmetic lines there.
  if (reflow.value) return []
  // A link endpoint may be a grouped member, which has no canvas position — in
  // that case anchor the line to the member's GROUP box instead.
  const idx = byId.value
  const box = (id: string): Rect | null => {
    const wd = idx.get(id)
    if (!wd) return null
    const r = wd.groupId ? groups.value.find((gr) => gr.id === wd.groupId) : wd
    return r ? { x: r.fx * w, y: r.fy * h, w: r.fw * w, h: r.fh * h } : null
  }
  const out: WireLine[] = []
  for (const l of links.value) {
    const a = box(l.sourceWidgetId)
    const b = box(l.targetWidgetId)
    if (!a || !b) continue
    const seg = edgeSegment(a, b)
    if (!seg) continue // overlapping boxes: nothing of the line would show
    const dir = wireDirections.value.get(l.id)
    out.push({
      id: l.id,
      // "Live" = actually wiring events: enabled AND has generated code. A just-
      // created, not-yet-described link is drawn faint/dashed until it does.
      live: l.enabled && !!dir,
      // Arrowheads only on a live wire: one without code carries nothing either way.
      ab: l.enabled && !!dir?.ab,
      ba: l.enabled && !!dir?.ba,
      targetId: l.targetWidgetId,
      ...seg
    })
  }
  return out
})

// Where every widget in the account lives, for resolving a Link endpoint that isn't
// on THIS screen (linkLines' anchor() only knows this screen's widgets). First
// dashboard/workspace found wins — a widget id is unique across the account.
const globalWidgetLocation = computed(() => {
  const m = new Map<string, { title: string, dashboardId: string, workspaceId: string }>()
  for (const ws of workspaces.value) {
    for (const d of ws.dashboards) {
      for (const w of d.widgets) {
        if (!m.has(w.id)) m.set(w.id, { title: w.title, dashboardId: d.id, workspaceId: ws.id })
      }
    }
  }
  return m
})

// Enabled links with exactly one endpoint on this screen — nothing to draw a line
// between (linkLines skips them), but the local widget still gets a small edge badge
// pointing at where the wiring actually goes (see WidgetBox.vue's off-screen-links
// prop). Keyed by the LOCAL free-widget id; a local endpoint that's a grouped member
// is skipped — grouped widgets render inside GroupBox with no box of their own to
// anchor a badge to.
// ONE shared empty array for the (overwhelmingly common) widget with no off-screen
// links. A fresh `[]` per widget per render is never `Object.is`-equal to the last
// one, so Vue saw changed props for EVERY box on every canvas render — which is every
// frame of a drag, because the geometry a drag writes invalidates the canvas itself.
// One allocation turned a one-box gesture into N box re-renders per frame.
const NO_LINKS: OffScreenLinkEntry[] = []

const offScreenLinksByWidget = computed(() => {
  const map = new Map<string, OffScreenLinkEntry[]>()
  const idx = byId.value
  for (const l of links.value) {
    if (!l.enabled) continue
    const localIsSource = idx.has(l.sourceWidgetId)
    const localIsTarget = idx.has(l.targetWidgetId)
    if (localIsSource === localIsTarget) continue // both here (drawn as a line) or neither here
    const localId = localIsSource ? l.sourceWidgetId : l.targetWidgetId
    if (idx.get(localId)?.groupId) continue
    const otherId = localIsSource ? l.targetWidgetId : l.sourceWidgetId
    const loc = globalWidgetLocation.value.get(otherId)
    const entry = {
      linkId: l.id,
      otherId,
      otherTitle: loc?.title ?? t('links.unknownWidget'),
      otherDashboardId: loc?.dashboardId ?? '',
      otherWorkspaceId: loc?.workspaceId ?? ''
    }
    const list = map.get(localId)
    if (list) list.push(entry)
    else map.set(localId, [entry])
  }
  return map
})

// Widgets with at least one LIVE wire (enabled, generated) touching them: their link
// port stays visible and pings when a wire delivers (WidgetBox). One Set per canvas
// render, and a boolean prop per box — the same reason NO_LINKS exists above.
const wiredWidgetIds = computed(() => {
  const ids = new Set<string>()
  for (const l of links.value) {
    if (!l.enabled || !activeLinkCode(l)) continue
    ids.add(l.sourceWidgetId)
    ids.add(l.targetWidgetId)
  }
  return ids
})

// The live line drawn while dragging from a widget's rhombus port: from the
// source widget's bottom-centre to the current cursor (mapped to canvas coords).
const dragLine = computed(() => {
  if (reflow.value) return null
  if (!linkPick.dragging.value || !linkPick.sourceId.value) return null
  const src = props.dashboard.widgets.find((w) => w.id === linkPick.sourceId.value)
  const el = canvasEl.value
  if (!src || !el) return null
  const rect = el.getBoundingClientRect()
  return {
    x1: (src.fx + src.fw / 2) * size.value.w,
    y1: (src.fy + src.fh) * size.value.h,
    x2: linkPick.pointer.value.x - rect.left,
    y2: linkPick.pointer.value.y - rect.top
  }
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

// ---- Small-screen reflow (Appearance → Minimum widget width) ----------------
// When the canvas is too narrow to keep every box above the configured minimum
// width, the free canvas gives way to a wrapping flex layout: each box renders
// from a flow-computed rect (see computeFlowLayout) instead of its fractions.
const { prefs, effectivePrefs } = useAppearance()
const minWidgetWidthPx = computed(() => MIN_WIDGET_WIDTHS[prefs.value.minWidgetWidth] ?? 0)
// Backdrop reads the GATED prefs: the non-default patterns and the aurora are
// Supporter/Sponsor features, and this is where they turn into pixels.
const canvasPattern = computed(() => effectivePrefs.value.canvasPattern)
const canvasAurora = computed(() => effectivePrefs.value.canvasAurora)
const canvasVignette = computed(() => effectivePrefs.value.canvasVignette)

// Phones ALWAYS reflow, whatever the width pref says. Screens are overwhelmingly
// authored on a desktop, and projecting one of those onto a handset as a free
// canvas produces a grid of unreadable slivers with no way to scroll to the rest.
// The pref stays in charge of the in-between sizes (a narrowed desktop window, a
// tablet); on a phone the wrapping stack is the only layout that works, so `off`
// disables the width-driven reflow, not the device-driven one.
const { isPhone, viewportRevision } = usePhoneLayout()
// Below this the flow can't keep two columns anyway, and forcing a wider minimum
// would make a lone box overflow its row. Only used when the pref is `off`.
const PHONE_FALLBACK_MIN_W = 240
const flowMinWidth = computed(() => minWidgetWidthPx.value || (isPhone.value ? PHONE_FALLBACK_MIN_W : 0))

// Reflow on phones, and on narrow viewports where free-canvas boxes would render
// below the minimum width (the rule itself lives in layout.ts, next to the engine
// it switches on).
const reflow = computed(() =>
  shouldReflow({
    canvasW: size.value.w,
    minWidth: minWidgetWidthPx.value,
    isPhone: isPhone.value,
    items: topLevelItems.value
  })
)

// Board elements that take a slot in the phone stack: the ones carrying content
// of their own (a photo, a video, a note). The free canvas is the only layout
// where a bare shape or a connector arrow means anything — see
// boardElementHasContent — so decoration keeps sitting reflow out, while media
// inserted on a phone stays visible ON that phone instead of only on a desktop.
const stackedBoardElements = computed(() =>
  reflow.value ? boardElements.value.filter(boardElementHasContent) : []
)

// The flow layout (rects by id + total content height), recomputed only while
// reflowing. Boxes read their rect from the context; the height sizes the scroller.
// Heights and stack order come from the screen's PHONE-ONLY overrides when it has
// them (mobileFh / mobileOrder) so small-screen edits never touch the desktop
// geometry the same items render from on a big screen.
const flow = computed(() => {
  if (!reflow.value) return { rects: new Map(), height: 0 }
  const items: FlowItem[] = [
    ...topLevelItems.value.map((it) => ({
      id: it.id, fx: it.fx, fy: it.fy, fw: it.fw, fh: it.fh, mobileFh: it.mobileFh,
      // A parked widget stays an icon here too — see computeFlowLayout.
      tiled: it.tiled
    })),
    // Annotations have no phone height override of their own; they flow at their
    // canvas proportions, like any box the user hasn't resized on a phone.
    ...stackedBoardElements.value.map((el) => ({ id: el.id, fx: el.fx, fy: el.fy, fw: el.fw, fh: el.fh }))
  ]
  return computeFlowLayout(items, size.value.w, flowMinWidth.value, {
    canvasH: size.value.h,
    order: props.dashboard.mobileOrder
  })
})
const reflowRects = computed(() => flow.value.rects)

const allowXScroll = computed(() => canvasScrollEnabled(props.dashboard.allowXScroll))
const allowYScroll = computed(() => canvasScrollEnabled(props.dashboard.allowYScroll))

// Canvas zoom. Forced back to 100% while reflowing: the phone stack is a
// single column sized to the viewport, so scaling it is either a horizontal
// scrollbar or a wasted margin — never what "zoom" is being asked for there.
const zoom = computed(() => (reflow.value ? 1 : clampCanvasZoom(props.dashboard.zoom)))

const contentSize = computed(() =>
  // Board elements live in the same fraction space as boxes — a note dragged
  // past the fold has to grow the paper the same way a widget does, or the
  // annotation sits in unscrollable overflow. SharedScreenView already unions
  // both layers; the live canvas has to match.
  contentExtents([...topLevelItems.value, ...boardElements.value], size.value, {
    allowX: allowXScroll.value,
    allowY: allowYScroll.value
  })
)

const canvasOverflowClass = computed(() => {
  // Reflowing, the stack is as tall as it needs to be and always scrolls — a
  // screen built on a desktop unrolls into a column that can run many viewports
  // long. `overscroll-contain` keeps that scroll from chaining into the document
  // (pull-to-refresh yanking the whole app away mid-read), and `touch-pan-y`
  // hands vertical panning to the compositor while leaving horizontal gestures
  // for the screen/workspace swipes.
  if (reflow.value) return 'overflow-y-auto overflow-x-hidden overscroll-contain touch-pan-y'
  if (allowXScroll.value && allowYScroll.value) return 'overflow-auto'
  if (allowXScroll.value) return 'overflow-x-auto overflow-y-hidden'
  if (allowYScroll.value) return 'overflow-y-auto overflow-x-hidden'
  return 'overflow-hidden'
})

// How far content must reach past the viewport before it counts as overflow.
// Anything closer is rounding (fractions × size carry float noise, zoom divides
// the viewport into a non-integer length) — see scrollContentStyle.
const SCROLL_SLACK_PX = 1

const scrollContentStyle = computed(() => {
  if (reflow.value) return { width: '100%', minWidth: '100%', minHeight: '100%' }
  const cs = contentSize.value
  const z = zoom.value
  const vw = size.value.w
  const vh = size.value.h
  // This layer must never be bigger than the scrollport unless something really
  // sits past the fold, because the canvas measures itself from the scrollport:
  // one stray pixel of overflow brings up a scrollbar, the scrollbar shrinks
  // clientWidth/clientHeight, every box re-derives from the smaller size, the
  // overflow is gone, the scrollbar goes, and the next measure starts it all
  // over — the screen and its widgets vibrating, one relayout per frame. That
  // pixel used to come from `Math.ceil` over float noise ((fx + fw) * w landing
  // at 1000.0000001 → 1001px), from ceil(viewport / zoom) * zoom overshooting
  // the scrollport, and from the boxes' own overhang (edge grips and the link
  // port straddle the border, a box mid-glide is still at its old size).
  //
  // So: covering the screen is a percentage, which resolves against the exact
  // (fractional) scrollport of this out-of-flow layer's containing block — not
  // a rounded clientWidth. A pixel length is used only when the content runs
  // past the viewport by more than the slack, i.e. on a real scroll. And
  // `overflow: clip` keeps descendants' overhang out of the scrollable area:
  // the scroll extent is this layer's box, which the code above decides, never
  // a grip or a tooltip that happens to poke past the last widget. Divided by
  // zoom so scale() still reaches every edge.
  const cover = `${100 / z}%`
  const axis = (enabled: boolean, content: number, viewport: number) => {
    if (!enabled || !viewport) return cover
    return content - viewport / z > SCROLL_SLACK_PX ? `${Math.ceil(content)}px` : cover
  }
  return {
    // Out of flow, so the explicit length is the size — the boxes cannot
    // shrink-wrap this layer back down to themselves.
    position: 'absolute' as const,
    top: '0',
    left: '0',
    width: axis(allowXScroll.value, cs.w, vw),
    height: axis(allowYScroll.value, cs.h, vh),
    minWidth: cover,
    minHeight: cover,
    overflow: 'clip' as const,
    // Left off entirely at 100% rather than written as scale(1): a transform
    // makes this element the containing block for any fixed-position descendant,
    // and the default path should keep behaving exactly as it always has.
    transform: z === 1 ? undefined : `scale(${z})`,
    transformOrigin: '0 0'
  }
})

// ---- Live collaboration ----------------------------------------------------
// Declared HERE, below `reflow`, and not up with the other pointer helpers:
// useCollabSession watches its `enabled` getter immediately, so a `collabLive`
// defined above `reflow` reads it inside its own temporal dead zone and throws
// on mount.
// Cursors ride the session's private channel, in the SAME 0..1 fraction space
// the canvas already stores widget geometry in — so nothing needs converting and
// a pointer lands beside the same widget on a phone and a 4K monitor.
//
// `enabled: screenVisible` is the cost model, not an optimisation: off-screen
// screens stay MOUNTED in this app, so without it every screen in every
// workspace would be streaming pointers. Presence keeps running either way (your
// avatar stays in the tab, dimmed) — that asymmetry lives in useCollabSession.
const collab = useScreenCollab()
const collabScreens = useCollabScreens()
const collabSessionId = computed(() => collab.sessionForScreen(props.dashboard.id)?.id ?? null)
// Owner invite dialog — same CollabInviteModal the screen-tab menu opens.
// Guests never host; their tab menu is Keep copy / Leave instead.
const collabInviteOpen = ref(false)
const collabSession = computed(() => collab.sessionForScreen(props.dashboard.id))
const isCollabGuest = computed(
  () => !!props.dashboard.collabId && !props.dashboard.collabOwned
)
// Reflow throws fraction geometry away entirely (the same rule that makes
// linkLines return [] on a phone), so a cursor drawn from fractions would land
// on nothing.
const collabLive = computed(() => screenVisible.value && !reflow.value)
const collabRoom = useCollabSession(collabSessionId, { enabled: collabLive })
const collabCursors = computed(() => (collabLive.value ? collabRoom.cursors.value : []))

function onCollabPointerMove(e: PointerEvent) {
  if (!collabSessionId.value || !collabLive.value) return
  const p = pointFrac(e.clientX, e.clientY)
  if (p) collabRoom.sendCursor(p.fx, p.fy)
}

// Pan the canvas while a drag rides its edge, so a box can travel to a part of
// the screen that isn't visible yet — a stack taller than the viewport while
// reflowing, and on the free canvas any screen with a scroll axis enabled. The
// pointer can only ever reach the edge of the window, so without this the
// reachable area IS the viewport and a scrollable canvas is only scrollable to
// look at, not to build on.
const EDGE_SCROLL_ZONE = 48
const EDGE_SCROLL_STEP = 14

/** Scroll one step toward whichever edge `client` is riding. Returns true when
 *  the canvas actually moved — the drag loop keeps panning on that answer, and
 *  a canvas already at its end reports false rather than spinning. */
// The drag loop asks every frame, and the canvas does not move during a drag — but a
// rect read on a frame whose layout the drag just dirtied is a forced layout, forty
// times per drag (measured: a third of the drag's script time). One reading per 100ms.
let edgeRect: DOMRect | null = null
let edgeRectAt = 0
function edgeAutoScroll(clientX: number, clientY: number): boolean {
  const el = canvasEl.value
  if (!el) return false
  const now = performance.now()
  if (!edgeRect || now - edgeRectAt > 100) {
    edgeRect = el.getBoundingClientRect()
    edgeRectAt = now
  }
  const rect = edgeRect
  const step = (near: boolean, far: boolean) =>
    near ? -EDGE_SCROLL_STEP : far ? EDGE_SCROLL_STEP : 0
  const dx = step(clientX < rect.left + EDGE_SCROLL_ZONE, clientX > rect.right - EDGE_SCROLL_ZONE)
  const dy = step(clientY < rect.top + EDGE_SCROLL_ZONE, clientY > rect.bottom - EDGE_SCROLL_ZONE)
  if (!dx && !dy) return false
  const beforeX = el.scrollLeft
  const beforeY = el.scrollTop
  el.scrollBy({ left: dx, top: dy })
  return el.scrollLeft !== beforeX || el.scrollTop !== beforeY
}

// What the user is looking at, in content pixels: the scroll offset and the
// viewport, both divided by the zoom (scroll offsets are SCREEN pixels, like
// canvasPoint's). The fullscreen / maximize overlays fill this, so they meet the
// four corners of the screen at 50% and 200% alike — filling `size` from the
// origin covered a quarter of a zoomed-out screen and ran off a zoomed-in one.
//
// Scroll is read once it SETTLES rather than per frame: the only readers are
// boxes with an overlay open, and a fullscreen box chasing every scroll frame
// through its geometry transition would just smear. Zoom changes re-read it
// after the layer has rescaled (the browser clamps the offset as it shrinks).
const scrollPos = ref({ x: 0, y: 0 })
let scrollSettle: ReturnType<typeof setTimeout> | undefined
function readScroll() {
  const el = canvasEl.value
  if (!el) return
  if (el.scrollLeft !== scrollPos.value.x || el.scrollTop !== scrollPos.value.y) {
    scrollPos.value = { x: el.scrollLeft, y: el.scrollTop }
  }
}
function onCanvasScroll() {
  if (scrollSettle) clearTimeout(scrollSettle)
  scrollSettle = setTimeout(readScroll, 120)
}
watch(zoom, () => { void nextTick(readScroll) })
onBeforeUnmount(() => { if (scrollSettle) clearTimeout(scrollSettle) })

const view = computed(() => {
  const z = zoom.value
  return {
    x: scrollPos.value.x / z,
    y: scrollPos.value.y / z,
    w: size.value.w / z,
    h: size.value.h / z
  }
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
  edgeAutoScroll
})

// Placement (useDashboards bounds) follows the screen the user is looking at.
// Every mounted canvas used to write the same slot, so a background screen's
// measurement replaced the one new widgets are laid out against.
function publishSize(w: number, h: number) {
  if (!workspaceActive.value || !props.active) return
  setCanvasSize(w, h)
}

function measure() {
  const el = canvasEl.value
  if (!el) return
  const w = el.clientWidth
  const h = el.clientHeight
  // A zero reading is never the truth about a canvas that widgets are laid out on —
  // it is a detached element, a display:none ancestor, or a ResizeObserver firing for
  // a subtree the browser has stopped rendering. Adopting it re-derives every widget's
  // pixel geometry from a zero box and then again from the real one a frame later:
  // a full relayout of the screen, twice, for no change. Keep the last good size.
  if (!w || !h) return
  size.value = { w, h }
  publishSize(w, h)
}

// Mobile browsers report stale element sizes for a frame or two around a
// rotation, and a tab that has been backgrounded (phone locked, app switched)
// often comes back having resized while it was hidden — in both cases the
// ResizeObserver either fires against the old viewport or was throttled away
// entirely, leaving every box sized for a screen that no longer exists. Take a
// fresh reading after the next two frames, once layout has settled.
let settleRaf: number | null = null
function remeasureSettled() {
  if (settleRaf !== null) cancelAnimationFrame(settleRaf)
  settleRaf = requestAnimationFrame(() => {
    settleRaf = requestAnimationFrame(() => {
      settleRaf = null
      measure()
    })
  })
}

function onVisibilityChange() {
  if (document.visibilityState === 'visible') remeasureSettled()
}

// Rotating (or flipping between phone and desktop layout) invalidates every
// cached pixel size on the canvas.
watch(viewportRevision, remeasureSettled)

// Toggling a scroll axis swaps overflow:hidden ↔ overflow:auto, which can
// change clientWidth/clientHeight by a scrollbar. Remeasure so the next
// contentExtents pass is against the real scrollport, not the pre-toggle one.
watch([allowXScroll, allowYScroll], () => remeasureSettled())

// ---- a panel sliding open: one relayout, not one per frame -------------------------
//
// In push mode a side panel takes its width from the app column over a 200ms width
// transition, so the canvas shrinks a little every frame. Measuring each of those
// frames re-derived every box's pixel rect a dozen times, retargeting each box's own
// 300ms glide and resizing every widget iframe on every frame of the slide — on a
// production build, 72 iframes resized about eight times each per panel open, and
// three of every four frames dropped.
//
// The final width is known the moment the panels' width changes (push mode subtracts
// exactly that from the column), so it is adopted at once: the boxes start their one
// glide to where they will end up while the panel slides in beside them, and the
// ResizeObserver readings of the frames in between are ignored. One true measurement
// follows the slide, in case the prediction was off (a panel evicted by the overflow
// rule, overlay forced on mid-slide). A panel-edge resize drag is not a slide and keeps
// tracking the pointer live.
const { openPanelsWidth, overlayActive, isResizing: panelResizing } = usePanelBehavior()
const PANEL_SLIDE_MS = 200
let measureHold: ReturnType<typeof setTimeout> | null = null
function endMeasureHold() {
  measureHold = null
  measure()
}
watch(openPanelsWidth, (next, prev) => {
  const delta = next - prev
  if (!delta || overlayActive.value || panelResizing.value || !canvasEl.value) return
  if (measureHold) clearTimeout(measureHold)
  // A screen that is not on display keeps the size it has: re-deriving its boxes and
  // resizing its live iframes for a panel nobody can see it beside is pure cost (two
  // thirds of the iframe resizes a panel open caused). It measures when it is shown.
  if (!props.active) {
    measureHold = setTimeout(() => { measureHold = null }, PANEL_SLIDE_MS + 80)
    return
  }
  const { w, h } = size.value
  if (w - delta > 0 && h > 0) {
    size.value = { w: w - delta, h }
    publishSize(w - delta, h)
  }
  measureHold = setTimeout(endMeasureHold, PANEL_SLIDE_MS + 80)
})
// A size measured while this canvas was off-screen stayed on its own boxes, but
// publishSize withheld it from the shared placement slot. The moment this canvas
// is the one on display, that box has to be published: ResizeObserver will not
// report a size that did not change, and a widget placed before the settled
// reading below would otherwise land against the previous screen's dimensions.
watch([workspaceActive, () => props.active], ([ws, screen]) => {
  if (!ws || !screen) return
  // A panel slide this canvas skipped is still in flight, so its local size is the
  // pre-slide box. Publishing that would replace the width the screen on display
  // already adopted; the settled reading picks up the real one.
  if (!measureHold) {
    const { w, h } = size.value
    if (w > 0 && h > 0) publishSize(w, h)
  }
  remeasureSettled()
})

let observer: ResizeObserver | null = null

onMounted(() => {
  // Observer-first: the ResizeObserver's first notification arrives right after the
  // next layout, where the clientWidth/clientHeight reads are free. Reading them here,
  // in the mounted hook, forced a style and layout pass over the half-built workspace
  // (a cold-boot trace charged 85ms of the first render's task to that one read). The
  // size is seeded from the last known canvas meanwhile, and boxes stay invisible
  // until a real measurement, so nothing is laid out twice or shifts.
  if (canvasEl.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => { if (!measureHold) measure() })
    observer.observe(canvasEl.value)
    // Under the splash the document is still being built and the read would force the
    // pass; the observer's first notification follows the first layout instead. Once the
    // boot is over (a screen added later, a canvas remounting) the tree is clean and the
    // read is cheap — take it now so the first paint already has the right size.
    if (!bootSplashUp()) measure()
  } else {
    measure()
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pageshow', remeasureSettled)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('dragenter', onGlobalDragEnter)
  window.addEventListener('dragover', onGlobalDragOver)
  window.addEventListener('dragleave', onGlobalDragLeave)
  window.addEventListener('drop', onGlobalDrop)
  window.addEventListener('paste', onGlobalPaste)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  if (measureHold) {
    clearTimeout(measureHold)
    measureHold = null
  }
  if (settleRaf !== null) {
    cancelAnimationFrame(settleRaf)
    settleRaf = null
  }
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('pageshow', remeasureSettled)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('dragenter', onGlobalDragEnter)
  window.removeEventListener('dragover', onGlobalDragOver)
  window.removeEventListener('dragleave', onGlobalDragLeave)
  window.removeEventListener('drop', onGlobalDrop)
  window.removeEventListener('paste', onGlobalPaste)
  clearDropPreview()
})

/**
 * Read-only, for either of the two reasons the canvas has.
 *
 * A viewer on a live shared screen is stopped by the SAME mechanism as a locked
 * screen — one behaviour to reason about, one to test, and the drag engine's
 * existing `blocked()` gate gives it for free. What a viewer gets that a locked
 * screen doesn't is a way out: the role chip's "Ask to edit".
 */
const collabViewer = computed(() =>
  !!props.dashboard.collabId && !collabScreens.canWrite(props.dashboard.collabId)
)
const locked = computed(() => !!props.dashboard.locked || collabViewer.value)
const fileDragging = ref(false)
const imageDropUploading = ref(false)

// Drop shield: while a library row is being dragged onto the active screen, a
// full-canvas overlay captures drag events above widget iframes. HTML5 DnD over
// sandboxed iframes forces expensive cross-process compositing and feels laggy.
const showDropShield = computed(() => props.active && (libraryDragging.value || fileDragging.value))

// Drop-preview ghost — positioned via direct DOM writes (rAF-coalesced) so
// dragover doesn't tick Vue's reactivity every pointer event.
const dropPreviewEl = ref<HTMLElement | null>(null)
let pendingDrop: { x: number; y: number } | null = null
let dropPreviewRaf: number | null = null

function paintDropPreview() {
  dropPreviewRaf = null
  const el = dropPreviewEl.value
  const host = canvasEl.value
  const at = pendingDrop
  if (!el || !host || !at) return
  const pt = canvasPoint(at.x, at.y)
  if (!pt) return
  const x = Math.max(0, Math.min(pt.x - DEFAULT_PX.w / 2, contentSize.value.w - DEFAULT_PX.w))
  const y = Math.max(0, Math.min(pt.y - DEFAULT_PX.h / 2, contentSize.value.h - DEFAULT_PX.h))
  el.style.transform = `translate(${x}px, ${y}px)`
}

function scheduleDropPreview(clientX: number, clientY: number) {
  pendingDrop = { x: clientX, y: clientY }
  if (dropPreviewRaf === null) dropPreviewRaf = requestAnimationFrame(paintDropPreview)
}

function clearDropPreview() {
  pendingDrop = null
  if (dropPreviewRaf !== null) {
    cancelAnimationFrame(dropPreviewRaf)
    dropPreviewRaf = null
  }
}

function hasFileDrag(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files')
}

function droppedFiles(e: DragEvent): File[] {
  return Array.from(e.dataTransfer?.files ?? [])
}

function isPointInsideCanvas(e: DragEvent): boolean {
  const el = canvasEl.value
  if (!el) return false
  const rect = el.getBoundingClientRect()
  return e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom
}

function onDragEnter(e: DragEvent) {
  if (hasFileDrag(e)) fileDragging.value = true
}

function onDragLeave(e: DragEvent) {
  clearDropPreview()
  if (!isPointInsideCanvas(e)) fileDragging.value = false
}

function onGlobalDragEnter(e: DragEvent) {
  if (props.active && hasFileDrag(e)) fileDragging.value = true
}

function onGlobalDragOver(e: DragEvent) {
  if (props.active && hasFileDrag(e)) fileDragging.value = true
}

function onGlobalDragLeave(e: DragEvent) {
  const outsideWindow =
    e.clientX <= 0 ||
    e.clientY <= 0 ||
    e.clientX >= window.innerWidth ||
    e.clientY >= window.innerHeight
  if (outsideWindow) fileDragging.value = false
}

function onGlobalDrop() {
  fileDragging.value = false
}

// Files dropped or pasted on the canvas: each becomes a File widget (the host's viewer and
// editor over one of the widget's own files — images, video, MP3, PDF, Word, Excel). The
// bytes go to private storage, or stay on the device in privacy mode (~/widgets/assetStore).
async function handleFileDrop(files: File[], at: { x: number; y: number }) {
  const usable = files.filter((f) => !!assetKindOf(f))
  if (!usable.length) {
    notify({ level: 'warn', title: t('files.drop.unsupported'), force: true })
    return
  }

  if (imageDropUploading.value) return
  imageDropUploading.value = true
  let failed = 0
  let lastError = ''
  try {
    for (const [index, file] of usable.entries()) {
      try {
        const pointer = await putAsset(file, { name: file.name })
        const offset = index * 28
        const ok = await addFileWidget({
          tree: fileWidgetTree(pointer),
          at: { x: at.x + offset, y: at.y + offset },
          size: fileWidgetSize(pointer.kind)
        }, props.dashboard.id)
        if (!ok) failed++
      } catch (err) {
        if (err instanceof AssetStoreError && err.code === 'signed-out') {
          // Claims can lag the live session by a beat — only prompt when truly signed out.
          if (!auth.isAuthenticated.value) openAuth('email')
          notify({ level: 'info', title: t('files.drop.signIn'), force: true })
          return
        }
        failed++
        lastError = assetErrorMessage(err, t, file.name)
      }
    }
  } finally {
    imageDropUploading.value = false
  }
  if (failed) notify({ level: 'error', title: failed === 1 && lastError ? lastError : t('files.drop.error'), force: true })
}

// The middle of what's on screen, in CONTENT pixels — the space a drop's
// canvasPoint lands in. Scroll offsets and client size are screen pixels, so both
// divide by the zoom; without it a paste at 50% landed mid top-left quarter and
// at 200% on the bottom-right edge.
function visibleCanvasCenter(): { x: number; y: number } | null {
  const el = canvasEl.value
  if (!el) return null
  const z = zoom.value
  return {
    x: (el.scrollLeft + el.clientWidth / 2) / z,
    y: (el.scrollTop + el.clientHeight / 2) / z
  }
}

function onGlobalPaste(e: ClipboardEvent) {
  if (!screenVisible.value || locked.value || isEditablePasteTarget(e.target)) return
  // A screenshot arrives as an image ITEM; a file copied in the OS file manager (a PDF,
  // a spreadsheet) arrives in `files`.
  const images = clipboardImageFiles(e.clipboardData)
  const files = images.length
    ? images
    : Array.from(e.clipboardData?.files ?? []).filter((f) => !!assetKindOf(f))
  if (!files.length) return
  const at = visibleCanvasCenter()
  if (!at) return
  if (!claimDashboardImagePasteEvent(e)) return
  void handleFileDrop(files, at)
}

// Show the copy cursor while a library widget hovers the canvas (and, by calling
// preventDefault, mark the canvas as a valid drop target).
function onDragOver(e: DragEvent) {
  if (e.dataTransfer) e.dataTransfer.dropEffect = locked.value ? 'none' : 'copy'
  if (hasFileDrag(e)) {
    fileDragging.value = true
    return
  }
  if (!locked.value && libraryDragging.value && props.active) scheduleDropPreview(e.clientX, e.clientY)
}

// Drop a dashboard file (image -> Supabase-backed image widget) or a widget dragged
// from the library panel/open widget list, deploying a copy centred on the drop point.
function onDrop(e: DragEvent) {
  endLibraryDrag()
  clearDropPreview()
  fileDragging.value = false

  // A dropped .zip is a screen bundle — the same import the context menu offers, by the
  // gesture people reach for first. Deliberately BEFORE the lock check: an import adds a
  // NEW screen and never touches this one, so the lock that protects this canvas has no
  // say in it (the menu item is enabled on a locked screen for the same reason). It is
  // also the route that still works when a browser refuses to open a file dialog at all.
  const dropped = droppedFiles(e)
  const bundle = dropped.length === 1 && /\.zip$/i.test(dropped[0]!.name) ? dropped[0]! : null
  if (bundle) {
    void importScreen(bundle)
    return
  }

  if (locked.value) return
  const el = canvasEl.value
  if (!el) return
  const pt = canvasPoint(e.clientX, e.clientY)
  if (!pt) return
  const at = { x: pt.x, y: pt.y }

  if (dropped.length || hasFileDrag(e)) {
    // A widget that takes dropped files (ctx.files.onDrop) gets them, added to ITS files;
    // anywhere else each file becomes a File widget.
    const target = dropped.length ? fileDropTargetAt(e.clientX, e.clientY) : null
    if (target) {
      void target(dropped).catch((err: unknown) => {
        notify({ level: 'error', title: err instanceof Error && err.message ? err.message : t('files.drop.error'), force: true })
      })
      return
    }
    void handleFileDrop(dropped, at)
    return
  }

  const payload = readDrop(e)
  if (!payload) return
  if (payload.kind === 'library') {
    const entry = library.value.find((x) => x.id === payload.id)
    if (entry) void deployFromLibrary(entry, at)
  } else {
    void deployFromWidget(payload.id, at)
  }
}

// Whiteboard annotation layer: freeform board elements (text, notes, shapes,
// lines) rendered natively over/under the widgets. Inserted from the canvas
// context menu at the point that was right-clicked (or long-pressed): the
// client coords are captured when the menu opens and converted to canvas
// coords on select, so the element lands under the cursor.
const selectedBoardId = ref<string | null>(null)
// The just-inserted element mounts straight into text editing — type right away,
// no double-click hunt. Cleared as soon as the selection moves elsewhere.
const autoEditBoardId = ref<string | null>(null)
watch(selectedBoardId, (v) => {
  if (v !== autoEditBoardId.value) autoEditBoardId.value = null
})
// Focusing a widget dismisses the annotation selection (and its toolbar) —
// the two selections never coexist, like widget focus vs multi-select.
watch(focusedWidgetId, (v) => {
  if (v) selectedBoardId.value = null
})
const menuClientPoint = ref<{ x: number; y: number } | null>(null)

function insertBoardElement(kind: BoardElementKind, src?: string, opts: { above?: boolean } = {}) {
  const p = menuClientPoint.value
  const at = p ? canvasPoint(p.x, p.y) ?? undefined : undefined
  const id = addBoardElement({ kind, at, src }, props.dashboard.id)
  if (!id) return
  // Part of the same insert, not a second edit — one undo step removes it again.
  if (opts.above) updateBoardElement(props.dashboard.id, id, { above: true }, { withSnapshot: false })
  selectedBoardId.value = id
  // Media has no text to type into — skip the auto-edit handoff.
  autoEditBoardId.value = isBoardMediaKind(kind) ? null : id
}

function pickBoardMediaFile(kind: 'image' | 'video'): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = kind === 'image' ? DASHBOARD_IMAGE_ACCEPT : DASHBOARD_VIDEO_ACCEPT
    input.onchange = () => resolve(input.files?.[0] ?? null)
    // Cancel leaves the dialog with no change event in some browsers — clear
    // after the next tick so a dismissed picker doesn't hang forever.
    input.addEventListener('cancel', () => resolve(null), { once: true })
    input.click()
  })
}

async function insertBoardMedia(kind: 'image' | 'video', opts: { above?: boolean } = {}) {
  const userId = auth.userId.value
  if (!userId) {
    if (!auth.isAuthenticated.value) {
      openAuth('email')
      notify({ level: 'info', title: t('widget.imageDropSignIn'), force: true })
    }
    return
  }
  const file = await pickBoardMediaFile(kind)
  if (!file) return
  const ok = kind === 'image' ? isDashboardImageFile(file) : isDashboardVideoFile(file)
  if (!ok) {
    notify({ level: 'warn', title: t('widget.board.mediaUnsupported'), force: true })
    return
  }
  if (imageDropUploading.value) return
  imageDropUploading.value = true
  try {
    const src = await uploadDashboardImage(file, userId)
    insertBoardElement(kind, src, opts)
  } catch {
    notify({ level: 'error', title: t('widget.imageDropUploadError'), force: true })
  } finally {
    imageDropUploading.value = false
  }
}

// "Generate with Higgsfield…": the modal produces a File, and from there it is the
// same upload + insert as a picked image/video. A video can take minutes, so the
// spot to land on (the right-click point, if any) and the above/under choice are
// captured when the modal opens, not read back when the file arrives.
const higgsfieldOpen = ref(false)
let higgsfieldTarget: { point: { x: number; y: number } | null; above: boolean } = { point: null, above: false }

function openHiggsfield(opts: { above?: boolean } = {}) {
  if (!auth.userId.value) {
    if (!auth.isAuthenticated.value) {
      openAuth('email')
      notify({ level: 'info', title: t('widget.imageDropSignIn'), force: true })
    }
    return
  }
  higgsfieldTarget = { point: menuClientPoint.value, above: !!opts.above }
  higgsfieldOpen.value = true
}

async function onHiggsfieldGenerated(kind: 'image' | 'video', file: File) {
  const userId = auth.userId.value
  if (!userId) return
  try {
    const src = await uploadDashboardImage(file, userId)
    menuClientPoint.value = higgsfieldTarget.point
    insertBoardElement(kind, src, { above: higgsfieldTarget.above })
  } catch {
    notify({ level: 'error', title: t('widget.imageDropUploadError'), force: true })
  }
}

function generateFromPalette() {
  menuClientPoint.value = null
  const occupied = visibleFreeWidgets.value.length > 0 || groups.value.length > 0
  openHiggsfield({ above: occupied })
}

function onInsertBoardKind(kind: BoardElementKind, opts: { above?: boolean } = {}) {
  if (isBoardMediaKind(kind)) void insertBoardMedia(kind, opts)
  else insertBoardElement(kind, undefined, opts)
}

// Insert from a palette (empty screen / quick-insert flash) rather than from the
// context menu. Two things differ from a right-click insert:
//
//  • There is no click point to land on, so clear the one the last right-click
//    left behind — otherwise the element materializes wherever that menu was
//    opened, which may be nowhere near what the user is looking at.
//  • Without a point it lands dead centre, and board elements paint UNDER the
//    widgets: on a screen that already has boxes it would arrive invisible (and,
//    for a note, take the auto-edit focus behind a widget). Something you just
//    asked for has to show up, so a palette insert onto an occupied screen goes
//    above them. Its context menu still sends it back down.
function insertFromPalette(kind: BoardElementKind) {
  menuClientPoint.value = null
  const occupied = visibleFreeWidgets.value.length > 0 || groups.value.length > 0
  onInsertBoardKind(kind, { above: occupied })
}

// Camera / website / app skip the welcome hero: the new box opens on its chat,
// with a one-line draft the user can send or rewrite. The title stays the
// "Widget N" placeholder so the first message still names it.
function startFromPalette(kind: PaletteStarter) {
  const id = addWidget(props.dashboard.id)
  if (!id) return
  useWidgetDraft(() => id).set(t(`widget.paletteStarter.prompt.${kind}`))
  useWidgetView().set(id, 'prompt')
}

// Right-click context menu for the canvas.
const menuItems = computed<ContextMenuItem[][]>(() => [
  [
    {
      label: t('widget.addWidget'),
      icon: 'i-lucide-plus',
      kbds: kbdsFor('add-widget'),
      disabled: locked.value,
      onSelect: () => addWidget(props.dashboard.id)
    },
    {
      label: t('widget.board.insert'),
      icon: 'i-lucide-shapes',
      disabled: locked.value,
      children: [
        ...BOARD_INSERT_MENU.map(({ kind, icon }) => ({
          label: t(`widget.board.${kind}`),
          icon,
          onSelect: () => onInsertBoardKind(kind)
        })),
        {
          label: t('widget.board.generateMenu'),
          icon: 'i-lucide-wand-sparkles',
          onSelect: () => openHiggsfield()
        }
      ]
    },
    {
      label: locked.value ? t('widget.unlockDashboard') : t('widget.lockDashboard'),
      icon: locked.value ? 'i-lucide-lock-open' : 'i-lucide-lock',
      kbds: kbdsFor('toggle-lock'),
      onSelect: () => toggleLock(props.dashboard.id)
    }
  ],
  [
    // Zoom is a VIEW control, so it stays usable on a locked screen and while
    // reflowing it is simply absent — the phone stack has no zoom (see `zoom`).
    {
      label: t('widget.zoomIn'),
      icon: 'i-lucide-zoom-in',
      kbds: kbdsFor('canvas-zoom-in'),
      disabled: reflow.value || zoom.value >= CANVAS_ZOOM_MAX,
      onSelect: () => zoomCanvas(1, props.dashboard.id)
    },
    {
      label: t('widget.zoomOut'),
      icon: 'i-lucide-zoom-out',
      kbds: kbdsFor('canvas-zoom-out'),
      disabled: reflow.value || zoom.value <= CANVAS_ZOOM_MIN,
      onSelect: () => zoomCanvas(-1, props.dashboard.id)
    },
    {
      // Same three labels the WIDGET menu uses for its own zoom — one vocabulary
      // for "make this bigger", whichever "this" the menu was opened on.
      label: t('widget.resetZoom', { pct: Math.round(zoom.value * 100) }),
      icon: 'i-lucide-scan',
      kbds: kbdsFor('canvas-zoom-reset'),
      disabled: reflow.value || zoom.value === CANVAS_ZOOM_DEFAULT,
      onSelect: () => resetCanvasZoom(props.dashboard.id)
    }
  ],
  [
    {
      label: t('widget.allowXScroll'),
      icon: 'i-lucide-unfold-horizontal',
      type: 'checkbox' as const,
      checked: allowXScroll.value,
      disabled: reflow.value,
      onSelect: () => toggleAllowXScroll(props.dashboard.id)
    },
    {
      label: t('widget.allowYScroll'),
      icon: 'i-lucide-unfold-vertical',
      type: 'checkbox' as const,
      checked: allowYScroll.value,
      disabled: reflow.value,
      onSelect: () => toggleAllowYScroll(props.dashboard.id)
    }
  ],
  [
    {
      label: t('header.fullscreen'),
      icon: 'i-lucide-maximize',
      type: 'checkbox' as const,
      checked: fullscreen.value,
      kbds: [...FULLSCREEN_KBDS],
      onSelect: () => { void toggleFullscreen() }
    },
    {
      label: t('header.autohideHeader'),
      icon: 'i-lucide-panel-top-dashed',
      type: 'checkbox' as const,
      checked: autoHide.value,
      kbds: kbdsFor('toggle-header-autohide'),
      onSelect: () => toggleAutoHide()
    },
    {
      label: t('header.autohideWorkspace'),
      icon: 'i-lucide-panel-left-dashed',
      type: 'checkbox' as const,
      checked: railAutoHide.value,
      kbds: kbdsFor('toggle-workspace-autohide'),
      onSelect: () => toggleRailAutoHide()
    },
    {
      label: t('header.showToolbar'),
      icon: 'i-lucide-sliders-horizontal',
      type: 'checkbox' as const,
      checked: trayVisible.value,
      kbds: kbdsFor('toggle-toolbar'),
      onSelect: () => toggleTray()
    }
  ],
  [
    // Down/up the whole screen as a folder — the canvas's counterpart to the Code
    // tab's per-widget source download, and the only door that carries EVERYTHING
    // (history, conversations, settings) rather than the runnable head a publish
    // carries. See app/screens/bundle.ts.
    {
      label: t('widget.bundle.export'),
      icon: 'i-lucide-folder-down',
      disabled: exportingScreen.value || (!props.dashboard.widgets.length && !boardElements.value.length),
      onSelect: () => { void exportScreen(props.dashboard) }
    },
    {
      // Additive and never destructive: the file arrives as a NEW screen, so this
      // stays available on a LOCKED screen — the lock protects this canvas, and an
      // import does not touch it.
      label: t('widget.bundle.import'),
      icon: 'i-lucide-folder-up',
      disabled: importingScreen.value,
      onSelect: () => { void importScreen() }
    }
  ],
  [
    // Same Collaborate live… item as the screen-tab menu, parked with Publish
    // so the two sharing doors stay next to each other on the canvas too.
    ...(!isCollabGuest.value
      ? [{
          // Deliberately NOT disabled for a free account: the dialog it opens
          // shows the feature and routes to the plans. Only a locked screen
          // blocks it — going live on a screen nobody may edit is a contradiction.
          label: collabSession.value
            ? t('collab.manageCount', { count: collabSession.value.memberCount ?? 0 })
            : t('collab.action'),
          icon: 'i-lucide-users',
          disabled: !!props.dashboard.locked && !collabSession.value,
          onSelect: () => { collabInviteOpen.value = true }
        }]
      : []),
    {
      // Same ShareAssetModal the screen-tab / workspace-rail menus open.
      label: t('widget.publishScreen'),
      icon: 'i-lucide-share-2',
      disabled: !props.dashboard.widgets.length,
      onSelect: () => { void shareHost.shareLiveScreen(props.dashboard) }
    },
    {
      label: t('widget.publishWorkspace'),
      icon: 'i-lucide-share-2',
      disabled: !activeWorkspace.value.dashboards.some((d) => d.widgets.length),
      onSelect: () => { void shareHost.shareLiveWorkspace(activeWorkspace.value) }
    }
  ],
  [
    {
      label: t('common.reportBug'),
      icon: 'i-lucide-bug',
      onSelect: () => showReportBugModal()
    },
    {
      label: t('widget.cleanDashboard'),
      icon: 'i-lucide-brush-cleaning',
      color: 'error',
      disabled: locked.value || !props.dashboard.widgets.length,
      onSelect: () => {
        confirmClearOpen.value = true
      }
    },
    {
      label: t('widget.closeScreen'),
      icon: 'i-lucide-x',
      color: 'error',
      // The last remaining screen can't be removed.
      disabled: dashboards.value.length <= 1,
      onSelect: () => {
        confirmRemoveOpen.value = true
      }
    }
  ]
])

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

function onCanvasPointerDownWithPress(e: PointerEvent) {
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

const confirmClearOpen = ref(false)

function confirmClear() {
  clearWidgets(props.dashboard.id)
}

const confirmRemoveOpen = ref(false)
const { closeScreen } = useScreenClose()

async function confirmRemoveDashboard() {
  confirmRemoveOpen.value = false
  await closeScreen(props.dashboard)
}

// Single-widget removal. Every removal path (header close button, widget context
// menu, the remove-widget shortcut) funnels through WidgetBox's `remove` emit.
// Phones keep a confirm modal (easy to mis-tap the close control); desktop closes
// immediately and offers a short undo toast — same undo stack the toolbar uses.
const pendingRemove = ref<Widget | null>(null)
const closingWidgetIds = ref<string[]>([])

function showWidgetClosedToast(widget: Widget, saved: boolean) {
  // Horizontal puts Undo beside the close control; items-start + flex-col-reverse
  // restore the original top-aligned trash/X and stack Undo under X next to the
  // description (DOM order is Undo then Close, so reverse puts X on top).
  toast.add({
    title: t('widget.widgetClosedToast', { name: widget.title || t('widget.untitledWidget') }),
    description: saved ? t('widget.widgetClosedToastSaved') : undefined,
    icon: 'i-lucide-trash-2',
    color: 'neutral',
    duration: 5000,
    orientation: 'horizontal',
    ui: {
      root: 'items-start',
      description: 'text-xs text-muted',
      actions: 'flex-col-reverse items-end gap-1.5'
    },
    actions: [
      {
        label: t('header.toolbar.undo'),
        icon: 'i-lucide-undo-2',
        color: 'neutral',
        variant: 'outline',
        onClick: async () => { await undo() }
      }
    ]
  })
}

function widgetIsClosing(id: string): boolean {
  return closingWidgetIds.value.includes(id)
}

async function closeWidget(widget: Widget, showToast = false) {
  if (widgetIsClosing(widget.id)) return
  closingWidgetIds.value.push(widget.id)
  const saved = await widgetHasContent(widget.id).catch(() => false)
  if (
    import.meta.client
    && !(typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  ) {
    await new Promise(resolve => window.setTimeout(resolve, CLOSE_MOTION_MS))
  }
  removeWidget(props.dashboard.id, widget.id)
  closingWidgetIds.value = closingWidgetIds.value.filter(id => id !== widget.id)
  if (showToast) showWidgetClosedToast(widget, saved)
}

function requestRemoveWidget(widget: Widget) {
  if (isPhone.value) {
    pendingRemove.value = widget
    return
  }
  void closeWidget(widget, true)
}

async function confirmRemoveWidget() {
  const widget = pendingRemove.value
  pendingRemove.value = null
  if (widget) await closeWidget(widget)
}
</script>

<template>
  <div
    ref="canvasEl"
    data-nexow-dashboard-canvas
    :data-dashboard-id="dashboard.id"
    :data-active="screenVisible ? 'true' : undefined"
    tabindex="-1"
    class="canvas-grid absolute inset-0 outline-none"
    :class="canvasOverflowClass"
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
        :selected="selectedBoardId === be.id"
        :auto-edit="autoEditBoardId === be.id"
        @select="selectedBoardId = be.id"
      />

      <!-- Other people's pointers on a live screen.
           z-30: above the widget boxes, below the link-pick (z-50) and drop
           (z-40) shields — while YOU are dragging something, your own gesture
           should be the top layer, not somebody else's cursor.
           Sized to the VIEWPORT (size.w × size.h), not to the scroll content:
           canvas fractions are relative to the viewport, so an inset-0 layer
           would put every cursor in the wrong place on a scrollable screen. -->
      <UiLiveCursors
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

  <!-- Mounted only while open: closing unmounts it, which stops its poll. -->
  <DashboardHiggsfieldGenerateModal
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
