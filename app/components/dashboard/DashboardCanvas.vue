<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import type { Dashboard, Widget } from '~/composables/widgets/useDashboards'
import { activeLinkCode } from '~/widgets/db/linkDb'
import { DEFAULT_PX, computeFlowLayout, contentExtents, shouldReflow, type FlowItem } from '~/utils/dashboard/layout'
import { useAppearance, MIN_WIDGET_WIDTHS } from '~/composables/settings/useAppearance'
import { imageWidgetTitle } from '~/utils/dashboard/imageWidget'
import { boardElementHasContent, isBoardMediaKind, type BoardElementKind } from '~/utils/dashboard/boardElement'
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
import type { OffScreenLinkEntry } from '~/composables/links/useLinkableWidgets'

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

const { t } = useI18n({ useScope: 'global' })

const {
  dashboards,
  workspaces,
  activeWorkspace,
  updateWidget,
  removeWidget,
  removeDashboard,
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
  toggleWidgetLock,
  toggleWidgetHeader,
  toggleWidgetHidden,
  clearWidgets,
  addImageWidget,
  addBoardElement,
  removeBoardElement,
  deployFromLibrary,
  deployFromWidget,
  beginGesture,
  endGesture,
  undo
} = useDashboards()

const shareHost = useShareHost()

const toast = useToast()

const auth = useAuth()
const { openAuth } = useAuthModal()
const { uploadDashboardImage } = useDashboardImageUpload()
const { library } = useWidgetLibrary()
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
const visibleFreeWidgets = computed(() => freeWidgets.value.filter((w) => !w.hidden))
const groups = computed(() => props.dashboard.groups ?? [])
// Whiteboard annotation layer (see the insert handlers further down). Declared
// up here with the other canvas-level collections because the reflow layout
// reads it too: on a phone the content-bearing ones join the stack.
const boardElements = computed(() => props.dashboard.boardElements ?? [])

// Sibling set for both WidgetBox and GroupBox: every canvas-level box (free
// widgets + groups), reduced to the shape useWidgetDrag needs — geometry for the
// magnet, plus `locked` so a box that would refuse to be rearranged is never
// offered as a swap partner.
const topLevelItems = computed<Widget[]>(() => [
  ...freeWidgets.value.map((w) => ({ id: w.id, fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh, mobileFh: w.mobileFh, title: w.title, locked: w.locked })),
  ...groups.value.map((g) => ({ id: g.id, fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh, mobileFh: g.mobileFh, title: g.title, locked: g.locked }))
])

// id -> widget index for this dashboard, rebuilt only when the widget list
// changes. Shared by membersOf (called per group, per render) and the link
// anchors so neither re-scans the whole widgets array with .find.
const byId = computed(() => new Map(props.dashboard.widgets.map((w) => [w.id, w])))

/** The actual member widget objects of a group, in tab order. */
function membersOf(group: { memberIds: string[] }): Widget[] {
  const idx = byId.value
  return group.memberIds
    .map((id) => idx.get(id))
    .filter((w): w is Widget => !!w)
}

