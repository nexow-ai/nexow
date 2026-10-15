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
/**
 * No gesture goes this long WITHOUT AN EVENT. Passing it means the bookkeeping was lost.
 *
 * Measured from the last event, not the first — a ceiling anchored to the start of the
 * gesture expires DURING long ones, which is precisely when this feature is meant to be
 * working: a careful widget arrange that takes fifteen seconds would have un-quieted at
 * ten and animated through the rest of the drag, and a long typing burst would blink the
 * glow back every ten seconds.
 */
const MAX_QUIET_MS = 10_000
/** A held pointer refreshes the deadline as it moves — but at most this often. The
 *  whole point of this module is not to do per-frame work on the gesture path. */
const REFRESH_THROTTLE_MS = 1_000

const _busy = ref(false)
const _pointers = new Set<number>()
let _tail: ReturnType<typeof setTimeout> | null = null
let _ceiling: ReturnType<typeof setTimeout> | null = null
let _lastRefresh = 0

// AT REST, THE DECORATIONS REST TOO. The comet, the aurora, the release banner's orbit
// and the empty-canvas glow loop forever; each is cheap, but together they kept the
// renderer committing a frame sixty times a second with nobody at the keyboard —
// measured on a production build, 15-20% of the main thread at idle, every minute the
// tab was open. So after a few seconds without any input the chrome marks itself idle
// (`data-nexow-idle` on <html>) and the pure-CSS consumers pause; the first pointer,
// wheel or key wakes them, in the same frame. Longer than the busy tail so a pause in
// typing never reads as the glow switching off.
const IDLE_ATTR = 'data-nexow-idle'
/** Exported so deferred work can share the one definition of "the person has paused". */
export const IDLE_AFTER_MS = 8_000
const _idle = ref(false)
let _idleTimer: ReturnType<typeof setTimeout> | null = null
/** Last time the idle clock was restarted. Pointermoves are far more frequent than
 *  the clock needs; the restart is throttled to the same cadence as the busy deadline. */
let _lastIdleTouch = 0

function applyIdle(idle: boolean): void {
  if (_idle.value === idle) return
  _idle.value = idle
  if (typeof document === 'undefined') return
  if (idle) document.documentElement.setAttribute(IDLE_ATTR, '')
  else document.documentElement.removeAttribute(IDLE_ATTR)
}

/** Any input: wake the decorations and restart the idle clock. */
function touchIdle(): void {
  applyIdle(false)
  if (_idleTimer) clearTimeout(_idleTimer)
  _idleTimer = setTimeout(() => { _idleTimer = null; applyIdle(true) }, IDLE_AFTER_MS)
  _lastIdleTouch = Date.now()
  for (const w of _quietWaiters) w.restart()
}

/**
 * Resolves once no input has arrived for `ms`. Every input restarts the wait, so a
 * burst of clicks or keys holds it open. Deferred work that is NOT for the user's next
 * action — warming up closed panels, say — waits on this rather than racing the first
 * seconds of a session: a 100-400ms mount landing on the first click is the freeze
 * that "the app feels laggy" names, and the same mount a few quiet seconds later is
 * free. A hard deadline keeps the work from starving under constant input.
 */
const _quietWaiters = new Set<{ restart: () => void }>()
export function whenChromeQuiet(ms: number, deadlineMs = ms * 10, opts: { sinceLastInput?: boolean } = {}): Promise<void> {
  if (!import.meta.client) return Promise.resolve()
  // `sinceLastInput`: credit the silence already elapsed — a follow-up wait in a run of
  // deferred steps should not add a full period each; it only has to confirm that the
  // last input is old enough. The default counts a full period from now.
  const elapsed = opts.sinceLastInput ? (_lastIdleTouch ? Date.now() - _lastIdleTouch : ms) : 0
  if (opts.sinceLastInput && elapsed >= ms) return Promise.resolve()
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const done = () => {
      if (timer) clearTimeout(timer)
      clearTimeout(ceiling)
      _quietWaiters.delete(waiter)
      resolve()
    }
    const ceiling = setTimeout(done, deadlineMs)
    const waiter = {
      restart: () => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(done, ms)
      }
    }
    _quietWaiters.add(waiter)
    timer = setTimeout(done, ms - elapsed)
  })
}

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

