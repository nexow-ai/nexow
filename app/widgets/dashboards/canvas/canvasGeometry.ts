// DashboardCanvas: client pixels ↔ canvas content space, and edge auto-scroll.
// Every pointer the canvas handles goes through canvasPoint — see its comment.
import type { Ref } from 'vue'

// Pan the canvas while a drag rides its edge, so a box can travel to a part of
// the screen that isn't visible yet — a stack taller than the viewport while
// reflowing, and on the free canvas any screen with a scroll axis enabled. The
// pointer can only ever reach the edge of the window, so without this the
// reachable area IS the viewport and a scrollable canvas is only scrollable to
// look at, not to build on.
const EDGE_SCROLL_ZONE = 48
const EDGE_SCROLL_STEP = 14

export interface CanvasGeometryDeps {
  canvasEl: Ref<HTMLElement | null>
  size: Ref<{ w: number; h: number }>
  zoom: Ref<number>
}

export function createCanvasGeometry({ canvasEl, size, zoom }: CanvasGeometryDeps) {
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
    //
    // The app-wide UI zoom (CSS `zoom` on <html>, Settings → General) is one more
    // scale: clientX and the rect are in zoomed screen pixels, scroll offsets in the
    // element's own CSS pixels. The rect against the layout width gives that factor
    // without reaching for the setting, and it is exactly 1 when there's no UI zoom.
    const z = zoom.value
    const ui = el.offsetWidth ? rect.width / el.offsetWidth : 1
    return {
      x: ((clientX - rect.left) / ui + el.scrollLeft) / z,
      y: ((clientY - rect.top) / ui + el.scrollTop) / z
    }
  }

  function pointFrac(clientX: number, clientY: number): { fx: number; fy: number } | null {
    const pt = canvasPoint(clientX, clientY)
    if (!pt || !size.value.w || !size.value.h) return null
    return { fx: pt.x / size.value.w, fy: pt.y / size.value.h }
  }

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

  return { canvasPoint, pointFrac, edgeAutoScroll, visibleCanvasCenter }
}
