// useWidgetDrag — the pointer drag/resize interaction for a WidgetBox, extracted
// verbatim from WidgetBox.vue. Owns the `interacting` flag plus the window
// pointermove/pointerup wiring, and reports geometry changes back to the host via
// callbacks (so the store stays the single source of truth).
//
// Dragging clamps the widget inside the canvas and prevents content overlap,
// allowing a 1px border merge so magnetized neighbours don't draw a double border.
// Right/bottom resizing hands the desired size to the cascade engine; left/top
// resizing moves the near edge directly while keeping the opposite edge fixed.
import type { Ref } from 'vue'
import { MIN_PX } from '~/utils/dashboard/layout'
import type { Widget } from '~/composables/widgets/useDashboards'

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
  px: () => { x: number; y: number; w: number; h: number }
  onUpdate: (patch: Partial<Widget>) => void
  onResize: (size: { w: number; h: number }) => void
  onDragStart?: () => void
  onDragEnd?: () => void
  onResizeStart: () => void
  onResizeEnd: () => void
  onFocus: () => void
}): {
  interacting: Ref<boolean>
  start: (e: PointerEvent, mode: 'drag' | 'resize', edge?: WidgetResizeEdge) => void
} {
  // True only while the user is actively dragging/resizing, so we can animate the
  // maximize/minimize toggle without the geometry transition lagging live moves.
  const interacting = ref(false)

  let mode: 'drag' | 'resize' | null = null
  let startX = 0
  let startY = 0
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

  // Resize uses the same coalescing; each frame runs the O(n²) cascade once.
  let resizeRaf: number | null = null
  let pendingResize: { dx: number; dy: number; edge: WidgetResizeEdge } | null = null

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
    const rawX = Math.min(Math.max(0, pending.x), Math.max(0, cw - w))
    const rawY = Math.min(Math.max(0, pending.y), Math.max(0, ch - h))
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

    if (pending.edge === 'right') {
      opts.onResize({ w: origW + pending.dx, h: origH })
      return
    }
    if (pending.edge === 'bottom') {
      opts.onResize({ w: origW, h: origH + pending.dy })
      return
    }
    if (pending.edge === 'bottom-right') {
      opts.onResize({ w: origW + pending.dx, h: origH + pending.dy })
      return
    }
    if (pending.edge === 'top-right') {
      opts.onResize({ w: origW + pending.dx, h: origH })
      updateNearEdgeResize('top', pending.dx, pending.dy, otherRects(), cw, ch)
      return
    }
    if (pending.edge === 'bottom-left') {
      opts.onResize({ w: origW, h: origH + pending.dy })
      updateNearEdgeResize('left', pending.dx, pending.dy, otherRects(), cw, ch)
      return
    }

    updateNearEdgeResize(pending.edge, pending.dx, pending.dy, otherRects(), cw, ch)
  }

  function updateNearEdgeResize(
    edge: WidgetResizeEdge,
    dx: number,
    dy: number,
    others: PxRect[],
    cw: number,
    ch: number
  ) {
    const next = resolveEdgeResize(edge, dx, dy, others, cw, ch)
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
    mode = next
    resizeEdge = edge
    hasMoved = false
    interacting.value = true
    opts.onFocus()
    if (next === 'resize') opts.onResizeStart()
    startX = e.clientX
    startY = e.clientY
    const p = opts.px()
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

  function resolveEdgeResize(
    edge: WidgetResizeEdge,
    dx: number,
    dy: number,
    others: PxRect[],
    cw: number,
    ch: number
  ): PxRect {
    const right = origX + origW
    const bottom = origY + origH
    if (edge === 'left' || edge === 'top-left' || edge === 'bottom-left') {
      let x = Math.min(Math.max(0, origX + dx), right - MIN_PX.w)
      if (x < origX) {
        for (const o of others) {
          if (rangesOverlap(origY, bottom, o.y, o.y + o.h) && origX >= o.x + o.w && x < o.x + o.w) {
            x = Math.max(x, o.x + o.w - BORDER_MERGE_PX)
          }
        }
      }
      const next = { x, y: origY, w: right - x, h: origH }
      if (edge === 'bottom-left') return hits(next, others) ? { x: origX, y: origY, w: origW, h: origH } : next
      if (edge === 'top-left') {
        const topNext = resolveEdgeResize('top', dx, dy, others, cw, ch)
        const combined = { x, y: topNext.y, w: right - x, h: bottom - topNext.y }
        return hits(combined, others) ? { x: origX, y: origY, w: origW, h: origH } : combined
      }
      return hits(next, others) ? { x: origX, y: origY, w: origW, h: origH } : next
    }

    if (edge === 'top' || edge === 'top-right') {
      let y = Math.min(Math.max(0, origY + dy), bottom - MIN_PX.h)
      if (y < origY) {
        for (const o of others) {
          if (rangesOverlap(origX, right, o.x, o.x + o.w) && origY >= o.y + o.h && y < o.y + o.h) {
            y = Math.max(y, o.y + o.h - BORDER_MERGE_PX)
          }
        }
      }
      const next = { x: origX, y, w: origW, h: bottom - y }
      return hits(next, others) ? { x: origX, y: origY, w: origW, h: origH } : next
    }

    return {
      x: origX,
      y: origY,
      w: Math.min(Math.max(MIN_PX.w, origW + dx), cw - origX),
      h: Math.min(Math.max(MIN_PX.h, origH + dy), ch - origY)
    }
  }

  function onMove(e: PointerEvent) {
    if (!hasMoved) {
      hasMoved = true
      if (mode === 'drag') opts.onDragStart?.()
    }

    const dx = e.clientX - startX
    const dy = e.clientY - startY

    if (mode === 'drag') {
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
    if (mode === 'resize') opts.onResizeEnd()
    else if (mode === 'drag' && hasMoved) opts.onDragEnd?.()
    mode = null
    interacting.value = false
    pendingDrag = null
    pendingResize = null
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
  }

  onBeforeUnmount(onUp)

  return { interacting, start }
}
