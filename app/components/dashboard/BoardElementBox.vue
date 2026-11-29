<script setup lang="ts">
// One whiteboard board element on the canvas: freeform annotation (text, sticky
// note, shape, line/arrow) rendered NATIVELY — no widget record, no sandbox
// iframe. It overlaps widgets and siblings freely (no drag collision) and
// paints under or above the widget boxes via `element.above`. Geometry is
// fraction-based like widgets; all mutations go through useDashboards so they
// persist / sync / undo with the rest of the layout.
import type { BoardElement } from '~/utils/dashboard/boardElement'
import {
  BOARD_ELEMENT_DIRS,
  BOARD_FONT_SIZES,
  BOARD_HEADS,
  BOARD_NOTE_COLORS,
  BOARD_PALETTE,
  BOARD_ROUTES,
  BOARD_THICKNESS,
  boardElementDefaults,
  boardHeads,
  isBoardLinearKind,
  isBoardMediaKind,
  isBoardRotatableKind,
  isBoardShapeKind,
  normalizeRotation,
  safeLinkHref,
  toggleChecklistItem
} from '~/utils/dashboard/boardElement'
import { connectorPad, DEFAULT_ROUTE, routeBounds, routeConnector, shiftRoute } from '~/utils/dashboard/connectorPath'
import { shapePath, strokePath } from '~/utils/dashboard/boardShapes'
import { snapBox } from '~/utils/dashboard/boardSnap'
import type { BoardSide } from '~/utils/dashboard/boardElement'
import {
  DASHBOARD_IMAGE_ACCEPT,
  DASHBOARD_VIDEO_ACCEPT,
  isDashboardImageFile,
  isDashboardVideoFile
} from '~/utils/dashboard/mediaInput'
import { notify } from '~/utils/notify'

const props = withDefaults(defineProps<{
  element: BoardElement
  dashboardId: string
  /** Dashboard-wide lock (screen is read-only). */
  locked?: boolean
  selected: boolean
  /** Enter text-edit mode as soon as the box mounts (a freshly inserted element). */
  autoEdit?: boolean
  /** The only element selected (false while several are): its own toolbar and grips show. */
  solo?: boolean
}>(), { solo: true })

/** replace = select just this; toggle = shift/⌘-click in or out; keep = leave a
 *  multi-selection this element belongs to alone (so the group can be dragged). */
const emit = defineEmits<{ select: [mode?: 'replace' | 'toggle' | 'keep'] }>()
const solo = computed(() => props.solo)

const { t } = useI18n({ useScope: 'global' })
const canvas = useCanvasContext()
const { updateBoardElement, removeBoardElement, applyBoardPlan, reorderBoardElements, settleBoardOrigin, beginGesture, endGesture } = useDashboards()
const auth = useAuth()
const { openAuth } = useAuthModal()
const { uploadDashboardImage } = useDashboardImageUpload()
const { arranging } = useLayoutChoreography()

const isText = computed(() => props.element.kind === 'text' || props.element.kind === 'note')
const isMedia = computed(() => isBoardMediaKind(props.element.kind))
const isShape = computed(() => isBoardShapeKind(props.element.kind))
const isLinear = computed(() => isBoardLinearKind(props.element.kind))
const isFrame = computed(() => props.element.kind === 'frame')
/** A freehand pen stroke. */
const isDraw = computed(() => props.element.kind === 'draw')
/** Content cards: rendered by BoardElementCard, edited as raw text. */
const isCard = computed(() => ['link', 'doc', 'checklist', 'mermaid'].includes(props.element.kind))
const hasSrc = computed(() => !!(props.element.src ?? '').trim())
/** Nothing on this element may move/resize/edit (screen or element lock). */
const frozen = computed(() => !!props.locked || !!props.element.locked)
/** Live drag/resize — kills the glide transition so the pointer stays glued. */
const interacting = ref(false)
const isArranging = computed(() => !interacting.value && arranging.value.includes(props.element.id))
const mediaUploading = ref(false)
// Native <video controls> steal pointer events and block canvas drag. Default:
// video is pointer-inert; a small bottom button reveals controls, which auto-
// collapse after a short idle so the frame stays movable again.
const videoEl = ref<HTMLVideoElement | null>(null)
const videoPlaying = ref(false)
const videoControlsOpen = ref(false)
const videoLoop = ref(false)
const videoMuted = ref(false)
const VIDEO_CONTROLS_IDLE_MS = 2500
let videoControlsIdleTimer: ReturnType<typeof setTimeout> | null = null

function clearVideoControlsIdle() {
  if (videoControlsIdleTimer != null) {
    clearTimeout(videoControlsIdleTimer)
    videoControlsIdleTimer = null
  }
}

function closeVideoControls() {
  clearVideoControlsIdle()
  videoControlsOpen.value = false
}

function bumpVideoControlsActivity() {
  if (!videoControlsOpen.value) return
  clearVideoControlsIdle()
  videoControlsIdleTimer = setTimeout(closeVideoControls, VIDEO_CONTROLS_IDLE_MS)
}

function openVideoControls() {
  videoControlsOpen.value = true
  bumpVideoControlsActivity()
}

function onVideoPointerDown(e: PointerEvent) {
  if (!videoControlsOpen.value) return
  // Keep the drag gesture off the root while scrubbing / using native controls.
  e.stopPropagation()
  bumpVideoControlsActivity()
}

function onVideoPlay() {
  videoPlaying.value = true
  bumpVideoControlsActivity()
}
function onVideoPause() {
  videoPlaying.value = false
  bumpVideoControlsActivity()
}
function onVideoVolumeChange() {
  const el = videoEl.value
  if (el) videoMuted.value = el.muted || el.volume === 0
  bumpVideoControlsActivity()
}
function toggleVideoLoop() {
  videoLoop.value = !videoLoop.value
  if (videoEl.value) videoEl.value.loop = videoLoop.value
}
function toggleVideoMute() {
  const el = videoEl.value
  videoMuted.value = !videoMuted.value
  if (el) el.muted = videoMuted.value
}
async function toggleVideoPlayback() {
  const el = videoEl.value
  if (!el) return
  if (!el.paused) {
    el.pause()
    return
  }
  try {
    await el.play()
  } catch {
    // Some browsers reject unmuted play outside a clean user-activation chain;
    // retry muted (then restore) before surfacing failure.
    const wasMuted = el.muted
    try {
      el.muted = true
      await el.play()
      el.muted = wasMuted
    } catch {
      el.muted = wasMuted
      notify({ level: 'error', title: t('widget.board.playVideoError'), force: true })
    }
  }
}
watch(() => props.selected, (selected) => {
  if (!selected) {
    videoEl.value?.pause()
    closeVideoControls()
  }
})
onBeforeUnmount(closeVideoControls)

const videoChromeVisible = computed(() =>
  videoPlaying.value ? 'opacity-0 group-hover/board:opacity-100' : ''
)

// Reflowing (a phone, or a canvas too narrow for the free layout), the stack
// engine owns this element's geometry exactly as it owns a widget box's: it gets
// a row of the flow, and its canvas fractions — which describe a desktop layout
// nobody is looking at — say nothing here.
const flowRect = computed(() => (canvas.reflow.value ? canvas.reflowRects.value.get(props.element.id) ?? null : null))
/** Laid out by the stack, so this element's own move/resize gestures are off:
 *  they write canvas fractions, which would move it on a DESKTOP while it sat
 *  still here. Rearranging on a phone goes through the stack (mobileOrder). */
const stacked = computed(() => !!flowRect.value)
/** Degrees this element is turned (never in the phone stack, never a line or frame). */
const rotation = computed(() => (!stacked.value && isBoardRotatableKind(props.element.kind) ? props.element.rotation ?? 0 : 0))

// A bound connector (from/to set) is drawn between its two boxes, wherever they are
// now: its own box is the route's bounds, and the path is re-routed inside it. When an
// end's box is gone it falls back to the stored box, drawn the legacy way.
const connector = computed(() => {
  if (!isLinear.value || flowRect.value) return null
  const abs = routeConnector(props.element, canvas.boardBoxes?.value ?? new Map(), canvas.size.value, canvas.boardPorts?.value.get(props.element.id))
  if (!abs) return null
  const b = routeBounds(abs.pts, connectorPad(props.element.thickness))
  const local = shiftRoute(abs, props.element.route ?? DEFAULT_ROUTE, -b.x, -b.y)
  return { box: b, d: local.d, mid: local.mid, start: local.pts[0]!, end: local.pts[local.pts.length - 1]! }
})