/** Push the "we have lost track" deadline out. Every event does this. */
function refreshDeadline(): void {
  if (_ceiling) clearTimeout(_ceiling)
  _ceiling = setTimeout(wake, MAX_QUIET_MS)
  _lastRefresh = Date.now()
}

/** Something is happening. `pointerId` holds the quiet open until its release. */
export function markChromeBusy(pointerId?: number): void {
  touchIdle()
  if (_tail) { clearTimeout(_tail); _tail = null }
  if (pointerId !== undefined) _pointers.add(pointerId)
  apply(true)
  refreshDeadline()
  if (pointerId === undefined) armTail()
}

/**
 * A held pointer moved. Only refreshes the deadline — never ADDS an id, or a bare hover
 * (a pointermove with nothing pressed) would quiet the chrome and then wait forever for
 * a pointerup that is never coming.
 */
export function refreshChromeBusy(pointerId: number): void {
  // A bare hover is still a person at the screen: it keeps the decorations awake.
  // Parked decorations wake on the move itself. Already-running ones still need the
  // clock restarted — a pointermove that only wakes once the timer has fired lets the
  // decorations park in the middle of the gesture and blink back on the next move.
  // The restart is throttled: a move can arrive every frame, and re-arming an 8s
  // timer that often does nothing the user can see.
  if (_idle.value || Date.now() - _lastIdleTouch >= REFRESH_THROTTLE_MS) touchIdle()
  if (!_pointers.has(pointerId)) return
  if (Date.now() - _lastRefresh < REFRESH_THROTTLE_MS) return
  refreshDeadline()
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

/** Read-only: true once nothing has happened for a while (decorations parked). */
export function useChromeIdle() {
  return readonly(_idle)
}

/** Test hook. */
export function __resetChromeBusy(): void {
  wake()
  if (_idleTimer) { clearTimeout(_idleTimer); _idleTimer = null }
  _lastIdleTouch = 0
  _quietWaiters.clear()
  applyIdle(false)
}

/** Wire the window listeners. Called once from plugins/quiet-chrome.client.ts. */
export function installChromeBusyListeners(): () => void {
  // Capture phase + passive: this must see every gesture in the app, including the ones
  // that stopPropagation() for their own reasons, and must never delay one.
  const opts = { capture: true, passive: true } as const
  const down = (e: PointerEvent) => markChromeBusy(e.pointerId)
  const up = (e: PointerEvent) => releaseChromeBusy(e.pointerId)
  const move = (e: PointerEvent) => refreshChromeBusy(e.pointerId)
  // Discrete inputs have no down/up pair: mark, and let the tail expire.
  const discrete = () => markChromeBusy()
  const onHidden = () => { if (document.hidden) wake() }

  // The idle clock starts with the listeners: a tab nobody touches parks its decorations.
  touchIdle()
  window.addEventListener('pointerdown', down, opts)
  window.addEventListener('pointermove', move, opts)
  window.addEventListener('pointerup', up, opts)
  window.addEventListener('pointercancel', up, opts)
  window.addEventListener('wheel', discrete, opts)
  window.addEventListener('keydown', discrete, opts)
  document.addEventListener('visibilitychange', onHidden)
  window.addEventListener('blur', wake)

  return () => {
    window.removeEventListener('pointerdown', down, opts)
    window.removeEventListener('pointermove', move, opts)
    window.removeEventListener('pointerup', up, opts)
    window.removeEventListener('pointercancel', up, opts)
    window.removeEventListener('wheel', discrete, opts)
    window.removeEventListener('keydown', discrete, opts)
    document.removeEventListener('visibilitychange', onHidden)
    window.removeEventListener('blur', wake)
    wake()
    if (_idleTimer) { clearTimeout(_idleTimer); _idleTimer = null }
    applyIdle(false)
  }
}
