// The canvas box's geometry glide, the parts that keep it cheap and honest. Moved out of
// components/dashboard/WidgetBox.vue unchanged; the box passes in its element, size and
// interaction state.

import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

type Size = () => readonly [number, number]

// ---- the body holds still while the box glides ---------------------------------
//
// A box that is not under the pointer reaches its new rect through a 300ms transition
// of left/top/width/height (the class on the root). Width and height are LAYOUT
// properties: every frame of that glide used to resize the body, and with it the
// widget's iframe — a document relayout and, for any chart with a ResizeObserver, a
// full re-render, per frame, per widget. A panel sliding open in push mode does this
// to every box on the screen at once, which is where its dropped frames came from.
//
// So for the length of the glide the body is pinned to ONE size — per axis, the larger
// of where it was and where it is going. A growing box reveals a body that already has
// its final size; a shrinking one crops the body it had and snaps it when the box
// settles. Either way the content is resized once, not once per frame. Position-only
// changes never pin: moving a box resizes nothing inside it. A live resize by the user
// (`interacting`) never pins either — that one tracks the pointer by design.
export function useBodyFreeze(opts: {
  boxEl: Ref<HTMLElement | null>
  tiled: Ref<boolean>
  size: Size
  interacting: Ref<boolean>
}) {
  const { boxEl, tiled, size, interacting } = opts
  const frozenBody = ref<{ w: number; h: number } | null>(null)
  const frozenBodyStyle = computed(() =>
    frozenBody.value ? { width: `${frozenBody.value.w}px`, height: `${frozenBody.value.h}px`, flex: 'none' } : undefined
  )
  /** Body + box size at the moment the glide began; later retargets are measured from it. */
  let frozenBase: { bodyW: number; bodyH: number; boxW: number; boxH: number } | null = null
  /** The body's laid-out size, kept current by a ResizeObserver so the freeze never has
   *  to read a rect: a synchronous read here ran once per box inside one Vue flush,
   *  interleaved with the other boxes' style writes — a forced layout per widget on
   *  every panel slide (measured: the single hottest frame of a panel open). */
  let lastBody: { w: number; h: number } | null = null
  let bodyObserver: ResizeObserver | null = null
  /** The view's root (`[data-widget-body]`); it remounts when the box is tiled/untiled. */
  const bodyEl = () => boxEl.value?.querySelector<HTMLElement>('[data-widget-body]') ?? null
  function observeBody() {
    bodyObserver?.disconnect()
    bodyObserver = null
    lastBody = null
    const el = bodyEl()
    if (!el || typeof ResizeObserver === 'undefined') return
    bodyObserver = new ResizeObserver((entries) => {
      const e = entries[entries.length - 1]
      if (!e) return
      const box = e.borderBoxSize?.[0]
      const w = box ? box.inlineSize : e.contentRect.width
      const h = box ? box.blockSize : e.contentRect.height
      // While pinned, the body's size is ours, not the layout's: keep the pre-glide reading.
      if (w && h && !frozenBody.value) lastBody = { w, h }
    })
    bodyObserver.observe(el)
  }
  onMounted(observeBody)
  watch(tiled, () => nextTick(observeBody))
  onBeforeUnmount(() => { bodyObserver?.disconnect(); bodyObserver = null })
  /** The body's size before this glide: the observer's reading, or — before it has
   *  delivered one (no observer in this environment) — a single rect read. */
  function bodySizeNow(): { w: number; h: number } | null {
    if (lastBody) return lastBody
    const el = bodyEl()
    if (!el) return null
    const r = el.getBoundingClientRect()
    return r.width && r.height ? { w: r.width, h: r.height } : null
  }
  /** The glide is 300ms; a settle that never fires (reduced motion, a box whose
   *  transition was cut short) must still release the body. */
  const BODY_FREEZE_MS = 380
  let unfreezeTimer: ReturnType<typeof setTimeout> | null = null
  function unfreezeBody() {
    if (unfreezeTimer) { clearTimeout(unfreezeTimer); unfreezeTimer = null }
    frozenBody.value = null
    frozenBase = null
  }
  /** A LIVE resize reflows the body on a clock, not on every frame. Tracking the pointer
   *  with the real body size made the widget's document re-lay-out and redraw sixty times
   *  a second (measured: half of all frames dropped while resizing a chart). The frame
   *  still follows the pointer every frame; the body inside catches up this often, and
   *  takes its exact size when the pointer lifts. */
  const RESIZE_STEP_MS = 150
  let resizeStep: ReturnType<typeof setTimeout> | null = null
  let resizeTarget: { w: number; h: number } | null = null
  function stepResizeBody() {
    resizeStep = null
    if (resizeTarget && interacting.value) frozenBody.value = resizeTarget
  }
  watch(
    () => size(),
    ([w, h], prev) => {
      if (!prev || (w === prev[0] && h === prev[1])) return
      if (interacting.value) {
        if (!frozenBase) {
          const body = bodySizeNow()
          if (!body) return
          frozenBase = { bodyW: body.w, bodyH: body.h, boxW: prev[0], boxH: prev[1] }
        }
        const b = frozenBase
        resizeTarget = { w: Math.max(1, b.bodyW + (w - b.boxW)), h: Math.max(1, b.bodyH + (h - b.boxH)) }
        if (!frozenBody.value) frozenBody.value = { w: b.bodyW, h: b.bodyH }
        if (!resizeStep) resizeStep = setTimeout(stepResizeBody, RESIZE_STEP_MS)
        return
      }
      if (!frozenBase) {
        // Observed, not derived: the body is the box minus the header and border, and
        // the reading is the one the layout last produced — before this glide.
        const body = bodySizeNow()
        if (!body) return
        frozenBase = { bodyW: body.w, bodyH: body.h, boxW: prev[0], boxH: prev[1] }
      }
      const b = frozenBase
      frozenBody.value = {
        w: Math.max(b.bodyW, b.bodyW + (w - b.boxW)),
        h: Math.max(b.bodyH, b.bodyH + (h - b.boxH))
      }
      if (unfreezeTimer) clearTimeout(unfreezeTimer)
      unfreezeTimer = setTimeout(unfreezeBody, BODY_FREEZE_MS)
    }
  )
  watch(interacting, (on) => {
    // A gesture starting drops any glide pin; one ending drops the resize clock and lets
    // the body take its exact final size in the same flush.
    if (resizeStep) { clearTimeout(resizeStep); resizeStep = null }
    resizeTarget = null
    unfreezeBody()
  })
  onBeforeUnmount(unfreezeBody)
  return { frozenBody, frozenBodyStyle, unfreezeBody }
}