const box = computed(() => {
  const r = flowRect.value
  if (r) return { x: r.x, y: r.y, w: r.w, h: r.h }
  if (connector.value) return connector.value.box
  const s = canvas.size.value
  return {
    x: props.element.fx * s.w,
    y: props.element.fy * s.h,
    w: props.element.fw * s.w,
    h: props.element.fh * s.h
  }
})

// Canvas boxes (widgets, groups, joins) paint at z 10 (resting) … 48 (raised);
// the annotation layer slots under them at 5 or over resting boxes at 45
// (still below a raised overlay and the z-50 shields). A selected element
// surfaces above resting widgets so its outline and toolbar stay visible.
// Frames sit one step under everything else on their layer: they hold things. Selected,
// any element surfaces (a frame's interior stays click-through, so its contents do too).
const zIndex = computed(() => {
  if (props.selected) return 46
  if (isFrame.value) return props.element.above ? 44 : 4
  return props.element.above ? 45 : 5
})

const ink = computed(() =>
  props.element.kind === 'note' ? '#1f2937' : props.element.color || 'var(--ui-text, #334155)'
)
/** A shape's colour is its outline and tint; its words stay in the reading colour —
 *  red text on a red-tinted box on a dark board is unreadable. */
const labelInk = computed(() => (isShape.value ? 'var(--ui-text-highlighted, #0f172a)' : ink.value))
const fontSize = computed(() => props.element.fontSize ?? 16)
const thickness = computed(() => props.element.thickness ?? 2)
const hasContent = computed(() => !!(props.element.content ?? '').trim())

function patch(p: Partial<Omit<BoardElement, 'id' | 'kind'>>, withSnapshot = true) {
  updateBoardElement(props.dashboardId, props.element.id, p, { withSnapshot })
}

// ---- Move / resize gesture --------------------------------------------------
// Plain pointer-capture drag: no collision, no swap — annotations overlap by
// design. beginGesture() on first real movement makes the whole drag one undo
// step; per-frame writes skip the snapshot. Media uses the same 8-edge resize
// model as widgets (generous hit strips on every side/corner).
const MIN_W_PX = 36
const MIN_H_PX = 24
const MIN_MEDIA_W_PX = 80
const MIN_MEDIA_H_PX = 60
const DRAG_THRESHOLD_PX = 3

type BoardResizeEdge =
  | 'top' | 'right' | 'bottom' | 'left'
  | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

interface Gesture {
  mode: 'move' | 'resize'
  edge: BoardResizeEdge
  startX: number
  startY: number
  /** Gesture start in canvas content px (null where the canvas can't convert). */
  content: { x: number; y: number } | null
  fx: number
  fy: number
  fw: number
  fh: number
  moved: boolean
}
let gesture: Gesture | null = null

// rAF-coalesced like useWidgetDrag.ts: a raw pointermove can fire several times
// per frame, and each one was writing straight into the persisted dashboard tree.
let moveRaf: number | null = null
let pendingPatch: Partial<Omit<BoardElement, 'id' | 'kind'>> | null = null

function flushMove() {
  moveRaf = null
  if (pendingMembers) {
    for (const m of pendingMembers) updateBoardElement(props.dashboardId, m.id, { fx: m.fx, fy: m.fy }, { withSnapshot: false })
    pendingMembers = null
  }
  if (!pendingPatch) return
  const next = pendingPatch
  pendingPatch = null
  patch(next, false)
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi)
}
// On a scroll-enabled axis the element may live past the viewport: anywhere the
// content already reaches, anywhere a zoomed-out view shows, and half a screen beyond —
// which grows the canvas, so the board never runs out of room. Otherwise the canvas
// edge is the wall.
const GROW_SLACK = 0.5
// And as far past the left / top edge: let go there and the whole board moves right /
// down to make room (settleBoardOrigin), so it grows that way too.
const minFx = () => (canvas.allowXScroll.value ? -GROW_SLACK : 0)
const minFy = () => (canvas.allowYScroll.value ? -GROW_SLACK : 0)
function maxFx(): number {
  const s = canvas.size.value
  if (!canvas.allowXScroll.value || !s.w) return 1
  return Math.max(1, canvas.contentSize.value.w / s.w, 1 / canvas.zoom.value) + GROW_SLACK
}
function maxFy(): number {
  const s = canvas.size.value
  if (!canvas.allowYScroll.value || !s.h) return 1
  return Math.max(1, canvas.contentSize.value.h / s.h, 1 / canvas.zoom.value) + GROW_SLACK
}

// What moves along with this element: the rest of the selection when it's part of one,
// and whatever sits wholly inside any frame that moves (membership is just geometry —
// nothing is stored). Bound connectors follow their boxes on their own.
interface CoMover { id: string; fx: number; fy: number; fw: number; fh: number }
let coMovers: CoMover[] = []
let pendingMembers: Array<{ id: string; fx: number; fy: number }> | null = null
/** How far left/up the whole moving set may go before its outermost box hits the origin. */
let groupMin = { x: 0, y: 0 }
let groupBox = { fx: 0, fy: 0, fw: 0, fh: 0 }
function captureCoMovers() {
  const all = canvas.boardElements?.value ?? []
  const byId = new Map(all.map((e) => [e.id, e]))
  const self = props.element
  const movers = new Set<string>([self.id])
  if (props.selected) for (const id of canvas.boardSelection?.value ?? []) movers.add(id)
  const eps = 1e-6
  for (const id of [...movers]) {
    const f = byId.get(id)
    if (f?.kind !== 'frame') continue
    for (const e of all) {
      if (e.fx >= f.fx - eps && e.fy >= f.fy - eps && e.fx + e.fw <= f.fx + f.fw + eps && e.fy + e.fh <= f.fy + f.fh + eps) movers.add(e.id)
    }
  }
  movers.delete(self.id)
  coMovers = [...movers].flatMap((id) => {
    const e = byId.get(id)
    return e && !e.locked && !(e.from && e.to) ? [{ id, fx: e.fx, fy: e.fy, fw: e.fw, fh: e.fh }] : []
  })
  const set = [self, ...coMovers]
  const x0 = Math.min(...set.map((b) => b.fx))
  const y0 = Math.min(...set.map((b) => b.fy))
  groupMin = { x: x0, y: y0 }
  groupBox = {
    fx: x0, fy: y0,
    fw: Math.max(...set.map((b) => b.fx + b.fw)) - x0,
    fh: Math.max(...set.map((b) => b.fy + b.fh)) - y0
  }
}

/** Boxes a drag snaps to: everything on the board that isn't moving and isn't a line. */
function snapTargets(): Array<{ fx: number; fy: number; fw: number; fh: number }> {
  const moving = new Set([props.element.id, ...coMovers.map((m) => m.id)])
  const lines = new Set((canvas.boardElements?.value ?? []).filter((e) => isBoardLinearKind(e.kind)).map((e) => e.id))
  const out: Array<{ fx: number; fy: number; fw: number; fh: number }> = []
  for (const [id, b] of canvas.boardBoxes?.value ?? []) if (!moving.has(id) && !lines.has(id)) out.push(b)
  return out
}
const SNAP_PX = 6

function startGesture(e: PointerEvent, mode: Gesture['mode'], edge: BoardResizeEdge = 'bottom-right') {
  if (frozen.value || stacked.value || editing.value || e.button !== 0) return
  // A bound connector's geometry is its boxes'; dragging it would only fight them.
  if (connector.value) return
  coMovers = []
  if (mode === 'move') captureCoMovers()
  interacting.value = true
  gesture = {
    mode,
    edge,
    startX: e.clientX,
    startY: e.clientY,
    content: canvas.toContentPoint(e.clientX, e.clientY),
    fx: props.element.fx,
    fy: props.element.fy,
    fw: props.element.fw,
    fh: props.element.fh,
    moved: false
  }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}

