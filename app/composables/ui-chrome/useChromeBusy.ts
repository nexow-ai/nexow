// "Is the user in the middle of doing something?"
//
// The canvas aurora, the chrome accent's comet and the ambient chart scenes animate on
// infinite loops. Measured on an idle dashboard they cost about half the frame budget,
// and half the main-thread long-task time with it — SVG geometry animation and
// backdrop-filter invalidation are style/paint work, not free compositor work. That is
// a fair trade at rest and a bad one mid-gesture, when the user is watching the thing
// they are dragging and a dropped frame is felt.
//
// So this is the one place that answers "quiet the decorations". It publishes the answer
// twice, on purpose:
//   * `data-nexow-busy` on <html>, for the pure-CSS consumers (aurora, accent beam);
//   * a ref, for components that already own a pause path and should not grow a second
//     one (AmbientChartScene pauses via `useInViewport` — it ANDs this in).
//
// LIVENESS is the whole design. A stuck "busy" means decorations that never animate
// again, silently, for the rest of the session:
//   * pointers are tracked as a SET OF IDS, not a counter, so a lost pointerup can only
//     ever strand its own id — and re-pressing the same button clears it. A counter
//     cannot self-correct: it just drifts up. Losing a pointerup is routine here, not
//     hypothetical — a release over a widget's cross-origin iframe never reaches this
//     window, which is why the canvas mounts gesture shields at all (DashboardCanvas,
//     GroupBox, CameraBubble).
//   * `blur` and a hidden tab clear the set outright: both mean the gesture is over and
//     neither guarantees a pointerup.
//   * and a hard ceiling backstops all of it.
import { readonly, ref } from 'vue'

const BUSY_ATTR = 'data-nexow-busy'
/** How long the chrome stays quiet after the last input. Long enough to cover the
 *  layout settling and any transition the gesture started, short enough that it reads
 *  as "the glow came back" rather than "the glow is broken". */
const TAIL_MS = 400
/** No gesture lasts this long. Passing it means the bookkeeping was lost. */
const MAX_QUIET_MS = 10_000

const _busy = ref(false)
const _pointers = new Set<number>()
let _tail: ReturnType<typeof setTimeout> | null = null
let _ceiling: ReturnType<typeof setTimeout> | null = null

function apply(busy: boolean): void {
  if (_busy.value === busy) return
  _busy.value = busy
  if (typeof document === 'undefined') return
  // Guarded by the equality check above: re-setting the attribute per keystroke would
  // invalidate every selector that keys off it, on the very input we are trying to
  // keep smooth.
  if (busy) document.documentElement.setAttribute(BUSY_ATTR, '')
  else document.documentElement.removeAttribute(BUSY_ATTR)
}

function clearTimers(): void {
  if (_tail) { clearTimeout(_tail); _tail = null }
  if (_ceiling) { clearTimeout(_ceiling); _ceiling = null }
}

/** Everything is over — animate again. */
function wake(): void {
  _pointers.clear()
  clearTimers()
  apply(false)
}

/** Something is happening. `pointerId` holds the quiet open until its release. */
export function markChromeBusy(pointerId?: number): void {
  if (_tail) { clearTimeout(_tail); _tail = null }
  if (pointerId !== undefined) _pointers.add(pointerId)
  apply(true)
  if (!_ceiling) _ceiling = setTimeout(wake, MAX_QUIET_MS)
  if (pointerId === undefined) armTail()
}

/** A pointer went up, or a discrete input (wheel/key) has had its moment. */
export function releaseChromeBusy(pointerId?: number): void {
  if (pointerId !== undefined) _pointers.delete(pointerId)
  if (_pointers.size) return
  armTail()
}

function armTail(): void {
  if (_pointers.size) return
  if (_tail) clearTimeout(_tail)
  _tail = setTimeout(wake, TAIL_MS)
}

/** Read-only: true while the user is mid-gesture (or just was). */
export function useChromeBusy() {
  return readonly(_busy)
}

/** Test hook. */
export function __resetChromeBusy(): void {
  wake()
}

/** Wire the window listeners. Called once from plugins/quiet-chrome.client.ts. */
export function installChromeBusyListeners(): () => void {
  // Capture phase + passive: this must see every gesture in the app, including the ones
  // that stopPropagation() for their own reasons, and must never delay one.
  const opts = { capture: true, passive: true } as const
  const down = (e: PointerEvent) => markChromeBusy(e.pointerId)
  const up = (e: PointerEvent) => releaseChromeBusy(e.pointerId)
  // Discrete inputs have no down/up pair: mark, and let the tail expire.
  const discrete = () => markChromeBusy()
  const onHidden = () => { if (document.hidden) wake() }

  window.addEventListener('pointerdown', down, opts)
  window.addEventListener('pointerup', up, opts)
  window.addEventListener('pointercancel', up, opts)
  window.addEventListener('wheel', discrete, opts)
  window.addEventListener('keydown', discrete, opts)
  document.addEventListener('visibilitychange', onHidden)
  window.addEventListener('blur', wake)

  return () => {
    window.removeEventListener('pointerdown', down, opts)
    window.removeEventListener('pointerup', up, opts)
    window.removeEventListener('pointercancel', up, opts)
    window.removeEventListener('wheel', discrete, opts)
    window.removeEventListener('keydown', discrete, opts)
    document.removeEventListener('visibilitychange', onHidden)
    window.removeEventListener('blur', wake)
    wake()
  }
}