// ---- the first rect is a placement, not a glide ------------------------------------
//
// A box's first render can land before its canvas has a size (every rect 0×0), and the
// measured rect that follows a frame later was then reached through the 300ms glide:
// every widget swelling from a speck at the origin to its place, which the browser
// counts as a layout shift of the whole viewport (measured CLS 0.58 on a cold boot).
// The glide only joins once the box has had a real rect for a frame. One
// requestAnimationFrame is not that frame: it runs before paint, and the reactive
// class update flushes as a microtask before the browser paints, so the transition
// and the first real rect land together and the box glides out of 0×0. The outer
// callback is the frame that paints the rect; the inner one then allows the glide.
export function useFirstPlacement(size: Size) {
  const placed = ref(false)
  let placeFrame = 0
  function cancelPlaceFrame() {
    if (!placeFrame) return
    cancelAnimationFrame(placeFrame)
    placeFrame = 0
  }
  watch(
    () => size()[0] > 0 && size()[1] > 0,
    (real) => {
      if (!real || placed.value || placeFrame) return
      placeFrame = requestAnimationFrame(() => {
        placeFrame = requestAnimationFrame(() => {
          placeFrame = 0
          if (size()[0] > 0 && size()[1] > 0) placed.value = true
        })
      })
    },
    { immediate: true }
  )
  onBeforeUnmount(cancelPlaceFrame)
  return placed
}
