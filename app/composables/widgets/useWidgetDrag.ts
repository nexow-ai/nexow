// useWidgetDrag — the pointer drag/resize interaction for a WidgetBox, extracted
// verbatim from WidgetBox.vue. Owns the `interacting` flag plus the window
// pointermove/pointerup wiring, and reports geometry changes back to the host via
// callbacks (so the store stays the single source of truth).
//
// Dragging is FREE: the box goes wherever the pointer takes it, straight over its
// neighbours if that is where the user is heading. Nothing is a wall, so a screen
// can be rearranged without first clearing a landing strip — the overlap a drop
// creates is resolved on release, not prevented during the move. Two outcomes:
//   - released with the pointer over another box → the two SWAP rects (substitute
//     one widget for another in place);
//   - released anywhere else → the box keeps the spot it was dropped on and
//     whatever it landed on is shoved aside (the host's `onArrange`).
// A window (`floating`) skips both: it keeps the release spot, overlaps whatever
// is underneath, and is never offered as a swap partner.
// The magnet still snaps a near-miss edge into a 1px border merge, so deliberate
// alignment keeps clicking into place. Border/corner resizing updates the full
// rect in one patch, keeping opposite edges fixed as needed and avoiding mixed
// resize/update writes during a gesture.
//
// While the canvas is in small-screen reflow, positions come from the flow layout
// so the free gestures give way to two reflow-native ones: dragging floats the box
// over the stack and drops it onto another box to swap their slots in that stack,
// and the bottom edge resizes the box's height (the flow's one free axis). Both
// write PHONE-ONLY state — Dashboard.mobileOrder and the box's `mobileFh` — never
// the canvas fractions, so editing a screen on a phone leaves the desktop layout
// it was designed with exactly as it was. The swap HIGHLIGHT is shared by both
// layouts (see useBoxSwap); only what a drop commits differs.
import type { Ref } from 'vue'
import { flowRefHeight, MIN_PX, type Rect } from '~/utils/dashboard/layout'
import type { Widget } from '~/composables/widgets/useDashboards'
import { SCROLL_AXIS_MAX } from '~/utils/dashboard/layout'
import { useBoxSwap } from '~/composables/widgets/useBoxSwap'

const MAGNET_SNAP_PX = 3
const BORDER_MERGE_PX = 1
// Ceiling for a phone-side height, in flow reference heights. Generous (the stack
// scrolls) but bounded, so a runaway drag can't leave a box taller than any
// plausible screen and strand the rest of the stack below it.
const MAX_FLOW_FH = 6
export type WidgetResizeEdge =
  | 'top'
  | 'right'
  | 'bottom'
  | 'left'
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'

interface PxRect {
  x: number
  y: number
  w: number
  h: number
}

