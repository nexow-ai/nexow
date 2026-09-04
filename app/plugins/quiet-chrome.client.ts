// STOP DECORATING WHILE THE USER IS DOING SOMETHING.
//
// The canvas aurora, the chrome accent's comet and the ambient chart scenes all animate
// on infinite loops. Measured on an idle dashboard (8 widgets, nothing happening), they
// cost HALF the frame budget: 66.7ms per frame with them, 33.4ms without — and half the
// main-thread long-task time as well, because SVG geometry animation and backdrop-filter
// invalidation are style/paint work, not free compositor work.
//
// At rest that is a fair trade for how the app looks. During a gesture it is not: the
// user is watching the thing they are dragging, not the glow behind it, and those are
// exactly the frames where a stutter is felt. So the chrome goes quiet from the first
// pointerdown until shortly after the last pointerup, and animates again at rest.
//
// Attribute on <html> rather than a reactive store: the consumers are pure CSS, and a
// gesture must not push a reactive update through the component tree on every frame —
// that would spend the budget this exists to save.
const BUSY_ATTR = 'data-nexow-busy'
/** How long the chrome stays quiet after the gesture ends. Long enough to cover the
 *  layout settling and any transition the gesture kicked off, short enough that it
 *  reads as "the glow came back" rather than "the glow is broken". */
const TAIL_MS = 400
/**
 * Hard ceiling on one quiet period.
 *
 * The depth counter is paired on pointerdown/pointerup, and a pointerup that never
 * arrives — the pointer released outside the window, a drag ended by the OS, a
 * synthetic pointerdown from a test or an extension — would leave the count above zero
 * and the chrome frozen for the rest of the session, silently. No gesture lasts this
 * long, so passing it means the pairing was lost: reset and animate again.
 */
const MAX_QUIET_MS = 10_000

export default defineNuxtPlugin(() => {
  if (!import.meta.client) return
  const root = document.documentElement
  let tail: ReturnType<typeof setTimeout> | null = null
  let ceiling: ReturnType<typeof setTimeout> | null = null
  let depth = 0

  const wake = () => {
    depth = 0
    if (tail) { clearTimeout(tail); tail = null }
    if (ceiling) { clearTimeout(ceiling); ceiling = null }
    root.removeAttribute(BUSY_ATTR)
  }

  const quiet = () => {
    if (tail) { clearTimeout(tail); tail = null }
    if (depth++ === 0) {
      root.setAttribute(BUSY_ATTR, '')
      if (ceiling) clearTimeout(ceiling)
      ceiling = setTimeout(wake, MAX_QUIET_MS)
    }
  }
  const release = () => {
    depth = Math.max(0, depth - 1)
    if (depth > 0) return
    if (tail) clearTimeout(tail)
    tail = setTimeout(wake, TAIL_MS)
  }

  // Capture phase + passive: this must observe every gesture in the app, including the
  // ones that stopPropagation() for their own reasons, and must never delay one.
  const opts = { capture: true, passive: true } as const
  window.addEventListener('pointerdown', quiet, opts)
  window.addEventListener('pointerup', release, opts)
  window.addEventListener('pointercancel', release, opts)
  // A wheel gesture has no down/up pair — quiet on the first tick, let the tail expire.
  window.addEventListener('wheel', () => { quiet(); release() }, opts)
  // Keyboard-driven work (shortcuts that open panels, switch screens, add widgets) is
  // just as frame-hungry as a drag and just as invisible to the decoration.
  window.addEventListener('keydown', () => { quiet(); release() }, opts)
  // A tab that goes away mid-gesture never delivers the pointerup.
  document.addEventListener('visibilitychange', () => { if (document.hidden) wake() })
  window.addEventListener('blur', wake)
})
