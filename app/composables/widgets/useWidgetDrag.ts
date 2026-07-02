// useWidgetDrag — the pointer drag/resize interaction for a WidgetBox, extracted
// verbatim from WidgetBox.vue. Owns the `interacting` flag plus the window
// pointermove/pointerup wiring, and reports geometry changes back to the host via
// callbacks (so the store stays the single source of truth).
//
// Dragging clamps the widget inside the canvas and prevents overlap, allowing it
// to slide along a neighbour's edge by trying each axis independently. Resizing
// just hands the desired size to the cascade engine (which pushes neighbours).
import type { Ref } from 'vue'
import { rectsOverlap } from '~/utils/dashboard/layout'
import type { Widget } from '~/composables/widgets/useDashboards'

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
}): { interacting: Ref<boolean>; start: (e: PointerEvent, mode: 'drag' | 'resize') => void } {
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

  // Resize is rAF-throttled: a high-rate pointer fires several pointermoves per
  // frame and each resize runs the O(n²) cascade, so coalesce to one cascade per
  // frame on the latest desired size. (Drag is left synchronous — its per-move
  // work is only an O(n) collision check.)
  let resizeRaf: number | null = null
  let pendingResize: { w: number; h: number } | null = null
  function flushResize() {
    resizeRaf = null
    if (pendingResize) {
      opts.onResize(pendingResize)
      pendingResize = null
    }
  }

  function start(e: PointerEvent, next: 'drag' | 'resize') {
    if (e.button !== 0) return
    if (opts.blocked()) return
    mode = next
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
  function otherRects() {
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

  function onMove(e: PointerEvent) {
    const cw = opts.canvasW()
    const ch = opts.canvasH()
    if (!cw || !ch) return

    if (!hasMoved) {
      hasMoved = true
      if (mode === 'drag') opts.onDragStart?.()
    }

    const dx = e.clientX - startX
    const dy = e.clientY - startY

    if (mode === 'drag') {
      const others = otherRects()
      const hits = (r: { x: number; y: number; w: number; h: number }) =>
        others.some((o) => rectsOverlap(r, o))
      const cur = opts.px()
      const w = cur.w
      const h = cur.h
      // Lock inside the canvas.
      const x = Math.min(Math.max(0, origX + dx), Math.max(0, cw - w))
      const y = Math.min(Math.max(0, origY + dy), Math.max(0, ch - h))
      // Prevent overlap; allow sliding along a neighbour's edge by trying each axis.
      if (!hits({ x, y, w, h })) opts.onUpdate({ fx: x / cw, fy: y / ch })
      else if (!hits({ x, y: cur.y, w, h })) opts.onUpdate({ fx: x / cw })
      else if (!hits({ x: cur.x, y, w, h })) opts.onUpdate({ fy: y / ch })
      // else: fully blocked — keep the current position.
    } else if (mode === 'resize') {
      // Hand the desired size to the cascade engine (which pushes neighbours),
      // coalesced to one run per frame on the latest size.
      pendingResize = { w: origW + dx, h: origH + dy }
      if (resizeRaf == null) resizeRaf = requestAnimationFrame(flushResize)
    }
  }

  function onUp() {
    // Apply the final size synchronously so the gesture ends on the exact release
    // position, not the last frame's coalesced value.
    if (resizeRaf != null) {
      cancelAnimationFrame(resizeRaf)
      flushResize()
    }
    if (mode === 'resize') opts.onResizeEnd()
    else if (mode === 'drag' && hasMoved) opts.onDragEnd?.()
    mode = null
    interacting.value = false
    pendingResize = null
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
  }

  onBeforeUnmount(onUp)

  return { interacting, start }
}
