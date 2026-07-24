// useWidgetDrag — the pointer drag/resize interaction for a WidgetBox, extracted
// verbatim from WidgetBox.vue. Owns the `interacting` flag plus the window
// pointermove/pointerup wiring, and reports geometry changes back to the host via
// callbacks (so the store stays the single source of truth).
//
// Dragging clamps the widget inside the canvas and prevents content overlap,
// allowing a 1px border merge so magnetized neighbours don't draw a double border.
// Border/corner resizing updates the full rect in one patch, keeping opposite
// edges fixed as needed and avoiding mixed resize/update writes during a gesture.
//
// While the canvas is in small-screen reflow, positions come from the flow layout
// so the free gestures give way to two reflow-native ones: dragging floats the box
// over the stack and drops it onto another box to SWAP their stored rects (see
// useReflowSwap), and the bottom edge resizes the box's height (the flow's one
// free axis) by committing `fh` against the shared flow reference height.
import type { Ref } from 'vue'
import { flowRefHeight, MIN_PX, type Rect } from '~/utils/dashboard/layout'
import type { Widget } from '~/composables/widgets/useDashboards'
import { SCROLL_AXIS_MAX } from '~/utils/dashboard/layout'
import { useReflowSwap } from '~/composables/widgets/useReflowSwap'