// Click-to-edit bookkeeping: a plain click on an ALREADY selected element opens
// text editing (select first, then click again to type — the whiteboard idiom).
// The pointerdown records whether the element was selected before this press,
// and any real drag movement cancels the pending edit.
let downWasSelected = false
let dragMoved = false

function onRootPointerDown(e: PointerEvent) {
  downWasSelected = props.selected && solo.value
  dragMoved = false
  const additive = e.shiftKey || e.metaKey || e.ctrlKey
  emit('select', additive ? 'toggle' : 'keep')
  // Shift/⌘-click only adds or removes; it never starts a drag.
  if (additive) return
  const target = e.target as HTMLElement | null
  if (target?.closest('[data-board-tool]') || target?.closest('[data-board-grip]')) return
  // Media otherwise paints the browser's blue text/image selection while dragging.
  // Never while stacked: there is no drag to protect there, and swallowing the
  // pointerdown default would stop a finger from scrolling the phone stack.
  if (isMedia.value && !stacked.value) {
    e.preventDefault()
    window.getSelection()?.removeAllRanges()
  }
  // Part of a selection that has widgets in it too: the canvas drags the whole set.
  if (props.selected && !frozen.value && !stacked.value && canvas.startGroupDrag?.(e, props.element.id)) return
  startGesture(e, 'move')
}

function onRootClick(e: MouseEvent) {
  if (dragMoved || e.shiftKey || e.metaKey || e.ctrlKey) return
  // A plain click (no drag) on a member of a multi-selection narrows it to this one.
  if (props.selected && !solo.value) {
    emit('select', 'replace')
    return
  }
  if (frozen.value || editing.value || !downWasSelected || isMedia.value) return
  startEdit()
}

function onResizePointerDown(e: PointerEvent, edge: BoardResizeEdge = 'bottom-right') {
  downWasSelected = false
  dragMoved = false
  emit('select')
  startGesture(e, 'resize', edge)
}

function onPointerMove(e: PointerEvent) {
  if (!gesture) return
  const s = canvas.size.value
  if (!s.w || !s.h) return
  const dxPx = e.clientX - gesture.startX
  const dyPx = e.clientY - gesture.startY
  if (!gesture.moved) {
    if (Math.abs(dxPx) + Math.abs(dyPx) < DRAG_THRESHOLD_PX) return
    gesture.moved = true
    dragMoved = true
    beginGesture()
  }
  // Measured in canvas content px, like a widget drag: that is the canvas zoom, the
  // app's UI zoom and any scrolling at once. Screen px over the canvas zoom where the
  // canvas can't convert (a 100px drag at 50% covers 200 content px).
  const z = canvas.zoom.value || 1
  const pt = gesture.content ? canvas.toContentPoint(e.clientX, e.clientY) : null
  const dx = pt ? (pt.x - gesture.content!.x) / s.w : dxPx / z / s.w
  const dy = pt ? (pt.y - gesture.content!.y) / s.h : dyPx / z / s.h
  if (gesture.mode === 'move') {
    let mx = dx
    let my = dy
    // Snap the moving set's box to its neighbours' edges and centres (Alt: free move).
    if (!e.altKey && canvas.boardGuides) {
      const thr = { x: SNAP_PX / z / s.w, y: SNAP_PX / z / s.h }
      const snap = snapBox({ ...groupBox, fx: groupBox.fx + mx, fy: groupBox.fy + my }, snapTargets(), thr)
      mx += snap.dx
      my += snap.dy
      canvas.boardGuides.value = snap.gx !== undefined || snap.gy !== undefined ? { x: snap.gx, y: snap.gy } : null
    }
    // The whole set stops at the same wall together, so nothing in it gets squashed.
    mx = Math.max(mx, minFx() - groupMin.x)
    my = Math.max(my, minFy() - groupMin.y)
    const fx = clamp(gesture.fx + mx, minFx(), Math.max(0, maxFx() - props.element.fw))
    const fy = clamp(gesture.fy + my, minFy(), Math.max(0, maxFy() - props.element.fh))
    pendingPatch = { fx, fy }
    if (coMovers.length) {
      const ddx = fx - gesture.fx
      const ddy = fy - gesture.fy
      pendingMembers = coMovers.map((m) => ({ id: m.id, fx: m.fx + ddx, fy: m.fy + ddy }))
    }
  } else {
    // A turned box resizes along its own axes: the pointer's travel is turned back into
    // them, and afterwards the box is re-centred so the opposite edge stays put on screen.
    const th = (rotation.value * Math.PI) / 180
    const cos = Math.cos(th)
    const sin = Math.sin(th)
    const ldx = th ? (dx * s.w * cos + dy * s.h * sin) / s.w : dx
    const ldy = th ? (-dx * s.w * sin + dy * s.h * cos) / s.h : dy
    const minFw = (isMedia.value ? MIN_MEDIA_W_PX : MIN_W_PX) / s.w
    const minFh = (isMedia.value ? MIN_MEDIA_H_PX : MIN_H_PX) / s.h
    const edge = gesture.edge
    const movesLeft = edge === 'left' || edge === 'top-left' || edge === 'bottom-left'
    const movesRight = edge === 'right' || edge === 'top-right' || edge === 'bottom-right'
    const movesTop = edge === 'top' || edge === 'top-left' || edge === 'top-right'
    const movesBottom = edge === 'bottom' || edge === 'bottom-left' || edge === 'bottom-right'

    let left = gesture.fx
    let top = gesture.fy
    let right = gesture.fx + gesture.fw
    let bottom = gesture.fy + gesture.fh

    if (movesLeft) left = clamp(gesture.fx + ldx, minFx(), right - minFw)
    if (movesRight) right = clamp(gesture.fx + gesture.fw + ldx, left + minFw, maxFx())
    if (movesTop) top = clamp(gesture.fy + ldy, minFy(), bottom - minFh)
    if (movesBottom) bottom = clamp(gesture.fy + gesture.fh + ldy, top + minFh, maxFy())

    const fw = Math.max(minFw, right - left)
    const fh = Math.max(minFh, bottom - top)
    pendingPatch = { fx: left, fy: top, fw, fh }
    if (th) {
      // Where the new box's centre lands once turned about the old one's.
      const ox = ((left + right) / 2 - (gesture.fx + gesture.fw / 2)) * s.w
      const oy = ((top + bottom) / 2 - (gesture.fy + gesture.fh / 2)) * s.h
      const cx = (gesture.fx + gesture.fw / 2) * s.w + ox * cos - oy * sin
      const cy = (gesture.fy + gesture.fh / 2) * s.h + ox * sin + oy * cos
      pendingPatch = { fx: cx / s.w - fw / 2, fy: cy / s.h - fh / 2, fw, fh }
    }
  }
  if (moveRaf == null) moveRaf = requestAnimationFrame(flushMove)
}

function onPointerUp() {
  // Apply the final geometry synchronously so the gesture ends on the exact
  // release position, not the last frame's coalesced value.
  if (moveRaf != null) {
    cancelAnimationFrame(moveRaf)
    flushMove()
  }
  if (gesture?.moved) {
    settleBoardOrigin(props.dashboardId)
    endGesture()
  }
  gesture = null
  coMovers = []
  if (canvas.boardGuides) canvas.boardGuides.value = null
  interacting.value = false
}

// ---- Rotation -----------------------------------------------------------------
// The handle above the box turns it about its centre: the angle from the centre to the
// pointer (screen space — every zoom scales both alike). It settles on 0/90/180/270
// within a few degrees, and Shift steps by 15°. One undo step; double-click straightens.
const rootEl = ref<HTMLElement | null>(null)
const ROTATE_SNAP = 4
function startRotate(e: PointerEvent) {
  if (frozen.value || stacked.value || e.button !== 0 || !rootEl.value) return
  e.preventDefault()
  const r = rootEl.value.getBoundingClientRect()
  const cx = r.left + r.width / 2
  const cy = r.top + r.height / 2
  beginGesture()
  interacting.value = true
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return
    let a = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90
    if (ev.shiftKey) a = Math.round(a / 15) * 15
    else {
      const q = Math.round(a / 90) * 90
      if (Math.abs(a - q) < ROTATE_SNAP) a = q
    }
    patch({ rotation: normalizeRotation(a) }, false)
  }
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    interacting.value = false
    endGesture()
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
}

