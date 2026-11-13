// DashboardCanvas: measuring the canvas — its own viewport size (ResizeObserver,
// rotation, tab return, panel slides), publishing that size for placement, and the
// settled scroll position the box overlays fill.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { bootSplashUp } from '~/widgets/bootGate'
import { usePanelBehavior } from '~/composables/ui-chrome/usePanelBehavior'

export interface CanvasMeasureDeps {
  canvasEl: Ref<HTMLElement | null>
  /** The canvas's own live viewport size — written here. */
  size: Ref<{ w: number; h: number }>
  zoom: Ref<number>
  allowXScroll: Ref<boolean>
  allowYScroll: Ref<boolean>
  /** The canvas's `active` prop. */
  active: () => boolean
  workspaceActive: Ref<boolean>
  viewportRevision: Ref<number>
  setCanvasSize: (w: number, h: number) => void
}

export function useCanvasMeasure({
  canvasEl,
  size,
  zoom,
  allowXScroll,
  allowYScroll,
  active,
  workspaceActive,
  viewportRevision,
  setCanvasSize
}: CanvasMeasureDeps) {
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

  // Placement (useDashboards bounds) follows the screen the user is looking at.
  // Every mounted canvas used to write the same slot, so a background screen's
  // measurement replaced the one new widgets are laid out against.
  function publishSize(w: number, h: number) {
    if (!workspaceActive.value || !active()) return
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
    if (!active()) {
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
  watch([workspaceActive, active], ([ws, screen]) => {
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
  })

  return { view, onCanvasScroll }
}