const MAGNET_SNAP_PX = 3
const BORDER_MERGE_PX = 1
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
  // Client coords → canvas content coords (accounts for the reflow scroller).
  toContentPoint?: (clientX: number, clientY: number) => { x: number; y: number } | null
  // Nudge the reflow scroller while the pointer rides its top/bottom edge.
  edgeAutoScroll?: (clientY: number) => void
  // Commit a reflow swap drop: trade rects with `targetId` (store action).
  onSwap?: (targetId: string) => void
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
  cursor: Ref<string>
  // Visual float of the box while a reflow swap drag is in progress (transform
  // offset from its flow rect); null outside that gesture.
  dragOffset: Ref<{ x: number; y: number } | null>
  start: (e: PointerEvent, mode: 'drag' | 'resize', edge?: WidgetResizeEdge) => void
} {
  // True only while the user is actively dragging/resizing, so we can animate the
  // maximize/minimize toggle without the geometry transition lagging live moves.
  const interacting = ref(false)
  // The cursor for the active gesture. Drives a full-screen shield (in the box
  // components) that sits above sandboxed iframes so pointer moves never get
  // swallowed mid-gesture — the same technique the canvas uses for link/drop.
  const cursor = ref('')
  const dragOffset = ref<{ x: number; y: number } | null>(null)
  const swap = useReflowSwap()

  let mode: 'drag' | 'resize' | null = null
  // True while the active gesture is a reflow one (swap drag / flow height resize).
  let reflowGesture = false
  let startX = 0
  let startY = 0
  // Gesture-start point in canvas content coords (reflow swap drag only): the
  // float offset is content-point deltas so the ghost tracks the finger even as
  // the reflow scroller auto-scrolls underneath it.
  let startContent: { x: number; y: number } | null = null
  let origX = 0
  let origY = 0
  let origW = 0
  let origH = 0
  let hasMoved = false
  let resizeEdge: WidgetResizeEdge = 'bottom-right'

  // Pointer work is rAF-throttled: high-rate pointer devices can fire several
  // moves per frame, and drag collision checks still read sibling geometry.
  let dragRaf: number | null = null
  let pendingDrag: { x: number; y: number } | null = null

  // Resize uses the same coalescing; each frame writes one rect patch.
  let resizeRaf: number | null = null
  let pendingResize: { dx: number; dy: number; edge: WidgetResizeEdge } | null = null

  // Reflow swap drag coalescing: one float + target resolution per frame.
  let swapRaf: number | null = null
  let pendingSwap: { clientX: number; clientY: number; dx: number; dy: number } | null = null

  function flushSwap() {
    swapRaf = null
    const pending = pendingSwap
    if (!pending) return
    pendingSwap = null

    opts.edgeAutoScroll?.(pending.clientY)
    const pt = opts.toContentPoint?.(pending.clientX, pending.clientY) ?? null
    // Content-point delta when available (scroll-proof); client delta fallback.
    dragOffset.value =
      pt && startContent
        ? { x: pt.x - startContent.x, y: pt.y - startContent.y }
        : { x: pending.dx, y: pending.dy }

    // Resolve the hovered swap target by geometry against the flow rects.
    const self = opts.widgetId()
    let target: string | null = null
    if (pt) {
      for (const [id, r] of opts.reflowRects?.() ?? []) {
        if (id === self) continue
        if (pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h) {
          target = id
          break
        }
      }
    }
    swap.setSwap(self, target)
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
    const rawX = Math.min(Math.max(0, pending.x), maxX)
    const rawY = Math.min(Math.max(0, pending.y), maxY)
    const next = resolveDragRect({ x: cur.x, y: cur.y, w, h }, rawX, rawY, others)

    const patch: Partial<Widget> = {}
    if (Math.abs(next.x - cur.x) > 0.01) patch.fx = next.x / cw
    if (Math.abs(next.y - cur.y) > 0.01) patch.fy = next.y / ch
    if ('fx' in patch || 'fy' in patch) opts.onUpdate(patch)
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
    // commits `fh`, measured against the shared flow reference height. Capped so
    // the stored rect stays inside the classic canvas (fy + fh ≤ 1) unless the
    // screen scrolls vertically — a phone edit must never push the box off a
    // desktop viewport.
    if (reflowGesture) {
      const refH = flowRefHeight(ch)
      const minFh = MIN_PX.h / refH
      const fy = opts.px().y / ch
      const maxFh = opts.allowYScroll?.() ? 3 : Math.max(minFh, 1 - fy)
      const fh = Math.min(Math.max((origH + pending.dy) / refH, minFh), maxFh)
      opts.onUpdate({ fh })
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
    if (opts.pushNeighbors?.()) {
      let w = origW
      let h = origH
      if (movesRight) w = origW + dx
      if (movesLeft) w = origW - dx
      if (movesBottom) h = origH + dy
      if (movesTop) h = origH - dy
      opts.onResize({ w, h, fromLeft: movesLeft, fromTop: movesTop })
      return
    }

    const next = resolveResizeRect(edge, dx, dy, otherRects(), cw, ch)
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
    if (next === 'resize') opts.onResizeStart()
    startX = e.clientX
    startY = e.clientY
    startContent = reflowing ? (opts.toContentPoint?.(e.clientX, e.clientY) ?? null) : null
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

  function constrainX(fromX: number, toX: number, y: number, w: number, h: number, others: PxRect[]) {
    let x = toX
    if (toX > fromX) {
      for (const o of others) {
        if (rangesOverlap(y, y + h, o.y, o.y + o.h) && fromX + w <= o.x && toX + w > o.x) {
          x = Math.min(x, o.x - w + BORDER_MERGE_PX)
        }
      }
    } else if (toX < fromX) {
      for (const o of others) {
        if (rangesOverlap(y, y + h, o.y, o.y + o.h) && fromX >= o.x + o.w && toX < o.x + o.w) {
          x = Math.max(x, o.x + o.w - BORDER_MERGE_PX)
        }
      }
    }
    return snapX(x, y, w, h, others)
  }

  function constrainY(fromY: number, toY: number, x: number, w: number, h: number, others: PxRect[]) {
    let y = toY
    if (toY > fromY) {
      for (const o of others) {
        if (rangesOverlap(x, x + w, o.x, o.x + o.w) && fromY + h <= o.y && toY + h > o.y) {
          y = Math.min(y, o.y - h + BORDER_MERGE_PX)
        }
      }
    } else if (toY < fromY) {
      for (const o of others) {
        if (rangesOverlap(x, x + w, o.x, o.x + o.w) && fromY >= o.y + o.h && toY < o.y + o.h) {
          y = Math.max(y, o.y + o.h - BORDER_MERGE_PX)
        }
      }
    }
    return snapY(x, y, w, h, others)
  }

  function resolveDragRect(cur: PxRect, rawX: number, rawY: number, others: PxRect[]): PxRect {
    const x = snapX(rawX, rawY, cur.w, cur.h, others)
    const y = snapY(x, rawY, cur.w, cur.h, others)
    const full = { ...cur, x, y }
    if (!hits(full, others)) return full

    const cx = constrainX(cur.x, rawX, rawY, cur.w, cur.h, others)
    const cy = constrainY(cur.y, rawY, cx, cur.w, cur.h, others)
    const constrained = { ...cur, x: cx, y: cy }
    if (!hits(constrained, others)) return constrained

    const onlyX = constrainX(cur.x, rawX, cur.y, cur.w, cur.h, others)
    if (!hits({ ...cur, x: onlyX }, others)) return { ...cur, x: onlyX }

    const onlyY = constrainY(cur.y, rawY, cur.x, cur.w, cur.h, others)
    if (!hits({ ...cur, y: onlyY }, others)) return { ...cur, y: onlyY }

    return cur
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
      if (mode === 'drag') opts.onDragStart?.()
    }

    const dx = e.clientX - startX
    const dy = e.clientY - startY

    if (mode === 'drag' && reflowGesture) {
      // Reflow swap drag: float the box + resolve the drop target per frame.
      pendingSwap = { clientX: e.clientX, clientY: e.clientY, dx, dy }
      if (swapRaf == null) swapRaf = requestAnimationFrame(flushSwap)
    } else if (mode === 'drag') {
      pendingDrag = { x: origX + dx, y: origY + dy }
      if (dragRaf == null) dragRaf = requestAnimationFrame(flushDrag)
    } else if (mode === 'resize') {
      // Coalesce border resize work to one geometry update per frame.
      pendingResize = { dx, dy, edge: resizeEdge }
      if (resizeRaf == null) resizeRaf = requestAnimationFrame(flushResize)
    }
  }

  function onUp() {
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
      // Commit the swap before onDragEnd so the whole gesture (including the
      // store swap) coalesces into the single undo entry the gesture opened.
      if (reflowGesture && swap.targetId.value) opts.onSwap?.(swap.targetId.value)
      opts.onDragEnd?.()
    }
    mode = null
    reflowGesture = false
    interacting.value = false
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

  onBeforeUnmount(onUp)

  return { interacting, cursor, dragOffset, start }
}