export function useWidgetDrag(opts: {
  widgetId: () => string
  canvasW: () => number
  canvasH: () => number
  siblings: () => Widget[]
  blocked: () => boolean // = isLocked || maximized
  // ---- Small-screen reflow gestures (all optional; absent = classic canvas) ----
  // True while the canvas renders from the flex-wrap reflow layout.
  reflow?: () => boolean
  // This box's flow-computed rect (gesture origin while reflowing).
  reflowRect?: () => Rect | null
  // Every box's flow rect, for resolving the swap drop target by geometry.
  reflowRects?: () => Map<string, Rect>
  // Client coords → canvas content coords (accounts for scroll and zoom).
  toContentPoint?: (clientX: number, clientY: number) => { x: number; y: number } | null
  // Pan the canvas while the pointer rides one of its edges; true when it moved.
  edgeAutoScroll?: (clientX: number, clientY: number) => boolean
  // Canvas zoom (1 = 100%). Client-pixel deltas are divided by it, so a gesture
  // moves the box by what the user sees rather than by raw mouse travel.
  zoom?: () => number
  // Commit a swap drop: trade places with `targetId` (store action). Both layouts
  // use it — the host decides whether that means canvas rects or phone-stack slots.
  onSwap?: (targetId: string) => void
  // Settle the free canvas after a drop that did NOT resolve to a swap: the box
  // is already where it was released, so this is where the boxes it landed on get
  // shoved out of the way (store action; see makeRoom in utils/dashboard/layout).
  // `prefer` is the axis the drop travelled along, so the shove carries on in the
  // direction the user was pushing rather than dropping a box out of its row.
  onArrange?: (prefer: 'x' | 'y' | null) => void
  /** Window mode: the drop overlaps freely. No swap, no shove, no magnet. */
  floating?: () => boolean
  // ---- Teleport gesture (free widgets only; see useWidgetTeleport) ------------
  // Dragging the box over a screen tab / workspace square moves the widget there
  // instead of repositioning it. While `hovering()` the box FREEZES where it is,
  // so the gesture reads as "it's going over there", not "it's being flung away".
  teleport?: {
    begin: () => void
    move: (clientX: number, clientY: number) => void
    hovering: () => boolean
    /** Commit the move; true when the widget left this screen. */
    drop: () => boolean
    cancel: () => void
  }
  // When true, widgets can be placed beyond the viewport on that axis.
  allowXScroll?: () => boolean
  allowYScroll?: () => boolean
  // When true, a grow-right / grow-down resize is routed through the cascade
  // engine (onResize) so neighbours are pushed; otherwise every resize clamps
  // at neighbours. Defaults to on when omitted.
  pushNeighbors?: () => boolean
  px: () => { x: number; y: number; w: number; h: number }
  onUpdate: (patch: Partial<Widget>) => void
  // `fromLeft`/`fromTop` tell the cascade which corner stays fixed so any edge can
  // push neighbours (not just grow-right / grow-down).
  onResize: (size: { w: number; h: number; fromLeft?: boolean; fromTop?: boolean }) => void
  onDragStart?: () => void
  onDragEnd?: () => void
  onResizeStart: () => void
  onResizeEnd: () => void
  onFocus: () => void
}): {
  interacting: Ref<boolean>
  /** True while this box is actually TRAVELLING (a drag past its first move), so
   *  the host can lift it above the boxes it is being dragged over. */
  dragging: Ref<boolean>
  cursor: Ref<string>
  // Visual float of the box while a reflow swap drag is in progress (transform
  // offset from its flow rect); null outside that gesture.
  dragOffset: Ref<{ x: number; y: number } | null>
  start: (e: PointerEvent, mode: 'drag' | 'resize', edge?: WidgetResizeEdge) => void
  /** Abort the active gesture without committing anything. */
  cancel: () => void
  /** Keyboard twin of a gesture: one discrete move / resize step, committed like a
   *  drop. False when the box can't take it right now. */
  nudge: (mode: 'drag' | 'resize', dx: number, dy: number, edge?: WidgetResizeEdge) => boolean
} {
  // True only while the user is actively dragging/resizing, so we can animate the
  // maximize/minimize toggle without the geometry transition lagging live moves.
  const interacting = ref(false)
  const dragging = ref(false)
  // The cursor for the active gesture. Drives a full-screen shield (in the box
  // components) that sits above sandboxed iframes so pointer moves never get
  // swallowed mid-gesture — the same technique the canvas uses for link/drop.
  const cursor = ref('')
  const dragOffset = ref<{ x: number; y: number } | null>(null)
  const swap = useBoxSwap()

  let mode: 'drag' | 'resize' | null = null
  // True while the active gesture is a reflow one (swap drag / flow height resize).
  let reflowGesture = false
  let startX = 0
  let startY = 0
  // Gesture-start point in canvas CONTENT coords. Every drag measures against it
  // rather than against client deltas, because the canvas moves under the pointer:
  // the reflow scroller auto-scrolls, the free canvas pans at its edges, and a
  // zoomed canvas turns one pixel of mouse travel into more (or less) than one
  // pixel of canvas. Content deltas are all three of those at once.
  let startContent: { x: number; y: number } | null = null
  let origX = 0
  let origY = 0
  let origW = 0
  let origH = 0
  let hasMoved = false
  let resizeEdge: WidgetResizeEdge = 'bottom-right'

  // Pointer work is rAF-throttled: high-rate pointer devices can fire several
  // moves per frame, and each one re-reads sibling geometry (magnet + swap target).
  let dragRaf: number | null = null
  let pendingDrag: { x: number; y: number; clientX: number; clientY: number } | null = null

  // Resize uses the same coalescing; each frame writes one rect patch.
  let resizeRaf: number | null = null
  let pendingResize: { dx: number; dy: number; edge: WidgetResizeEdge } | null = null

  // Reflow swap drag coalescing: one float + target resolution per frame.
  let swapRaf: number | null = null
  let pendingSwap: { clientX: number; clientY: number; dx: number; dy: number } | null = null

  // Edge panning: the last pointer position, replayed each frame for as long as
  // the canvas keeps scrolling under it (see flushDrag).
  let panRaf: number | null = null
  let panPending: { x: number; y: number; clientX: number; clientY: number } | null = null

  function panFrame() {
    panRaf = null
    const at = panPending
    if (mode !== 'drag' || !at) return
    pendingDrag = at
    flushDrag()
  }

  function stopPan() {
    if (panRaf != null) cancelAnimationFrame(panRaf)
    panRaf = null
    panPending = null
  }

  function flushSwap() {
    swapRaf = null
    const pending = pendingSwap
    if (!pending) return
    pendingSwap = null

    opts.edgeAutoScroll?.(pending.clientX, pending.clientY)
    const pt = opts.toContentPoint?.(pending.clientX, pending.clientY) ?? null
    // Content-point delta when available (scroll-proof); client delta fallback.
    dragOffset.value =
      pt && startContent
        ? { x: pt.x - startContent.x, y: pt.y - startContent.y }
        : { x: pending.dx, y: pending.dy }

    // Resolve the hovered swap target by geometry against the flow rects.
    const self = opts.widgetId()
    // Parked on a screen tab / workspace square: the drop moves the widget off
    // this screen, so no sibling may claim it as a swap partner.
    if (opts.teleport?.hovering()) {
      swap.setSwap(self, null)
      return
    }
    let target: string | null = null
    if (pt) {
      for (const [id, r] of opts.reflowRects?.() ?? []) {
        if (id === self || lockedSibling(id)) continue
        if (pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h) {
          target = id
          break
        }
      }
    }
    swap.setSwap(self, target)
  }

  /** A box that refuses to be rearranged is never offered as a swap partner —
   *  the store would turn the drop down, and a ring that promises nothing is
   *  worse than no ring at all. */
  function lockedSibling(id: string): boolean {
    return !!opts.siblings().find((s) => s.id === id)?.locked
  }

  /**
   * The free-canvas twin of the flow hit-test above: which box is the POINTER
   * over right now? (Not the dragged box's rect, which by definition covers
   * whatever it is being dragged across — the pointer is the aim.) Dropping there
   * substitutes the two widgets, so the answer also drives the target's ring.
   */
  function freeSwapTargetAt(clientX: number, clientY: number): string | null {
    if (opts.teleport?.hovering()) return null
    const pt = opts.toContentPoint?.(clientX, clientY)
    if (!pt) return null
    const cw = opts.canvasW()
    const ch = opts.canvasH()
    const self = opts.widgetId()
    const sibs = opts.siblings()
    // Back to front: the last box painted is the one the user sees on top.
    for (let i = sibs.length - 1; i >= 0; i--) {
      const s = sibs[i]
      if (!s || s.id === self || s.locked || s.floating) continue
      const x = s.fx * cw
      const y = s.fy * ch
      if (pt.x >= x && pt.x <= x + s.fw * cw && pt.y >= y && pt.y <= y + s.fh * ch) return s.id
    }
    return null
  }

  function flushDrag() {
    dragRaf = null
    const pending = pendingDrag
    if (!pending) return
    pendingDrag = null

    const cw = opts.canvasW()
    const ch = opts.canvasH()
    if (!cw || !ch) return

    const others = otherRects()
    const cur = opts.px()
    const w = cur.w
    const h = cur.h
    const maxX = opts.allowXScroll?.() ? SCROLL_AXIS_MAX - w : Math.max(0, cw - w)
    const maxY = opts.allowYScroll?.() ? SCROLL_AXIS_MAX - h : Math.max(0, ch - h)
    // Where the pointer is on the CANVAS, not how far the mouse has travelled.
    // The two stop agreeing the moment the canvas moves underneath the gesture —
    // which is exactly what edge panning does, and the only way a box can be
    // carried to a part of a scrollable screen that isn't on screen yet.
    const panned = opts.edgeAutoScroll?.(pending.clientX, pending.clientY) ?? false
    const pt = opts.toContentPoint?.(pending.clientX, pending.clientY) ?? null
    const target = pt && startContent
      ? { x: origX + (pt.x - startContent.x), y: origY + (pt.y - startContent.y) }
      : pending
    // Keep panning while the pointer sits in the edge zone. It has to be its own
    // frame loop: a pointer held still fires no events, and holding still at the
    // edge is precisely how you ask a canvas to keep scrolling.
    if (panned) {
      panPending = pending
      if (panRaf == null) panRaf = requestAnimationFrame(panFrame)
    }
    const rawX = Math.min(Math.max(0, target.x), maxX)
    const rawY = Math.min(Math.max(0, target.y), maxY)
    // A window tracks the pointer exactly — no magnet into the tiling, and no
    // swap highlight, because releasing it never trades places or shoves.
    const next = resolveDragRect(
      { x: cur.x, y: cur.y, w, h },
      rawX,
      rawY,
      opts.floating?.() ? [] : others
    )
    swap.setSwap(
      opts.widgetId(),
      opts.floating?.() ? null : freeSwapTargetAt(pending.clientX, pending.clientY)
    )

    const patch: Partial<Widget> = {}
    if (Math.abs(next.x - cur.x) > 0.01) patch.fx = next.x / cw
    if (Math.abs(next.y - cur.y) > 0.01) patch.fy = next.y / ch
    if ('fx' in patch || 'fy' in patch) opts.onUpdate(patch)
  }

  /** The axis this drop mainly travelled along, or null for a move too small to
   *  read a direction from. */
  function travelAxis(): 'x' | 'y' | null {
    const cur = opts.px()
    const dx = Math.abs(cur.x - origX)
    const dy = Math.abs(cur.y - origY)
    if (Math.max(dx, dy) < 1) return null
    return dx >= dy ? 'x' : 'y'
  }

  /** Put the box back where the gesture picked it up (no-op if unmeasured). */
  function restoreOrigin() {
    const cw = opts.canvasW()
    const ch = opts.canvasH()
    if (!cw || !ch) return
    opts.onUpdate({ fx: origX / cw, fy: origY / ch })
  }

  function flushResize() {
    resizeRaf = null
    const pending = pendingResize
    if (!pending) return
    pendingResize = null
    const cw = opts.canvasW()
    const ch = opts.canvasH()
    if (!cw || !ch) return

    // Reflow height resize: the flow layout owns x/y/w, so the gesture only
    // commits a height, measured against the shared flow reference height. It
    // lands in `mobileFh` — the phone's own override — never in the canvas `fh`,
    // so making a box taller here can't reshape the desktop layout. That also
    // means there is nothing to cap it against: the phone stack scrolls, so a box
    // may be several viewports tall (MAX_FLOW_FH) without pushing anything off a
    // desktop screen it no longer shares geometry with.
    if (reflowGesture) {
      const refH = flowRefHeight(ch)
      const minFh = MIN_PX.h / refH
      const fh = Math.min(Math.max((origH + pending.dy) / refH, minFh), MAX_FLOW_FH)
      opts.onUpdate({ mobileFh: fh })
      return
    }

    const { edge, dx, dy } = pending
    const movesLeft = edge === 'left' || edge === 'top-left' || edge === 'bottom-left'
    const movesRight = edge === 'right' || edge === 'top-right' || edge === 'bottom-right'
    const movesTop = edge === 'top' || edge === 'top-left' || edge === 'top-right'
    const movesBottom = edge === 'bottom' || edge === 'bottom-left' || edge === 'bottom-right'

    // With neighbour-pushing on, ANY edge routes through the cascade engine
    // (onResize). The cascade only grows toward bottom-right, so the store mirrors
    // the layout for left/top edges — `fromLeft`/`fromTop` select the fixed corner.
    // A window grows over its neighbours instead of pushing them. The cascade
    // (and the clamp-at-neighbour fallback) are both tiling behaviour.
    if (opts.pushNeighbors?.() && !opts.floating?.()) {
      let w = origW
      let h = origH
      if (movesRight) w = origW + dx
      if (movesLeft) w = origW - dx
      if (movesBottom) h = origH + dy
      if (movesTop) h = origH - dy
      opts.onResize({ w, h, fromLeft: movesLeft, fromTop: movesTop })
      return
    }

    const next = resolveResizeRect(edge, dx, dy, opts.floating?.() ? [] : otherRects(), cw, ch)
    const patch: Partial<Widget> = {}
    if (Math.abs(next.x - origX) > 0.01) patch.fx = next.x / cw
    if (Math.abs(next.y - origY) > 0.01) patch.fy = next.y / ch
    if (Math.abs(next.w - origW) > 0.01) patch.fw = next.w / cw
    if (Math.abs(next.h - origH) > 0.01) patch.fh = next.h / ch
    if ('fx' in patch || 'fy' in patch || 'fw' in patch || 'fh' in patch) opts.onUpdate(patch)
  }

  function start(e: PointerEvent, next: 'drag' | 'resize', edge: WidgetResizeEdge = 'bottom-right') {
    if (e.button !== 0) return
    if (opts.blocked()) return
    const reflowing = !!opts.reflow?.()
    // Reflow keeps exactly two gestures: swap drag + bottom-edge height resize.
    if (reflowing && next === 'resize' && edge !== 'bottom') return
    mode = next
    reflowGesture = reflowing
    resizeEdge = edge
    hasMoved = false
    interacting.value = true
    cursor.value = cursorFor(next, edge)
    opts.onFocus()
    // Arm the screen/workspace drop targets for the whole drag (free canvas AND
    // reflow — moving a widget off a phone-sized screen matters more, not less).
    if (next === 'drag') opts.teleport?.begin()
    if (next === 'resize') opts.onResizeStart()
    startX = e.clientX
    startY = e.clientY
    startContent = opts.toContentPoint?.(e.clientX, e.clientY) ?? null
    // Reflow gestures originate from the flow rect (what the user actually sees),
    // classic ones from the fraction-derived rect.
    const p = (reflowing ? opts.reflowRect?.() : null) ?? opts.px()
    origX = p.x
    origY = p.y
    origW = p.w
    origH = p.h
    // Capture the pointer so a release outside the window still delivers pointerup
    // (otherwise listeners stay attached and the widget "sticks" to the cursor).
    ;(e.target as Element | null)?.setPointerCapture?.(e.pointerId)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    e.preventDefault()
    e.stopPropagation()
  }

  // Map a gesture to its cursor so the gesture shield shows a stable resize/grab
  // cursor even as the pointer travels over other widgets' iframes.
  function cursorFor(next: 'drag' | 'resize', edge: WidgetResizeEdge): string {
    if (next === 'drag') return 'grabbing'
    switch (edge) {
      case 'top':
      case 'bottom':
        return 'ns-resize'
      case 'left':
      case 'right':
        return 'ew-resize'
      case 'top-right':
      case 'bottom-left':
        return 'nesw-resize'
      default:
        return 'nwse-resize'
    }
  }

  // Other widgets as pixel rectangles (for drag collision).
  function otherRects(): PxRect[] {
    return opts
      .siblings()
      .filter((s) => s.id !== opts.widgetId())
      .map((s) => ({
        x: s.fx * opts.canvasW(),
        y: s.fy * opts.canvasH(),
        w: s.fw * opts.canvasW(),
        h: s.fh * opts.canvasH()
      }))
  }

  function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number) {
    return aStart < bEnd && aEnd > bStart
  }

  function hits(r: PxRect, others: PxRect[]) {
    return others.some(
      (o) =>
        r.x < o.x + o.w - BORDER_MERGE_PX &&
        r.x + r.w - BORDER_MERGE_PX > o.x &&
        r.y < o.y + o.h - BORDER_MERGE_PX &&
        r.y + r.h - BORDER_MERGE_PX > o.y
    )
  }

  function snapX(x: number, y: number, w: number, h: number, others: PxRect[]) {
    let best = x
    let bestGap = MAGNET_SNAP_PX + 1
    for (const o of others) {
      if (!rangesOverlap(y, y + h, o.y, o.y + o.h)) continue
      for (const edge of [o.x - w + BORDER_MERGE_PX, o.x + o.w - BORDER_MERGE_PX]) {
        const gap = Math.abs(x - edge)
        if (gap <= MAGNET_SNAP_PX && gap < bestGap && !hits({ x: edge, y, w, h }, others)) {
          best = edge
          bestGap = gap
        }
      }
    }
    return best
  }

  function snapY(x: number, y: number, w: number, h: number, others: PxRect[]) {
    let best = y
    let bestGap = MAGNET_SNAP_PX + 1
    for (const o of others) {
      if (!rangesOverlap(x, x + w, o.x, o.x + o.w)) continue
      for (const edge of [o.y - h + BORDER_MERGE_PX, o.y + o.h - BORDER_MERGE_PX]) {
        const gap = Math.abs(y - edge)
        if (gap <= MAGNET_SNAP_PX && gap < bestGap && !hits({ x, y: edge, w, h }, others)) {
          best = edge
          bestGap = gap
        }
      }
    }
    return best
  }

  /**
   * Where the box lands this frame. Neighbours are NOT obstacles — the box tracks
   * the pointer straight across them, because "move this there" shouldn't require
   * first clearing a path (what the drop does with the resulting overlap is
   * onUp's business: swap, or shove the neighbours aside). The magnet is all that
   * remains of the old collision pass, and it only ever fires on a position that
   * doesn't overlap, so a near-miss still clicks into a merged border.
   */
  function resolveDragRect(cur: PxRect, rawX: number, rawY: number, others: PxRect[]): PxRect {
    const x = snapX(rawX, rawY, cur.w, cur.h, others)
    const y = snapY(x, rawY, cur.w, cur.h, others)
    return { ...cur, x, y }
  }

  function resolveResizeRect(
    edge: WidgetResizeEdge,
    dx: number,
    dy: number,
    others: PxRect[],
    cw: number,
    ch: number
  ): PxRect {
    let left = origX
    let top = origY
    let right = origX + origW
    let bottom = origY + origH
    const movesLeft = edge === 'left' || edge === 'top-left' || edge === 'bottom-left'
    const movesRight = edge === 'right' || edge === 'top-right' || edge === 'bottom-right'
    const movesTop = edge === 'top' || edge === 'top-left' || edge === 'top-right'
    const movesBottom = edge === 'bottom' || edge === 'bottom-left' || edge === 'bottom-right'

    const maxW = opts.allowXScroll?.() ? SCROLL_AXIS_MAX : cw
    const maxH = opts.allowYScroll?.() ? SCROLL_AXIS_MAX : ch

    if (movesLeft) left = Math.min(Math.max(0, origX + dx), right - MIN_PX.w)
    if (movesRight) right = Math.max(Math.min(maxW, right + dx), left + MIN_PX.w)
    if (movesTop) top = Math.min(Math.max(0, origY + dy), bottom - MIN_PX.h)
    if (movesBottom) bottom = Math.max(Math.min(maxH, bottom + dy), top + MIN_PX.h)

    for (const o of others) {
      if ((movesLeft || movesRight) && rangesOverlap(top, bottom, o.y, o.y + o.h)) {
        if (movesLeft && origX >= o.x + o.w && left < o.x + o.w) left = Math.max(left, o.x + o.w - BORDER_MERGE_PX)
        if (movesRight && origX + origW <= o.x && right > o.x) right = Math.min(right, o.x + BORDER_MERGE_PX)
      }
      if ((movesTop || movesBottom) && rangesOverlap(left, right, o.x, o.x + o.w)) {
        if (movesTop && origY >= o.y + o.h && top < o.y + o.h) top = Math.max(top, o.y + o.h - BORDER_MERGE_PX)
        if (movesBottom && origY + origH <= o.y && bottom > o.y) bottom = Math.min(bottom, o.y + BORDER_MERGE_PX)
      }
    }

    left = Math.min(left, right - MIN_PX.w)
    right = Math.max(right, left + MIN_PX.w)
    top = Math.min(top, bottom - MIN_PX.h)
    bottom = Math.max(bottom, top + MIN_PX.h)

    const next = { x: left, y: top, w: right - left, h: bottom - top }
    return hits(next, others) ? { x: origX, y: origY, w: origW, h: origH } : next
  }

  function onMove(e: PointerEvent) {
    if (!hasMoved) {
      hasMoved = true
      if (mode === 'drag') {
        dragging.value = true
        opts.onDragStart?.()
      }
    }

    // Mouse travel is in SCREEN pixels; the canvas thinks in its own, which a
    // zoom makes bigger or smaller. Everything below wants canvas pixels.
    const scale = opts.zoom?.() || 1
    const dx = (e.clientX - startX) / scale
    const dy = (e.clientY - startY) / scale

    if (mode === 'drag') opts.teleport?.move(e.clientX, e.clientY)

    if (mode === 'drag' && reflowGesture) {
      // Reflow swap drag: float the box + resolve the drop target per frame.
      pendingSwap = { clientX: e.clientX, clientY: e.clientY, dx, dy }
      if (swapRaf == null) swapRaf = requestAnimationFrame(flushSwap)
    } else if (mode === 'drag') {
      // Over a teleport target the box holds its ground — the pending move is
      // dropped rather than queued, so releasing there doesn't also shove it.
      if (opts.teleport?.hovering()) {
        pendingDrag = null
        // …and no sibling may claim the drop either (the widget is leaving).
        swap.setSwap(opts.widgetId(), null)
        return
      }
      pendingDrag = { x: origX + dx, y: origY + dy, clientX: e.clientX, clientY: e.clientY }
      if (dragRaf == null) dragRaf = requestAnimationFrame(flushDrag)
    } else if (mode === 'resize') {
      // Measured in content px where the canvas can convert (like a drag): that is the
      // canvas zoom AND the app's UI zoom, which a screen-px delta over the canvas zoom
      // alone misses — the grip ran ahead of the pointer by the UI zoom factor.
      const pt = startContent ? opts.toContentPoint?.(e.clientX, e.clientY) : null
      const rdx = pt ? pt.x - startContent!.x : dx
      const rdy = pt ? pt.y - startContent!.y : dy
      // Coalesce border resize work to one geometry update per frame.
      pendingResize = { dx: rdx, dy: rdy, edge: resizeEdge }
      if (resizeRaf == null) resizeRaf = requestAnimationFrame(flushResize)
    }
  }

  function onUp() {
    // The canvas stops panning the instant the pointer is up — the loop below
    // would otherwise keep scrolling the screen after the drop.
    stopPan()
    // Apply the final size synchronously so the gesture ends on the exact release
    // position, not the last frame's coalesced value.
    if (dragRaf != null) {
      cancelAnimationFrame(dragRaf)
      flushDrag()
    }
    if (resizeRaf != null) {
      cancelAnimationFrame(resizeRaf)
      flushResize()
    }
    if (swapRaf != null) {
      cancelAnimationFrame(swapRaf)
      flushSwap()
    }
    if (mode === 'resize') opts.onResizeEnd()
    else if (mode === 'drag' && hasMoved) {
      // A teleport drop wins over every in-screen outcome: the widget leaves this
      // screen entirely, so a swap with a sibling it no longer neighbours is moot.
      // Commit before onDragEnd so the whole gesture (including the store
      // mutation) coalesces into the single undo entry the gesture opened.
      const teleported = opts.teleport?.drop() ?? false
      const target = teleported ? null : swap.targetId.value
      if (target) {
        // Released over another box: the two trade places. On the free canvas the
        // live drag has already carried this box across the screen, so put it back
        // first — swapping reads the CURRENT rects, and the pair has to trade the
        // spots they occupied when the gesture began, not mid-flight geometry.
        if (!reflowGesture) restoreOrigin()
        opts.onSwap?.(target)
      } else if (!teleported && !reflowGesture && !opts.floating?.()) {
        // Dropped on open canvas: it stays exactly where it was released and the
        // host makes room for it by shoving whatever it landed on out of the way,
        // in the direction the drop itself was travelling. A window skips this —
        // the overlap is what the user asked for.
        opts.onArrange?.(travelAxis())
      }
      opts.onDragEnd?.()
    } else if (mode === 'drag') {
      // Released without moving (a plain click on the header) — disarm.
      opts.teleport?.cancel()
    }
    teardown()
  }

  function teardown() {
    stopPan()
    mode = null
    reflowGesture = false
    interacting.value = false
    dragging.value = false
    cursor.value = ''
    dragOffset.value = null
    startContent = null
    pendingDrag = null
    pendingResize = null
    pendingSwap = null
    // Only clear the shared swap state we own — onUp also fires on unmount, and
    // another box may be mid-swap-drag.
    if (swap.sourceId.value === opts.widgetId()) swap.clearSwap()
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
  }

  /**
   * Abort the active gesture, committing nothing. Used when a long press takes
   * over a touch that had already armed a drag (see useLongPress): the menu it
   * opens must not also leave the box mid-drag, with its pointer shield up over
   * the menu it just opened.
   */
  function cancel() {
    if (!mode) return
    if (dragRaf != null) {
      cancelAnimationFrame(dragRaf)
      dragRaf = null
    }
    if (resizeRaf != null) {
      cancelAnimationFrame(resizeRaf)
      resizeRaf = null
    }
    if (swapRaf != null) {
      cancelAnimationFrame(swapRaf)
      swapRaf = null
    }
    // Close whatever start()/the first move opened — an undo gesture, the armed
    // teleport targets — without letting any of them commit.
    if (mode === 'resize') opts.onResizeEnd()
    else {
      opts.teleport?.cancel()
      if (hasMoved) opts.onDragEnd?.()
    }
    teardown()
  }

  /**
   * The keyboard twin of a pointer gesture: ONE discrete step (canvas px),
   * committed exactly like a tiny drag that was dropped — the same clamp and magnet
   * for a move, then the same make-room shove (`onArrange`) on the free canvas; the
   * same cascade-or-clamp path and resize start/end hooks for a resize. So the
   * store, undo and the neighbours behave exactly as they do for the mouse. No swap
   * and no teleport: those are aimed with the pointer.
   *
   * Refused (false) while a pointer gesture owns the box, when it is blocked
   * (locked / maximized), and in the small-screen reflow, whose layout is a stack
   * rearranged by swapping — not something an arrow key can express.
   */
  function nudge(next: 'drag' | 'resize', dx: number, dy: number, edge: WidgetResizeEdge = 'bottom-right'): boolean {
    if (mode || opts.blocked() || opts.reflow?.()) return false
    const cw = opts.canvasW()
    const ch = opts.canvasH()
    if (!cw || !ch) return false
    const cur = opts.px()
    origX = cur.x
    origY = cur.y
    origW = cur.w
    origH = cur.h
    reflowGesture = false
    opts.onFocus()

    if (next === 'resize') {
      opts.onResizeStart()
      pendingResize = { dx, dy, edge }
      flushResize()
      opts.onResizeEnd()
      return true
    }

    const maxX = opts.allowXScroll?.() ? SCROLL_AXIS_MAX - cur.w : Math.max(0, cw - cur.w)
    const maxY = opts.allowYScroll?.() ? SCROLL_AXIS_MAX - cur.h : Math.max(0, ch - cur.h)
    const rawX = Math.min(Math.max(0, cur.x + dx), maxX)
    const rawY = Math.min(Math.max(0, cur.y + dy), maxY)
    const floating = !!opts.floating?.()
    const to = resolveDragRect(cur, rawX, rawY, floating ? [] : otherRects())
    const patch: Partial<Widget> = {}
    if (Math.abs(to.x - cur.x) > 0.01) patch.fx = to.x / cw
    if (Math.abs(to.y - cur.y) > 0.01) patch.fy = to.y / ch
    // Already against the canvas edge in that direction: nothing to commit.
    if (!('fx' in patch) && !('fy' in patch)) return true
    opts.onDragStart?.()
    opts.onUpdate(patch)
    if (!floating) opts.onArrange?.(Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y')
    opts.onDragEnd?.()
    return true
  }

  onBeforeUnmount(onUp)

  return { interacting, dragging, cursor, dragOffset, start, cancel, nudge }
}