// ---- Text editing -----------------------------------------------------------
// Double-click enters edit mode (drag is suspended); blur leaves it. The
// contenteditable node is written manually — never rebound while editing — so
// the caret survives the per-keystroke store writes.
const editing = ref(false)
const textEl = ref<HTMLElement | null>(null)

function startEdit() {
  if (frozen.value || editing.value || isMedia.value || isDraw.value) return
  // One undo point before the typing burst (content writes skip snapshots).
  patch({}, true)
  editing.value = true
  void nextTick(() => {
    focusText()
    // Whatever opened this edit (the insert menu) may hand focus back to the canvas
    // as it closes, a tick after we took it — and typing would then go to the app's
    // keyboard shortcuts instead of the text. Take it back once, only from the canvas
    // or the page itself, never from somewhere the user moved it.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const a = document.activeElement
      if (!textEl.value || a === textEl.value || frozen.value) return
      if (a && a !== document.body && !(a as HTMLElement).matches('[data-nexow-dashboard-canvas]')) return
      editing.value = true
      void nextTick(focusText)
    }))
  })
}

function focusText() {
  const n = textEl.value
  if (!n) return
  n.focus()
  const sel = window.getSelection()
  if (sel) {
    sel.selectAllChildren(n)
    sel.collapseToEnd()
  }
}

async function replaceMedia() {
  if (frozen.value || !isMedia.value || mediaUploading.value) return
  const userId = auth.userId.value
  if (!userId) {
    if (!auth.isAuthenticated.value) {
      openAuth('email')
      notify({ level: 'info', title: t('widget.imageDropSignIn'), force: true })
    }
    return
  }
  const kind = props.element.kind as 'image' | 'video'
  const file = await new Promise<File | null>((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = kind === 'image' ? DASHBOARD_IMAGE_ACCEPT : DASHBOARD_VIDEO_ACCEPT
    input.onchange = () => resolve(input.files?.[0] ?? null)
    input.addEventListener('cancel', () => resolve(null), { once: true })
    input.click()
  })
  if (!file) return
  const ok = kind === 'image' ? isDashboardImageFile(file) : isDashboardVideoFile(file)
  if (!ok) {
    notify({ level: 'warn', title: t('widget.board.mediaUnsupported'), force: true })
    return
  }
  mediaUploading.value = true
  try {
    const src = await uploadDashboardImage(file, userId)
    patch({ src })
  } catch {
    notify({ level: 'error', title: t('widget.imageDropUploadError'), force: true })
  } finally {
    mediaUploading.value = false
  }
}

function onTextInput() {
  if (textEl.value) patch({ content: textEl.value.innerText }, false)
}

function stopEdit() {
  editing.value = false
}

function onTextKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation()
    textEl.value?.blur()
  }
}

// Reflect external content changes (undo, another device) into the DOM — but
// never while this user is typing in it.
function syncTextNode() {
  const n = textEl.value
  const content = props.element.content ?? ''
  if (n && !editing.value && n.innerText !== content) n.innerText = content
}
watch(() => props.element.content, syncTextNode)
watch(textEl, syncTextNode)

// A freshly inserted text/shape element goes straight into typing — no
// double-click hunt. Media skips this (nothing to type).
onMounted(() => {
  if (props.autoEdit && !frozen.value && !isMedia.value) startEdit()
})

// ---- Style controls ---------------------------------------------------------
function stepFontSize(delta: number) {
  patch({ fontSize: clamp(fontSize.value + delta * BOARD_FONT_SIZES.step, BOARD_FONT_SIZES.min, BOARD_FONT_SIZES.max) })
}
function stepThickness(delta: number) {
  patch({ thickness: clamp(thickness.value + delta * BOARD_THICKNESS.step, BOARD_THICKNESS.min, BOARD_THICKNESS.max) })
}
function rotateDir() {
  const dir = props.element.dir ?? 'h'
  patch({ dir: BOARD_ELEMENT_DIRS[(BOARD_ELEMENT_DIRS.indexOf(dir) + 1) % BOARD_ELEMENT_DIRS.length] })
}
const ROUTE_ICONS = { straight: 'i-lucide-slash', elbow: 'i-lucide-corner-down-right', curve: 'i-lucide-spline' } as const
function cycleRoute() {
  const route = props.element.route ?? DEFAULT_ROUTE
  patch({ route: BOARD_ROUTES[(BOARD_ROUTES.indexOf(route) + 1) % BOARD_ROUTES.length] })
}
function cycleHead() {
  const head = props.element.head ?? (props.element.kind === 'arrow' ? 'end' : 'none')
  patch({ head: BOARD_HEADS[(BOARD_HEADS.indexOf(head) + 1) % BOARD_HEADS.length] })
}
// ---- Drawing a connector from an anchor dot ------------------------------------
// Drag from one of the four dots: the arrow is made on the first real movement (a
// click on a dot makes nothing), its free end follows the pointer, and on release it
// binds to whatever box is under the pointer — or stays a free point on empty canvas.
// One undo step: the add snapshots, the follow-up writes don't.
const ANCHORS: Array<Exclude<BoardSide, 'auto'>> = ['t', 'r', 'b', 'l']
const ANCHOR_STYLE: Record<Exclude<BoardSide, 'auto'>, Record<string, string>> = {
  t: { left: '50%', top: '-14px' },
  r: { left: 'calc(100% + 14px)', top: '50%' },
  b: { left: '50%', top: 'calc(100% + 14px)' },
  l: { left: '-14px', top: '50%' }
}
let connect: { side: Exclude<BoardSide, 'auto'>; x: number; y: number; arrowId: string | null } | null = null
function framePoint(e: PointerEvent): { x: number; y: number } | null {
  const p = canvas.toContentPoint(e.clientX, e.clientY)
  const s = canvas.size.value
  return p && s.w && s.h ? { x: Math.max(0, p.x / s.w), y: Math.max(0, p.y / s.h) } : null
}
/** The topmost box under a canvas point: board elements first (not lines, not frames),
 *  then widgets and groups, then frames — the most specific thing the user aimed at. */
