// DashboardCanvas: moving the VIEW — Ctrl/⌘+wheel and trackpad pinch zoom toward the
// pointer, and "zoom to fit" (all boxes, or the ones named). The fit is also reachable
// from outside the canvas through focusCanvas(), which is how the copilot's `focus`
// op and Kwami's "zoom to fit" show the user what was just drawn.
import { nextTick, onBeforeUnmount, onMounted, type Ref } from 'vue'
import { CANVAS_ZOOM_MAX, CANVAS_ZOOM_MIN, clampCanvasZoom, fitView } from '~/utils/dashboard/zoom'

interface Box { id: string; fx: number; fy: number; fw: number; fh: number }

// One fitter per mounted canvas, by dashboard id.
const fitters = new Map<string, (ids?: string[]) => boolean>()

/** Frame `ids` (or everything) on the mounted canvas of `dashboardId`. False when that
 *  screen isn't mounted, is reflowing, or has nothing to frame. */
export function focusCanvas(dashboardId: string, ids?: string[]): boolean {
  return fitters.get(dashboardId)?.(ids) ?? false
}

export interface CanvasViewportDeps {
  dashboardId: () => string
  canvasEl: Ref<HTMLElement | null>
  size: Ref<{ w: number; h: number }>
  zoom: Ref<number>
  reflow: Ref<boolean>
  boxes: () => Box[]
  setZoom: (zoom: number) => void
}

export function useCanvasViewport({ dashboardId, canvasEl, size, zoom, reflow, boxes, setZoom }: CanvasViewportDeps) {
  // Set z, then scroll so the content point that sat under (ax, ay) — px from the
  // canvas's top-left — is still there. The scroll waits for the rescaled layer, or
  // the browser clamps it against the old extent.
  function zoomAt(next: number, ax: number, ay: number) {
    const el = canvasEl.value
    if (!el) return
    const z = zoom.value
    const snapped = clampCanvasZoom(next)
    if (snapped === z) return
    const cx = (el.scrollLeft + ax) / z
    const cy = (el.scrollTop + ay) / z
    setZoom(snapped)
    void nextTick(() => {
      el.scrollLeft = cx * snapped - ax
      el.scrollTop = cy * snapped - ay
    })
  }

  // A pinch or a smooth wheel arrives as many tiny deltas, each far below the 5% grid,
  // so the burst accumulates an UNSNAPPED target and stores its snap. Idle 250ms and
  // the next burst starts again from the stored zoom.
  let target: number | null = null
  let idle: ReturnType<typeof setTimeout> | undefined
  function onWheel(e: WheelEvent) {
    if (!(e.ctrlKey || e.metaKey) || reflow.value) return
    const el = canvasEl.value
    if (!el) return
    e.preventDefault()
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
    if (!dy) return
    target = Math.min(CANVAS_ZOOM_MAX, Math.max(CANVAS_ZOOM_MIN, (target ?? zoom.value) * Math.exp(-dy * 0.002)))
    clearTimeout(idle)
    idle = setTimeout(() => { target = null }, 250)
    const rect = el.getBoundingClientRect()
    zoomAt(target, e.clientX - rect.left, e.clientY - rect.top)
  }

  function fit(ids?: string[]): boolean {
    const el = canvasEl.value
    if (!el || reflow.value) return false
    const all = boxes()
    const want = ids?.length ? new Set(ids) : null
    const v = fitView(want ? all.filter((b) => want.has(b.id)) : all, size.value)
    if (!v) return false
    setZoom(v.zoom)
    void nextTick(() => el.scrollTo({ left: v.left, top: v.top, behavior: 'smooth' }))
    return true
  }

  onMounted(() => {
    canvasEl.value?.addEventListener('wheel', onWheel, { passive: false })
    fitters.set(dashboardId(), fit)
  })
  onBeforeUnmount(() => {
    canvasEl.value?.removeEventListener('wheel', onWheel)
    clearTimeout(idle)
    if (fitters.get(dashboardId()) === fit) fitters.delete(dashboardId())
  })

  return { fit }
}