// Clicking empty canvas (or Escape) cancels an in-progress pick + clears the
// multi-select.
function onCanvasPointerDown() {
  focusedWidgetId.value = null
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
  return {
    x: clientX - rect.left + el.scrollLeft,
    y: clientY - rect.top + el.scrollTop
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

// Subtle lines between linked widgets (both endpoints on this screen). Drawn
// behind the widgets; purely cosmetic, no interaction.
const linkLines = computed(() => {
  const w = size.value.w
  const h = size.value.h
  if (!w || !h) return []
  // Reflow lays boxes out by the flow engine, not their fractions, so the
  // fraction-based anchors below would be wrong — drop the cosmetic lines there.
  if (reflow.value) return []
  // A link endpoint may be a grouped member, which has no canvas position — in
  // that case anchor the line to the member's GROUP centre instead.
  const idx = byId.value
  const anchor = (id: string): { x: number; y: number } | null => {
    const wd = idx.get(id)
    if (!wd) return null
    if (wd.groupId) {
      const g = groups.value.find((gr) => gr.id === wd.groupId)
      return g ? { x: (g.fx + g.fw / 2) * w, y: (g.fy + g.fh / 2) * h } : null
    }
    return { x: (wd.fx + wd.fw / 2) * w, y: (wd.fy + wd.fh / 2) * h }
  }
  const out: { id: string; live: boolean; x1: number; y1: number; x2: number; y2: number }[] = []
  for (const l of links.value) {
    const a = anchor(l.sourceWidgetId)
    const b = anchor(l.targetWidgetId)
    if (!a || !b) continue
    out.push({
      id: l.id,
      // "Live" = actually wiring events: enabled AND has generated code. A just-
      // created, not-yet-described link is drawn faint/dashed until it does.
      live: l.enabled && !!activeLinkCode(l),
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y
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
const size = ref({ w: 0, h: 0 })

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
      id: it.id, fx: it.fx, fy: it.fy, fw: it.fw, fh: it.fh, mobileFh: it.mobileFh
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

const allowXScroll = computed(() => !!props.dashboard.allowXScroll)
const allowYScroll = computed(() => !!props.dashboard.allowYScroll)

const contentSize = computed(() =>
  contentExtents(topLevelItems.value, size.value, {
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

const scrollContentStyle = computed(() => {
  if (reflow.value) return { minWidth: '100%', minHeight: '100%' }
  const cs = contentSize.value
  return {
    width: allowXScroll.value ? `${cs.w}px` : undefined,
    height: allowYScroll.value ? `${cs.h}px` : undefined,
    minWidth: '100%',
    minHeight: '100%'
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

// Nudge the reflow scroller while a swap drag rides its top/bottom edge, so a
// box can travel across a stack taller than the viewport.
const EDGE_SCROLL_ZONE = 48
const EDGE_SCROLL_STEP = 14
function edgeAutoScroll(clientY: number) {
  const el = canvasEl.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  if (clientY < rect.top + EDGE_SCROLL_ZONE) el.scrollBy({ top: -EDGE_SCROLL_STEP })
  else if (clientY > rect.bottom - EDGE_SCROLL_ZONE) el.scrollBy({ top: EDGE_SCROLL_STEP })
}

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
  toContentPoint: canvasPoint,
  edgeAutoScroll
})

function measure() {
  const el = canvasEl.value
  if (!el) return
  size.value = { w: el.clientWidth, h: el.clientHeight }
  setCanvasSize(el.clientWidth, el.clientHeight)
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

let observer: ResizeObserver | null = null

onMounted(() => {
  measure()
  if (canvasEl.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => measure())
    observer.observe(canvasEl.value)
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

async function handleImageDrop(files: File[], at: { x: number; y: number }) {
  const images = files.filter(isDashboardImageFile)
  if (!images.length) {
    notify({ level: 'warn', title: t('widget.imageDropUnsupported'), force: true })
    return
  }

  const userId = auth.userId.value
  if (!userId) {
    // Claims can lag the live session by a beat — only prompt when truly signed out.
    if (!auth.isAuthenticated.value) {
      openAuth('email')
      notify({ level: 'info', title: t('widget.imageDropSignIn'), force: true })
    }
    return
  }

  if (imageDropUploading.value) return
  imageDropUploading.value = true
  let failed = 0
  try {
    for (const [index, file] of images.entries()) {
      try {
        const url = await uploadDashboardImage(file, userId, index)
        const offset = index * 28
        const ok = await addImageWidget({
          url,
          title: imageWidgetTitle(file.name),
          at: { x: at.x + offset, y: at.y + offset }
        }, props.dashboard.id)
        if (!ok) failed++
      } catch {
        failed++
      }
    }
  } finally {
    imageDropUploading.value = false
  }
  if (failed) notify({ level: 'error', title: t('widget.imageDropUploadError'), force: true })
}

function visibleCanvasCenter(): { x: number; y: number } | null {
  const el = canvasEl.value
  if (!el) return null
  return {
    x: el.scrollLeft + el.clientWidth / 2,
    y: el.scrollTop + el.clientHeight / 2
  }
}

function onGlobalPaste(e: ClipboardEvent) {
  if (!screenVisible.value || locked.value || isEditablePasteTarget(e.target)) return
  const files = clipboardImageFiles(e.clipboardData)
  if (!files.length) return
  const at = visibleCanvasCenter()
  if (!at) return
  if (!claimDashboardImagePasteEvent(e)) return
  void handleImageDrop(files, at)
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
  if (locked.value) return
  const el = canvasEl.value
  if (!el) return
  const pt = canvasPoint(e.clientX, e.clientY)
  if (!pt) return
  const at = { x: pt.x, y: pt.y }

  const files = droppedFiles(e)
  if (files.length || hasFileDrag(e)) {
    void handleImageDrop(files, at)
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

function insertBoardElement(kind: BoardElementKind, src?: string) {
  const p = menuClientPoint.value
  const at = p ? canvasPoint(p.x, p.y) ?? undefined : undefined
  const id = addBoardElement({ kind, at, src }, props.dashboard.id)
  if (!id) return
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

async function insertBoardMedia(kind: 'image' | 'video') {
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
    insertBoardElement(kind, src)
  } catch {
    notify({ level: 'error', title: t('widget.imageDropUploadError'), force: true })
  } finally {
    imageDropUploading.value = false
  }
}

const BOARD_MENU: { kind: BoardElementKind; icon: string }[] = [
  { kind: 'image', icon: 'i-lucide-image' },
  { kind: 'video', icon: 'i-lucide-video' },
  { kind: 'text', icon: 'i-lucide-type' },
  { kind: 'note', icon: 'i-lucide-sticky-note' },
  { kind: 'rect', icon: 'i-lucide-square' },
  { kind: 'ellipse', icon: 'i-lucide-circle' },
  { kind: 'line', icon: 'i-lucide-minus' },
  { kind: 'arrow', icon: 'i-lucide-move-up-right' }
]

// Empty-canvas "Add a widget" card — same random accent pair as EmptyHero so the
// first click on a blank screen feels like the start of a widget, not a toolbar.
const EMPTY_CTA_COLORS = [
  '#ec4899',
  '#ef4444',
  '#22c55e',
  '#3b82f6',
  '#84cc16',
  '#a855f7',
  '#22d3ee',
  '#f97316',
  '#eab308'
] as const
function pickEmptyCtaColor() {
  return EMPTY_CTA_COLORS[Math.floor(Math.random() * EMPTY_CTA_COLORS.length)]!
}
const emptyAddCta = {
  from: pickEmptyCtaColor(),
  to: pickEmptyCtaColor()
}

function onInsertBoardKind(kind: BoardElementKind) {
  if (isBoardMediaKind(kind)) void insertBoardMedia(kind)
  else insertBoardElement(kind)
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
      children: BOARD_MENU.map(({ kind, icon }) => ({
        label: t(`widget.board.${kind}`),
        icon,
        onSelect: () => onInsertBoardKind(kind)
      }))
    },
    {
      label: locked.value ? t('widget.unlockDashboard') : t('widget.lockDashboard'),
      icon: locked.value ? 'i-lucide-lock-open' : 'i-lucide-lock',
      kbds: kbdsFor('toggle-lock'),
      onSelect: () => toggleLock(props.dashboard.id)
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
      label: t('widget.removeDashboard'),
      icon: 'i-lucide-trash-2',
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

function confirmRemoveDashboard() {
  removeDashboard(props.dashboard.id)
}

// Single-widget removal. Every removal path (header close button, widget context
// menu, the remove-widget shortcut) funnels through WidgetBox's `remove` emit.
// Phones keep a confirm modal (easy to mis-tap the close control); desktop closes
// immediately and offers a short undo toast — same undo stack the toolbar uses.
const pendingRemove = ref<Widget | null>(null)

function showWidgetClosedToast(widget: Widget) {
  // Horizontal puts Undo beside the close control; items-start + flex-col-reverse
  // restore the original top-aligned trash/X and stack Undo under X next to the
  // description (DOM order is Undo then Close, so reverse puts X on top).
  toast.add({
    title: t('widget.widgetClosedToast', { name: widget.title || t('widget.untitledWidget') }),
    description: t('widget.widgetClosedToastSaved'),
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

function requestRemoveWidget(widget: Widget) {
  if (isPhone.value) {
    pendingRemove.value = widget
    return
  }
  removeWidget(props.dashboard.id, widget.id)
  showWidgetClosedToast(widget)
}

function confirmRemoveWidget() {
  const widget = pendingRemove.value
  pendingRemove.value = null
  if (widget) removeWidget(props.dashboard.id, widget.id)
}
</script>

<template>
  <div
    ref="canvasEl"
    data-nexow-dashboard-canvas
    :data-dashboard-id="dashboard.id"
    class="canvas-grid relative h-full w-full"
    :class="[canvasOverflowClass, `canvas-pattern--${canvasPattern}`]"
    @pointermove="onCollabPointerMove"
    @dragenter.prevent="onDragEnter"
    @dragover.prevent="(e) => { if (!showDropShield) onDragOver(e) }"
    @dragleave="onDragLeave"
    @drop.prevent="(e) => { if (!showDropShield) onDrop(e) }"
  >
    <div
      class="no-callout relative"
      :style="scrollContentStyle"
      @pointerdown.self="onCanvasPointerDownWithPress"
      @contextmenu.self.prevent="onCanvasContextMenu"
    >
      <!-- Decorative back layer (grain / aurora). First child so it paints under
           every widget, and inside this wrapper — which is sized to the scroll
           content — so it covers the whole canvas, not just the first screenful. -->
      <DashboardCanvasBackdrop :pattern="canvasPattern" :aurora="canvasAurora" :vignette="canvasVignette" />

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
        class="screen-empty pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-4 px-4 text-center"
      >
        <p class="screen-empty__copy text-sm text-muted">{{ $t('widget.screenEmpty') }}</p>
        <div
          v-if="!locked"
          class="pointer-events-auto flex max-w-lg flex-col items-center gap-3"
        >
          <button
            type="button"
            class="screen-empty-add group"
            :style="{
              '--screen-empty-cta-from': emptyAddCta.from,
              '--screen-empty-cta-to': emptyAddCta.to
            }"
            @click="addWidget(props.dashboard.id)"
          >
            <span class="screen-empty-add__glow" aria-hidden="true" />
            <span class="screen-empty-add__frame" aria-hidden="true">
              <span class="screen-empty-add__chrome">
                <span class="screen-empty-add__dot" />
                <span class="screen-empty-add__dot" />
                <span class="screen-empty-add__dot" />
              </span>
              <span class="screen-empty-add__mosaic">
                <span class="screen-empty-add__tile screen-empty-add__tile--a" />
                <span class="screen-empty-add__tile screen-empty-add__tile--b" />
                <span class="screen-empty-add__tile screen-empty-add__tile--c" />
              </span>
              <span class="screen-empty-add__plus">
                <UIcon name="i-lucide-plus" class="size-5" />
              </span>
            </span>
            <span class="screen-empty-add__label">
              <UIcon name="i-lucide-sparkles" class="size-3.5 shrink-0 opacity-90" />
              {{ $t('widget.addAWidget') }}
            </span>
          </button>
          <div class="flex flex-wrap items-center justify-center gap-1.5">
            <UButton
              v-for="{ kind, icon } in BOARD_MENU"
              :key="kind"
              :icon="icon"
              size="sm"
              color="neutral"
              variant="soft"
              :label="$t(`widget.board.${kind}`)"
              @click="onInsertBoardKind(kind)"
            />
          </div>
        </div>
      </div>

      <DashboardWidgetBox
        v-for="w in visibleFreeWidgets"
        :key="w.id"
        :widget="w"
        :active="focusedWidgetId === w.id"
        :locked="locked"
        :off-screen-links="offScreenLinksByWidget.get(w.id) ?? []"
        @focus="focusedWidgetId = w.id"
        @update="updateWidget(props.dashboard.id, w.id, $event)"
        @drag-start="beginGesture()"
        @drag-end="endGesture()"
        @resize-start="startResize(props.dashboard.id, w.id)"
        @resize="resizeWidget(props.dashboard.id, w.id, $event.w, $event.h, $event.fromLeft, $event.fromTop)"
        @resize-end="endResize()"
        @swap="onSwapBoxes(w.id, $event)"
        @arrange="makeRoomFor(props.dashboard.id, w.id, $event)"
        @reset-mobile-height="setMobileHeight(props.dashboard.id, w.id, null)"
        @remove="requestRemoveWidget(w)"
        @toggle-lock="toggleWidgetLock(props.dashboard.id, w.id)"
        @toggle-header="toggleWidgetHeader(props.dashboard.id, w.id)"
        @toggle-hidden="toggleWidgetHidden(props.dashboard.id, w.id)"
      />

      <!-- Grouped widgets render inside their group container. -->
      <DashboardGroupBox
        v-for="g in groups"
        :key="g.id"
        :group="g"
        :members="membersOf(g)"
        :active="focusedWidgetId === g.id"
        :locked="locked"
        :dashboard-id="props.dashboard.id"
        @focus="focusedWidgetId = g.id"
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
  </div>

  <UiContextMenu
    :open="canvasMenuOpen"
    :x="canvasMenuX"
    :y="canvasMenuY"
    :items="menuItems"
    :show-report-bug="false"
    @close="closeCanvasMenu"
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
    :title="$t('widget.removeDashboardConfirm')"
    :description="$t('widget.removeDashboardDescription', { count: props.dashboard.widgets.length, name: props.dashboard.name })"
    :confirm-label="$t('widget.removeDashboard')"
    @confirm="confirmRemoveDashboard"
  />

  <UiConfirmModal
    :open="!!pendingRemove"
    :title="$t('widget.removeWidgetConfirm')"
    :description="$t('widget.removeWidgetDescription', { name: pendingRemove?.title ?? '' })"
    :confirm-label="$t('widget.removeWidget')"
    @update:open="(v: boolean) => { if (!v) pendingRemove = null }"
    @confirm="confirmRemoveWidget"
  />
</template>

<style scoped>
.screen-empty {
  animation: screen-empty-in 0.55s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.screen-empty__copy {
  animation: screen-empty-copy-in 0.55s cubic-bezier(0.22, 1, 0.36, 1) 0.06s both;
}

.screen-empty-add {
  position: relative;
  display: flex;
  width: min(100%, 15.5rem);
  flex-direction: column;
  align-items: stretch;
  gap: 0.75rem;
  border: 0;
  background: transparent;
  padding: 0;
  text-align: center;
  cursor: pointer;
  animation: screen-empty-copy-in 0.55s cubic-bezier(0.22, 1, 0.36, 1) 0.12s both;
}

.screen-empty-add:focus {
  outline: none;
}

.screen-empty-add:focus-visible .screen-empty-add__frame {
  box-shadow:
    0 0 0 2px color-mix(in oklch, var(--ui-bg) 80%, transparent),
    0 0 0 4px color-mix(in srgb, var(--screen-empty-cta-from) 70%, transparent);
}

.screen-empty-add__glow {
  position: absolute;
  inset: 8% 12% 22%;
  border-radius: 1.5rem;
  background:
    radial-gradient(
      circle at 30% 35%,
      color-mix(in srgb, var(--screen-empty-cta-from) 55%, transparent),
      transparent 62%
    ),
    radial-gradient(
      circle at 72% 68%,
      color-mix(in srgb, var(--screen-empty-cta-to) 50%, transparent),
      transparent 60%
    );
  filter: blur(22px);
  opacity: 0.55;
  pointer-events: none;
  animation: screen-empty-glow 5.5s ease-in-out infinite;
}

.screen-empty-add__frame {
  position: relative;
  display: flex;
  aspect-ratio: 16 / 11;
  flex-direction: column;
  overflow: hidden;
  border-radius: 1rem;
  border: 1px solid transparent;
  background:
    linear-gradient(
      color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent),
      color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent)
    )
    padding-box,
    linear-gradient(135deg, var(--screen-empty-cta-from), var(--screen-empty-cta-to)) border-box;
  box-shadow:
    0 18px 40px -28px color-mix(in srgb, var(--screen-empty-cta-from) 70%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 8%, transparent);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  transition:
    transform 0.22s cubic-bezier(0.22, 1, 0.36, 1),
    box-shadow 0.22s ease,
    border-color 0.22s ease;
}

.screen-empty-add:hover .screen-empty-add__frame,
.screen-empty-add:focus-visible .screen-empty-add__frame {
  transform: translateY(-2px) scale(1.015);
  box-shadow:
    0 24px 48px -26px color-mix(in srgb, var(--screen-empty-cta-to) 75%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 10%, transparent);
}

.screen-empty-add__chrome {
  display: flex;
  align-items: center;
  gap: 0.28rem;
  border-bottom: 1px solid color-mix(in oklch, var(--ui-border) 80%, transparent);
  background: color-mix(in oklch, var(--ui-bg) 35%, transparent);
  padding: 0.45rem 0.65rem;
}

.screen-empty-add__dot {
  width: 0.35rem;
  height: 0.35rem;
  border-radius: 999px;
  background: color-mix(in oklch, var(--ui-text-dimmed) 55%, transparent);
}

.screen-empty-add__dot:first-child {
  background: color-mix(in srgb, var(--screen-empty-cta-from) 70%, #fff);
}

.screen-empty-add__mosaic {
  position: relative;
  display: grid;
  flex: 1;
  grid-template-columns: 1.15fr 0.85fr;
  grid-template-rows: 1fr 0.85fr;
  gap: 0.35rem;
  padding: 0.55rem;
}

.screen-empty-add__tile {
  border-radius: 0.45rem;
  background: color-mix(in oklch, var(--ui-bg-accented) 70%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-border) 70%, transparent);
}

.screen-empty-add__tile--a {
  background: linear-gradient(
    145deg,
    color-mix(in srgb, var(--screen-empty-cta-from) 28%, transparent),
    color-mix(in oklch, var(--ui-bg-accented) 55%, transparent)
  );
}

.screen-empty-add__tile--b {
  background: linear-gradient(
    160deg,
    color-mix(in srgb, var(--screen-empty-cta-to) 32%, transparent),
    color-mix(in oklch, var(--ui-bg-accented) 50%, transparent)
  );
}

.screen-empty-add__tile--c {
  grid-column: 1 / -1;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--screen-empty-cta-from) 18%, transparent),
    color-mix(in srgb, var(--screen-empty-cta-to) 22%, transparent),
    color-mix(in oklch, var(--ui-bg-accented) 45%, transparent)
  );
}

.screen-empty-add__plus {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: #fff;
  pointer-events: none;
}

.screen-empty-add__plus :deep(svg) {
  filter: drop-shadow(0 2px 8px color-mix(in srgb, var(--screen-empty-cta-from) 55%, transparent));
  transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
}

.screen-empty-add:hover .screen-empty-add__plus :deep(svg),
.screen-empty-add:focus-visible .screen-empty-add__plus :deep(svg) {
  transform: scale(1.12) rotate(90deg);
}

.screen-empty-add__plus::before {
  content: '';
  position: absolute;
  width: 2.6rem;
  height: 2.6rem;
  border-radius: 999px;
  background:
    linear-gradient(
      135deg,
      color-mix(in srgb, var(--screen-empty-cta-from) 88%, #111),
      color-mix(in srgb, var(--screen-empty-cta-to) 88%, #111)
    );
  box-shadow:
    0 10px 24px -12px color-mix(in srgb, var(--screen-empty-cta-from) 80%, transparent),
    inset 0 1px 0 color-mix(in oklch, white 22%, transparent);
  transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
}

.screen-empty-add:hover .screen-empty-add__plus::before,
.screen-empty-add:focus-visible .screen-empty-add__plus::before {
  transform: scale(1.06);
}

.screen-empty-add__plus :deep(.iconify),
.screen-empty-add__plus :deep(svg) {
  position: relative;
  z-index: 1;
}

.screen-empty-add__label {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  align-self: center;
  border-radius: 999px;
  border: 1px solid transparent;
  padding: 0.45rem 0.95rem;
  font-size: 0.8125rem;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: #fff;
  background:
    linear-gradient(
      color-mix(in srgb, var(--screen-empty-cta-from) 18%, transparent),
      color-mix(in srgb, var(--screen-empty-cta-to) 18%, transparent)
    )
    padding-box,
    linear-gradient(135deg, var(--screen-empty-cta-from), var(--screen-empty-cta-to)) border-box;
  box-shadow: 0 10px 24px -16px color-mix(in srgb, var(--screen-empty-cta-to) 85%, transparent);
  transition:
    background 0.18s ease,
    transform 0.18s ease,
    box-shadow 0.18s ease;
}

.screen-empty-add:hover .screen-empty-add__label,
.screen-empty-add:focus-visible .screen-empty-add__label {
  transform: translateY(-1px);
  background:
    linear-gradient(
      color-mix(in srgb, var(--screen-empty-cta-from) 30%, transparent),
      color-mix(in srgb, var(--screen-empty-cta-to) 30%, transparent)
    )
    padding-box,
    linear-gradient(135deg, var(--screen-empty-cta-from), var(--screen-empty-cta-to)) border-box;
  box-shadow: 0 14px 28px -14px color-mix(in srgb, var(--screen-empty-cta-from) 90%, transparent);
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

@keyframes screen-empty-copy-in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@keyframes screen-empty-glow {
  0%,
  100% {
    opacity: 0.45;
    transform: scale(0.96) translateY(2px);
  }
  50% {
    opacity: 0.7;
    transform: scale(1.04) translateY(-2px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .screen-empty,
  .screen-empty__copy,
  .screen-empty-add,
  .screen-empty-add__glow {
    animation: none !important;
  }

  .screen-empty-add__frame,
  .screen-empty-add__plus :deep(svg),
  .screen-empty-add__plus::before,
  .screen-empty-add__label {
    transition: none !important;
  }
}
</style>