function boxAt(x: number, y: number, skip: ReadonlySet<string>): string | null {
  const hit = (b: { fx: number; fy: number; fw: number; fh: number }) => x >= b.fx && x <= b.fx + b.fw && y >= b.fy && y <= b.fy + b.fh
  const els = [...(canvas.boardElements?.value ?? [])].reverse().filter((e) => !skip.has(e.id) && !isBoardLinearKind(e.kind))
  return els.find((e) => e.kind !== 'frame' && hit(e))?.id
    ?? canvas.topLevelItems.value.find((w) => !skip.has(w.id) && hit(w))?.id
    ?? els.find((e) => e.kind === 'frame' && hit(e))?.id
    ?? null
}
function startConnect(e: PointerEvent, side: Exclude<BoardSide, 'auto'>) {
  if (e.button !== 0 || frozen.value) return
  connect = { side, x: e.clientX, y: e.clientY, arrowId: null }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function onConnectMove(e: PointerEvent) {
  if (!connect) return
  const to = framePoint(e)
  if (!to) return
  if (!connect.arrowId) {
    if (Math.hypot(e.clientX - connect.x, e.clientY - connect.y) < 6) return
    const out = applyBoardPlan({
      adds: [{ element: { ...boardElementDefaults('arrow'), fx: to.x, fy: to.y, fw: 0.01, fh: 0.01, from: { id: props.element.id, side: connect.side }, to } }],
      updates: [],
      removes: []
    }, props.dashboardId)
    connect.arrowId = out?.ids[0] ?? null
    if (!connect.arrowId) { connect = null; return }
    canvas.selectBoard?.(connect.arrowId)
    return
  }
  updateBoardElement(props.dashboardId, connect.arrowId, { to }, { withSnapshot: false })
}
function onConnectUp(e: PointerEvent) {
  const c = connect
  connect = null
  if (!c?.arrowId) return
  const p = framePoint(e)
  const target = p && boxAt(p.x, p.y, new Set([props.element.id, c.arrowId]))
  if (target) updateBoardElement(props.dashboardId, c.arrowId, { to: { id: target } }, { withSnapshot: false })
}

// ---- Re-attaching a line's ends -----------------------------------------------------
// A selected line shows a handle on each end. Dragging one turns that end into a free
// point that follows the pointer; released over a box it binds there (and follows it
// from then on), over empty canvas it stays where it was dropped. An unbound legacy
// line becomes a bound-model one on the first such drag (its other end is pinned where
// it is drawn). One undo step per drag.
const lineEnds = computed(() => {
  if (connector.value) return { from: connector.value.start, to: connector.value.end }
  const p = linePts.value
  return { from: { x: p.x1, y: p.y1 }, to: { x: p.x2, y: p.y2 } }
})
let endDrag: { which: 'from' | 'to'; x: number; y: number; moved: boolean } | null = null
function startEndDrag(e: PointerEvent, which: 'from' | 'to') {
  if (e.button !== 0 || frozen.value || stacked.value) return
  endDrag = { which, x: e.clientX, y: e.clientY, moved: false }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function onEndMove(e: PointerEvent) {
  const d = endDrag
  if (!d) return
  if (!d.moved) {
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_THRESHOLD_PX) return
    d.moved = true
    beginGesture()
    interacting.value = true
    // Pin both ends in the bound model before moving one.
    if (!props.element.from || !props.element.to) {
      const s = canvas.size.value
      const abs = (p: { x: number; y: number }) => ({ x: Math.max(0, (box.value.x + p.x) / s.w), y: Math.max(0, (box.value.y + p.y) / s.h) })
      patch({ from: props.element.from ?? abs(lineEnds.value.from), to: props.element.to ?? abs(lineEnds.value.to), reverse: undefined }, false)
    }
  }
  const pt = framePoint(e)
  if (pt) patch({ [d.which]: pt }, false)
}
function onEndUp(e: PointerEvent) {
  const d = endDrag
  endDrag = null
  if (!d?.moved) return
  const p = framePoint(e)
  const target = p && boxAt(p.x, p.y, new Set([props.element.id]))
  if (target) patch({ [d.which]: { id: target } }, false)
  interacting.value = false
  endGesture()
}

function toggleChecklist(index: number) {
  if (frozen.value) return
  patch({ content: toggleChecklistItem(props.element.content, index) })
}
const { resolveSite } = useSitePreview()
function setLinkUrl(e: Event) {
  const v = (e.target as HTMLInputElement).value.trim()
  if (v === (props.element.src ?? '')) return
  patch({ src: v })
  // A blank card takes the page's own title and summary, so it reads (and the copilot
  // sees it) as more than a URL. Never over what someone wrote.
  const url = safeLinkHref(v)
  if (url && !(props.element.content ?? '').trim()) {
    void resolveSite(url).then((s) => {
      const text = [s?.title, s?.description].filter(Boolean).join('\n').slice(0, 600)
      if (text && !(props.element.content ?? '').trim() && props.element.src === v) patch({ content: text }, false)
    })
  }
}
const swatches = computed(() => (props.element.kind === 'note' ? BOARD_NOTE_COLORS : BOARD_PALETTE))

// ---- SVG geometry -----------------------------------------------------------
const shapePad = computed(() => Math.max(8, thickness.value))
const shapeD = computed(() => (isShape.value ? shapePath(props.element.kind, box.value.w, box.value.h, shapePad.value) : null))
const strokeD = computed(() => (isDraw.value ? strokePath(props.element.points, box.value.w, box.value.h) : ''))
const heads = computed(() => boardHeads(props.element))
// One path for every line: the routed one when bound, else the box's legacy diagonal.
const lineD = computed(() => {
  if (connector.value) return connector.value.d
  const p = linePts.value
  return `M${p.x1},${p.y1} L${p.x2},${p.y2}`
})
// The toolbar keeps its size on screen whatever the zoom (unreadable at 10% otherwise),
// and hangs from the element's right edge when it would run off the visible canvas.
const TOOLBAR_W = 460
const toolbarFlip = computed(() => {
  const v = canvas.view.value
  return !!v.w && box.value.x + TOOLBAR_W / (canvas.zoom.value || 1) > v.x + v.w
})
const toolbarScale = computed(() => {
  const z = canvas.zoom.value || 1
  // A turned element's toolbar is turned back, so it always reads level.
  const parts = [rotation.value ? `rotate(${-rotation.value}deg)` : '', z === 1 ? '' : `scale(${1 / z})`].filter(Boolean)
  return parts.length ? { transform: parts.join(' '), transformOrigin: `${box.value.y < 48 ? 'top' : 'bottom'} ${toolbarFlip.value ? 'right' : 'left'}` } : undefined
})
const labelAt = computed(() => connector.value?.mid ?? { x: box.value.w / 2, y: box.value.h / 2 })
const linePts = computed(() => {
  const { w, h } = box.value
  const pad = Math.max(10, thickness.value * 3)
  let p: { x1: number, y1: number, x2: number, y2: number }
  switch (props.element.dir ?? 'h') {
    case 'v': p = { x1: w / 2, y1: pad, x2: w / 2, y2: h - pad }; break
    case 'dd': p = { x1: pad, y1: pad, x2: w - pad, y2: h - pad }; break
    case 'du': p = { x1: pad, y1: h - pad, x2: w - pad, y2: pad }; break
    default: p = { x1: pad, y1: h / 2, x2: w - pad, y2: h / 2 }
  }
  // `reverse` puts the arrowhead on the other end.
  return props.element.reverse ? { x1: p.x2, y1: p.y2, x2: p.x1, y2: p.y1 } : p
})
// A note's picture/clip sits on the paper above the text.
const noteMedia = computed(() => (props.element.kind === 'note' ? props.element.media : undefined))
const markerId = computed(() => `bd-ah-${props.element.id}`)
</script>

<template>
  <div
    class="group/board absolute"
    :class="[
      frozen || stacked || editing ? '' : 'cursor-move',
      // Keep media drags clean — no native blue text/image selection flash.
      isMedia || !editing ? 'select-none' : '',
      // A bound connector re-routes every frame its boxes move; a glide would lag them.
      interacting || connector ? '' : 'transition-[left,top,width,height] duration-300 ease-in-out',
      isArranging ? 'board-element--arranging' : '',
      // Lines and frames are hit on their stroke / title only, so what sits beneath
      // or inside them stays clickable (and a marquee can start inside a frame).
      isLinear || isFrame || isDraw ? 'pointer-events-none' : ''
    ]"
    :style="{
      left: `${box.x}px`,
      top: `${box.y}px`,
      width: `${box.w}px`,
      height: `${box.h}px`,
      zIndex,
      transform: rotation ? `rotate(${rotation}deg)` : undefined
    }"
    ref="rootEl"
    @pointerdown="onRootPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @click="onRootClick"
    @dblclick.stop="element.kind === 'video' ? toggleVideoPlayback() : startEdit()"
    @contextmenu.stop.prevent="emit('select', 'keep')"
    @dragstart.prevent
  >
    <!-- Selection / hover outline (a line shows it on its stroke instead) -->
    <div
      v-if="!isLinear"
      class="pointer-events-none absolute inset-0 rounded-lg transition"
      :class="selected ? 'ring-2 ring-primary/70' : 'group-hover/board:ring-1 group-hover/board:ring-primary/30'"
    />

    <!-- Note paper -->
    <div
      v-if="element.kind === 'note'"
      class="absolute inset-0 rounded-lg shadow-sm"
      :style="{ background: element.color || '#fef08a' }"
    />

    <!-- Uploaded image / video -->
    <div
      v-if="isMedia"
      class="absolute inset-0 overflow-hidden rounded-lg bg-muted/40 select-none"
      @dragstart.prevent
    >
      <img
        v-if="element.kind === 'image' && hasSrc"
        :src="element.src"
        alt=""
        class="board-media pointer-events-none h-full w-full object-contain"
        draggable="false"
      >
      <template v-else-if="element.kind === 'video' && hasSrc">
        <video
          ref="videoEl"
          :src="element.src"
          class="board-media h-full w-full object-contain"
          :class="videoControlsOpen ? 'pointer-events-auto' : 'pointer-events-none'"
          :controls="videoControlsOpen"
          :loop="videoLoop"
          :muted="videoMuted"
          playsinline
          preload="auto"
          draggable="false"
          @dragstart.prevent
          @play="onVideoPlay"
          @pause="onVideoPause"
          @ended="onVideoPause"
          @pointerdown="onVideoPointerDown"
          @pointermove="bumpVideoControlsActivity"
          @click="bumpVideoControlsActivity"
          @seeking="bumpVideoControlsActivity"
          @seeked="bumpVideoControlsActivity"
          @volumechange="onVideoVolumeChange"
        />
        <!-- Quick play when the native bar is collapsed. -->
        <button
          v-if="!videoControlsOpen"
          type="button"
          data-board-tool
          class="absolute left-1/2 top-1/2 z-10 flex size-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white shadow-md backdrop-blur-sm transition hover:bg-black/75"
          :class="videoChromeVisible"
          :aria-label="videoPlaying ? t('widget.board.pauseVideo') : t('widget.board.playVideo')"
          @pointerdown.stop
          @click.stop="toggleVideoPlayback()"
        >
          <UIcon :name="videoPlaying ? 'i-lucide-pause' : 'i-lucide-play'" class="size-6" :class="videoPlaying ? '' : 'translate-x-0.5'" />
        </button>
        <!-- Bottom chrome: controls / loop / mute — same hover fade as play. -->
        <div
          v-if="!videoControlsOpen"
          data-board-tool
          class="absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 transition"
          :class="videoChromeVisible"
          @pointerdown.stop
        >
          <button
            type="button"
            class="flex h-7 items-center gap-1 rounded-full bg-black/60 px-2.5 text-white shadow-md backdrop-blur-sm transition hover:bg-black/75"
            :aria-label="t('widget.board.videoControls')"
            @click.stop="openVideoControls()"
          >
            <UIcon name="i-lucide-sliders-horizontal" class="size-3.5" />
            <span class="text-[11px] font-medium leading-none">{{ t('widget.board.videoControls') }}</span>
          </button>
          <button
            type="button"
            class="flex size-7 items-center justify-center rounded-full bg-black/60 text-white shadow-md backdrop-blur-sm transition hover:bg-black/75"
            :class="videoLoop ? 'border border-dashed border-neutral-400/80' : ''"
            :aria-label="videoLoop ? t('widget.board.videoLoopOff') : t('widget.board.videoLoopOn')"
            :aria-pressed="videoLoop"
            @click.stop="toggleVideoLoop()"
          >
            <UIcon name="i-lucide-repeat" class="size-3.5" />
          </button>
          <button
            type="button"
            class="flex size-7 items-center justify-center rounded-full bg-black/60 text-white shadow-md backdrop-blur-sm transition hover:bg-black/75"
            :aria-label="videoMuted ? t('widget.board.videoUnmute') : t('widget.board.videoMute')"
            :aria-pressed="videoMuted"
            @click.stop="toggleVideoMute()"
          >
            <UIcon :name="videoMuted ? 'i-lucide-volume-x' : 'i-lucide-volume-2'" class="size-3.5" />
          </button>
        </div>
      </template>
      <div
        v-else
        class="flex h-full w-full items-center justify-center text-muted"
      >
        <UIcon :name="element.kind === 'video' ? 'i-lucide-video' : 'i-lucide-image'" class="size-8 opacity-50" />
      </div>
    </div>

    <!-- Shape / line drawing -->
    <svg v-else-if="isShape || isLinear" class="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
      <path
        v-if="shapeD"
        :d="shapeD"
        stroke-linejoin="round"
        :style="{ stroke: ink, fill: ink, fillOpacity: element.filled ? 0.18 : 0, strokeWidth: thickness }"
      />
      <template v-else>
        <defs v-if="heads.start || heads.end">
          <marker :id="markerId" markerWidth="7" markerHeight="6" refX="5.5" refY="3" orient="auto-start-reverse">
            <path d="M0,0 L6,3 L0,6 z" :style="{ fill: ink }" />
          </marker>
        </defs>
        <path
          v-if="selected"
          :d="lineD"
          fill="none"
          stroke-linecap="round"
          stroke-linejoin="round"
          class="stroke-primary/40"
          :style="{ strokeWidth: thickness + 6 }"
        />
        <path
          :d="lineD"
          fill="none"
          stroke-linecap="round"
          stroke-linejoin="round"
          :marker-start="heads.start ? `url(#${markerId})` : undefined"
          :marker-end="heads.end ? `url(#${markerId})` : undefined"
          :style="{ stroke: ink, strokeWidth: thickness }"
        />
        <!-- Wide invisible stroke: the line's hit area. -->
        <path
          :d="lineD"
          fill="none"
          stroke="transparent"
          stroke-linecap="round"
          :class="frozen || stacked ? '' : (connector ? 'cursor-pointer' : 'cursor-move')"
          :style="{ strokeWidth: Math.max(16, thickness + 12), pointerEvents: 'stroke' }"
        />
      </template>
    </svg>

    <!-- Pen stroke: hit on the stroke only, like a line -->
    <svg v-else-if="isDraw" class="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
      <path v-if="selected" :d="strokeD" fill="none" stroke-linecap="round" stroke-linejoin="round" class="stroke-primary/40" :style="{ strokeWidth: thickness + 6 }" />
      <path :d="strokeD" fill="none" stroke-linecap="round" stroke-linejoin="round" :style="{ stroke: ink, strokeWidth: thickness }" />
      <path
        :d="strokeD"
        fill="none"
        stroke="transparent"
        stroke-linecap="round"
        stroke-linejoin="round"
        :class="frozen || stacked ? '' : 'cursor-move'"
        :style="{ strokeWidth: Math.max(16, thickness + 12), pointerEvents: 'stroke' }"
      />
    </svg>

    <!-- Frame: a titled region; its stroke and title are the handles -->
    <svg v-else-if="isFrame" class="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
      <rect
        x="1"
        y="1"
        :width="Math.max(1, box.w - 2)"
        :height="Math.max(1, box.h - 2)"
        rx="12"
        stroke-dasharray="6 4"
        :style="{ stroke: element.color || 'var(--ui-border-accented, #94a3b8)', fill: element.color || 'var(--ui-text, #334155)', fillOpacity: 0.04, strokeWidth: 1.5 }"
      />
      <rect
        x="1"
        y="1"
        :width="Math.max(1, box.w - 2)"
        :height="Math.max(1, box.h - 2)"
        rx="12"
        fill="none"
        stroke="transparent"
        :class="frozen || stacked ? '' : 'cursor-move'"
        :style="{ strokeWidth: 14, pointerEvents: 'stroke' }"
      />
    </svg>

    <!-- Text: fills the box (text / note), or a centred label (shapes / lines) -->
    <!-- Note media: picture or clip on the paper, text below it -->
    <div
      v-if="noteMedia"
      class="pointer-events-none absolute inset-x-2 top-2 h-[52%] overflow-hidden rounded-md bg-black/5"
    >
      <img
        v-if="noteMedia.kind === 'image'"
        :src="noteMedia.src"
        alt=""
        class="h-full w-full object-cover"
        draggable="false"
      >
      <video
        v-else
        :src="noteMedia.src"
        class="h-full w-full object-cover"
        muted
        loop
        autoplay
        playsinline
      />
    </div>
    <div
      v-if="isText"
      class="absolute inset-x-0 bottom-0"
      :class="[element.kind === 'note' ? 'p-3' : 'p-2.5', noteMedia ? 'top-[54%]' : 'top-0']"
    >
      <div
        ref="textEl"
        class="h-full w-full overflow-auto whitespace-pre-wrap break-words outline-none"
        :class="editing ? 'cursor-text select-text' : 'pointer-events-none select-none'"
        :contenteditable="editing"
        spellcheck="false"
        :style="{ fontSize: `${fontSize}px`, lineHeight: 1.35, color: ink }"
        @input="onTextInput"
        @blur="stopEdit"
        @keydown="onTextKeydown"
      />
      <span
        v-if="!hasContent && !editing"
        class="pointer-events-none absolute left-2.5 top-2.5 opacity-40"
        :style="{ fontSize: `${fontSize}px`, color: ink }"
      >{{ t('widget.board.placeholder') }}</span>
    </div>
    <!-- Content cards: the rendered card, or its raw text while editing -->
    <div v-else-if="isCard" class="absolute inset-0">
      <DashboardBoardElementCard
        v-if="!editing"
        :element="element"
        :interactive="!frozen"
        @toggle="toggleChecklist"
      />
      <div v-show="editing" class="absolute inset-0 rounded-lg border border-primary/60 bg-elevated p-3 shadow-sm">
        <div
          ref="textEl"
          class="h-full w-full overflow-auto whitespace-pre-wrap break-words font-mono outline-none"
          :class="editing ? 'cursor-text select-text' : 'pointer-events-none select-none'"
          :contenteditable="editing"
          spellcheck="false"
          :style="{ fontSize: '13px', lineHeight: 1.45 }"
          @input="onTextInput"
          @blur="stopEdit"
          @keydown="onTextKeydown"
        />
      </div>
    </div>

    <!-- Frame title (also its drag handle) -->
    <div
      v-else-if="isFrame"
      class="pointer-events-auto absolute left-3 top-2 max-w-[calc(100%-1.5rem)] rounded-md px-1.5 py-0.5"
      :class="frozen || stacked || editing ? '' : 'cursor-move'"
    >
      <div
        ref="textEl"
        class="truncate whitespace-pre font-semibold outline-none"
        :class="editing ? 'cursor-text select-text' : 'select-none'"
        :contenteditable="editing"
        spellcheck="false"
        :style="{ fontSize: `${fontSize}px`, color: element.color || 'var(--ui-text-muted, #64748b)' }"
        @input="onTextInput"
        @blur="stopEdit"
        @keydown="onTextKeydown"
      />
      <span
        v-if="!hasContent && !editing"
        class="pointer-events-none font-semibold opacity-40"
        :style="{ fontSize: `${fontSize}px` }"
      >{{ t('widget.board.frame') }}</span>
    </div>

    <!-- A line's label sits on the line's midpoint (on a bound route, the route's) -->
    <div
      v-else-if="isLinear"
      v-show="hasContent || editing"
      class="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2"
      :style="{ left: `${labelAt.x}px`, top: `${labelAt.y}px` }"
    >
      <div
        ref="textEl"
        class="max-w-64 whitespace-pre-wrap break-words rounded-md px-2 py-0.5 text-center outline-none"
        :class="editing ? 'cursor-text select-text' : 'select-none'"
        :contenteditable="editing"
        spellcheck="false"
        :style="{ fontSize: `${fontSize}px`, lineHeight: 1.35, color: ink, background: 'var(--ui-bg, #ffffff)' }"
        @input="onTextInput"
        @blur="stopEdit"
        @keydown="onTextKeydown"
      />
    </div>

    <div
      v-else-if="!isMedia && !isDraw"
      class="pointer-events-none absolute inset-0 flex items-center justify-center"
    >
      <div
        ref="textEl"
        class="max-h-full overflow-hidden whitespace-pre-wrap break-words text-center outline-none"
        :class="[
          editing ? 'pointer-events-auto cursor-text select-text' : 'select-none',
          isLinear ? 'max-w-[85%] rounded-md px-2 py-0.5' : 'max-w-[calc(100%-2rem)]'
        ]"
        :contenteditable="editing"
        spellcheck="false"
        :style="{
          fontSize: `${fontSize}px`,
          lineHeight: 1.35,
          color: labelInk,
          background: isLinear && (hasContent || editing) ? 'var(--ui-bg, #ffffff)' : 'transparent'
        }"
        @input="onTextInput"
        @blur="stopEdit"
        @keydown="onTextKeydown"
      />
      <span
        v-if="!hasContent && !editing"
        class="pointer-events-none absolute opacity-0 transition-opacity group-hover/board:opacity-40"
        :class="selected ? 'opacity-40' : ''"
        :style="{ fontSize: `${fontSize}px`, color: labelInk }"
      >{{ t('widget.board.placeholder') }}</span>
    </div>

    <!-- Floating style toolbar (selected, screen unlocked) -->
    <div
      v-if="selected && solo && !locked"
      data-board-tool
      class="pointer-events-auto absolute z-10 flex items-center gap-0.5 rounded-lg border border-default bg-elevated/90 px-1 py-0.5 shadow-sm backdrop-blur"
      :class="[box.y < 48 ? 'top-full mt-1' : 'bottom-full mb-1', toolbarFlip ? 'right-0' : 'left-0']"
      :style="toolbarScale"
      @pointerdown.stop
      @click.stop
      @dblclick.stop
    >
      <template v-if="element.locked">
        <UTooltip :text="t('widget.board.unlock')">
          <UButton
            icon="i-lucide-lock-open"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('widget.board.unlock')"
            @click="patch({ locked: false })"
          />
        </UTooltip>
      </template>
      <template v-else>
        <template v-if="!isMedia">
          <UTooltip :text="t('widget.board.smaller')">
            <UButton icon="i-lucide-a-arrow-down" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.smaller')" @click="stepFontSize(-1)" />
          </UTooltip>
          <UTooltip :text="t('widget.board.bigger')">
            <UButton icon="i-lucide-a-arrow-up" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.bigger')" @click="stepFontSize(1)" />
          </UTooltip>
          <UTooltip v-if="isShape" :text="t('widget.board.fill')">
            <UButton icon="i-lucide-paint-bucket" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.fill')" @click="patch({ filled: !element.filled })" />
          </UTooltip>
          <UTooltip v-if="isLinear && !connector" :text="t('widget.board.rotate')">
            <UButton icon="i-lucide-rotate-cw" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.rotate')" @click="rotateDir()" />
          </UTooltip>
          <UTooltip v-if="connector" :text="t('widget.board.route')">
            <UButton :icon="ROUTE_ICONS[element.route ?? DEFAULT_ROUTE]" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.route')" @click="cycleRoute()" />
          </UTooltip>
          <UTooltip v-if="isLinear" :text="t('widget.board.head')">
            <UButton icon="i-lucide-arrow-right-left" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.head')" @click="cycleHead()" />
          </UTooltip>
          <input
            v-if="element.kind === 'link'"
            type="url"
            inputmode="url"
            :value="element.src ?? ''"
            :placeholder="t('widget.board.linkUrl')"
            :aria-label="t('widget.board.linkUrl')"
            class="h-6 w-44 rounded border border-default bg-default px-1.5 text-xs outline-none focus:border-primary"
            @keydown.enter="($event.target as HTMLInputElement).blur()"
            @keydown.stop
            @change="setLinkUrl"
          >
          <template v-if="isShape || isLinear || isDraw">
            <UTooltip :text="t('widget.board.thinner')">
              <UButton icon="i-lucide-minus" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.thinner')" @click="stepThickness(-1)" />
            </UTooltip>
            <UTooltip :text="t('widget.board.thicker')">
              <UButton icon="i-lucide-plus" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.thicker')" @click="stepThickness(1)" />
            </UTooltip>
          </template>
          <span class="mx-0.5 h-4 w-px bg-default" />
          <button
            v-for="c in swatches"
            :key="c || 'theme'"
            type="button"
            class="size-3.5 shrink-0 rounded-full border border-default"
            :style="{ background: c || 'var(--ui-text, #334155)' }"
            :aria-label="t('widget.board.color')"
            @click="patch({ color: c })"
          />
          <span class="mx-0.5 h-4 w-px bg-default" />
        </template>
        <UTooltip
          v-if="element.kind === 'video' && hasSrc"
          :text="videoPlaying ? t('widget.board.pauseVideo') : t('widget.board.playVideo')"
        >
          <UButton
            :icon="videoPlaying ? 'i-lucide-pause' : 'i-lucide-play'"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="videoPlaying ? t('widget.board.pauseVideo') : t('widget.board.playVideo')"
            @click="toggleVideoPlayback()"
          />
        </UTooltip>
        <UTooltip v-if="isMedia" :text="t('widget.board.replaceMedia')">
          <UButton
            icon="i-lucide-replace"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :loading="mediaUploading"
            :aria-label="t('widget.board.replaceMedia')"
            @click="replaceMedia()"
          />
        </UTooltip>
        <UTooltip :text="t('widget.board.toFront')">
          <UButton icon="i-lucide-arrow-up-to-line" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.toFront')" @click="reorderBoardElements(props.dashboardId, [element.id], 'front')" />
        </UTooltip>
        <UTooltip :text="t('widget.board.toBack')">
          <UButton icon="i-lucide-arrow-down-to-line" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.toBack')" @click="reorderBoardElements(props.dashboardId, [element.id], 'back')" />
        </UTooltip>
        <UTooltip :text="element.above ? t('widget.board.sendBelow') : t('widget.board.bringAbove')">
          <UButton
            :icon="element.above ? 'i-lucide-send-to-back' : 'i-lucide-bring-to-front'"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="element.above ? t('widget.board.sendBelow') : t('widget.board.bringAbove')"
            @click="patch({ above: !element.above })"
          />
        </UTooltip>
        <UTooltip :text="t('widget.board.lock')">
          <UButton icon="i-lucide-lock" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.lock')" @click="patch({ locked: true })" />
        </UTooltip>
        <UTooltip :text="t('widget.board.delete')">
          <UButton
            icon="i-lucide-trash-2"
            color="error"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('widget.board.delete')"
            @click="removeBoardElement(props.dashboardId, element.id)"
          />
        </UTooltip>
      </template>
    </div>

    <!-- Widget-style edge + corner grips (wide hit strips, visible pills) on every box.
         Hidden while stacked — the flow sizes the box, like WidgetBox's grips. -->
    <template v-if="!isLinear && selected && solo && !frozen && !stacked">
      <div
        v-if="!isFrame && !editing"
        data-board-grip
        role="slider"
        :aria-label="t('widget.board.rotateHandle')"
        :aria-valuenow="rotation"
        aria-valuemin="-180"
        aria-valuemax="180"
        class="pointer-events-auto absolute left-1/2 top-0 z-20 flex cursor-grab touch-none flex-col items-center"
        :style="{ transform: `translate(-50%, calc(-100% - 6px)) scale(${1 / (canvas.zoom.value || 1)})`, transformOrigin: 'bottom center' }"
        @pointerdown.stop="startRotate"
        @dblclick.stop="patch({ rotation: undefined })"
      >
        <span class="size-3.5 rounded-full border-2 border-primary bg-default shadow-sm" />
        <span class="h-3 w-px bg-primary/60" />
      </div>
      <div
        data-board-grip
        class="pointer-events-auto grip grip-h grip-always absolute inset-x-0 top-0 z-20 flex h-4 -translate-y-1/2 cursor-row-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="horizontal"
        :aria-label="t('widget.resizeTop')"
        @pointerdown.stop="onResizePointerDown($event, 'top')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-pill grip-pill-h" />
      </div>
      <div
        data-board-grip
        class="pointer-events-auto grip grip-v grip-always absolute inset-y-0 right-0 z-20 flex w-4 translate-x-1/2 cursor-col-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="vertical"
        :aria-label="t('widget.resizeRight')"
        @pointerdown.stop="onResizePointerDown($event, 'right')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-pill grip-pill-v" />
      </div>
      <div
        data-board-grip
        class="pointer-events-auto grip grip-h grip-always absolute inset-x-0 bottom-0 z-20 flex h-4 translate-y-1/2 cursor-row-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="horizontal"
        :aria-label="t('widget.resizeBottom')"
        @pointerdown.stop="onResizePointerDown($event, 'bottom')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-pill grip-pill-h" />
      </div>
      <div
        data-board-grip
        class="pointer-events-auto grip grip-v grip-always absolute inset-y-0 left-0 z-20 flex w-4 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="vertical"
        :aria-label="t('widget.resizeLeft')"
        @pointerdown.stop="onResizePointerDown($event, 'left')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-pill grip-pill-v" />
      </div>
      <div
        data-board-grip
        class="pointer-events-auto grip grip-corner grip-always absolute left-0 top-0 z-30 size-6 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize touch-none"
        @pointerdown.stop="onResizePointerDown($event, 'top-left')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-dot" />
      </div>
      <div
        data-board-grip
        class="pointer-events-auto grip grip-corner grip-always absolute right-0 top-0 z-30 size-6 -translate-y-1/2 translate-x-1/2 cursor-nesw-resize touch-none"
        @pointerdown.stop="onResizePointerDown($event, 'top-right')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-dot" />
      </div>
      <div
        data-board-grip
        class="pointer-events-auto grip grip-corner grip-always absolute bottom-0 left-0 z-30 size-6 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize touch-none"
        @pointerdown.stop="onResizePointerDown($event, 'bottom-left')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-dot" />
      </div>
      <div
        data-board-grip
        class="pointer-events-auto grip grip-corner grip-always absolute bottom-0 right-0 z-30 size-6 translate-x-1/2 translate-y-1/2 cursor-nwse-resize touch-none"
        @pointerdown.stop="onResizePointerDown($event, 'bottom-right')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-dot" />
      </div>
    </template>

    <!-- A selected line's end handles: drag one onto a box to re-attach it. -->
    <template v-if="isLinear && selected && solo && !frozen && !stacked && !editing">
      <span
        v-for="which in (['from', 'to'] as const)"
        :key="which"
        data-board-grip
        role="button"
        :aria-label="t('widget.board.connect')"
        class="pointer-events-auto absolute z-30 size-3.5 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none rounded-full border-2 border-primary bg-elevated shadow-sm"
        :style="{ left: `${lineEnds[which].x}px`, top: `${lineEnds[which].y}px` }"
        @pointerdown.stop="startEndDrag($event, which)"
        @click.stop
        @pointermove="onEndMove"
        @pointerup="onEndUp"
        @pointercancel="onEndUp"
      />
    </template>

    <!-- Anchor dots: drag one out to draw a connector bound to this box. -->
    <template v-if="!isLinear && !isDraw && !frozen && !stacked && !editing && !locked">
      <span
        v-for="side in ANCHORS"
        :key="side"
        data-board-grip
        role="button"
        :aria-label="t('widget.board.connect')"
        class="board-anchor pointer-events-auto absolute z-30 size-3 -translate-x-1/2 -translate-y-1/2 cursor-crosshair touch-none rounded-full border-2 border-primary bg-elevated opacity-0 shadow-sm transition-opacity group-hover/board:opacity-100"
        :style="ANCHOR_STYLE[side]"
        @pointerdown.stop="startConnect($event, side)"
        @click.stop
        @pointermove="onConnectMove"
        @pointerup="onConnectUp"
        @pointercancel="onConnectUp"
      />
    </template>
  </div>
</template>

<style scoped>
/* Gliding to a composed slot during Arrange — same spring as WidgetBox/GroupBox
   so a mixed screen (widgets + board media) re-composes as one motion. */
.board-element--arranging {
  transition-duration: 560ms !important;
  transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1) !important;
}

@media (prefers-reduced-motion: reduce) {
  .board-element--arranging {
    transition-duration: 0ms !important;
  }
}

/* Kill the browser's native image/video drag ghost + blue selection flash. */
.board-media {
  -webkit-user-drag: none;
  user-select: none;
  -webkit-user-select: none;
}

/* Same grip language as WidgetBox: wide hit strips, slim pills/dots that light
   up under the pointer. Selected media always shows them (grip-always). */
.grip-pill,
.grip-dot {
  display: block;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-text-dimmed) 55%, transparent);
  opacity: 0;
  transition: opacity 0.15s ease, background-color 0.15s ease, transform 0.15s ease;
}

.grip-pill-h {
  height: 3px;
  width: 2rem;
}

.grip-pill-v {
  width: 3px;
  height: 2rem;
}

.grip-dot {
  position: absolute;
  inset: 0;
  margin: auto;
  height: 7px;
  width: 7px;
}

.grip-always .grip-pill,
.grip-always .grip-dot {
  opacity: 0.55;
}

.grip:hover .grip-pill,
.grip:hover .grip-dot {
  opacity: 1;
  background: var(--ui-primary);
  transform: scale(1.15);
}

@media (pointer: coarse) {
  .grip-pill,
  .grip-dot {
    opacity: 0.55;
  }
}

@media (prefers-reduced-motion: reduce) {
  .grip-pill,
  .grip-dot {
    transition: none;
  }

  .grip:hover .grip-pill,
  .grip:hover .grip-dot {
    transform: none;
  }
}
</style>
