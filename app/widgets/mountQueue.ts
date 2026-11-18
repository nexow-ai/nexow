// THE WIDGET RENDER QUEUE.
//
// Every widget on a screen is a sandboxed iframe: a ~50KB srcdoc the browser has to
// parse, a fresh JS realm to spin up, the widget's own module graph to import (often
// from a CDN), and then its first render. That is tens of milliseconds of main-thread
// work each, and until now a screen with twelve widgets started twelve of them in the
// same tick — so the browser spent the first seconds after boot in one unbroken block
// of script, the boot loader stuttered, and nothing on the page responded to a click.
// The total work is the same either way; doing it all at once is what makes it FEEL
// broken.
//
// So runtimes are admitted a few at a time. A widget asks for a slot, renders a
// placeholder until it gets one, and gives the slot back as soon as its sandbox reports
// that it has painted ('boot:done' → `settleWidgetMount`). The next widget starts then,
// not before — which spreads the same work across frames and leaves gaps for input,
// scrolling and the compositor.
//
// FAIRNESS. Slots are granted in priority order, so the widgets on the screen you are
// actually looking at go first; the mounted-but-off-screen screens of the same
// workspace (kept warm by useWidgetMountWarmup) queue behind them.
//
// LIVENESS is the thing to get right — a widget that never gets a slot is a permanently
// blank box, which is far worse than a slow one:
//   * a grant is STICKY. Once a widget is admitted it keeps its runtime for the life of
//     that host, so nothing is ever taken back mid-session.
//   * every held slot has a hard deadline. A sandbox that never reports (a boot hung on
//     a top-level await, a CDN that never answers, a frame swapped mid-handshake)
//     releases its slot on a timer instead of parking the queue forever.
//   * the queue always drains: releasing runs the next grant on an idle slice with its
//     own deadline, so a tab that never goes idle still makes progress.
import { whenIdle, deviceConcurrency } from '~/utils/idle'
import { bootGateState } from '~/widgets/bootGate'

/** How long a widget may hold a slot without reporting that it painted. */
const BOOT_HOLD_MS = 1_500
/** Ceiling on the gap between one widget settling and the next being admitted. */
const NEXT_SLICE_MS = 50

interface Waiter {
  /** Unique per REQUEST, not per widget — see `_holding`. */
  token: number
  widgetId: string
  priority: () => number
  grant: () => void
}

let _limit = 0
let _nextToken = 1
const _waiting: Waiter[] = []
/**
 * Slots currently held, keyed by request token.
 *
 * Deliberately not keyed by widget id: the same widget can be mounted twice at once —
 * the canvas box and the Stats tab's live preview are two runtimes for one id — and
 * keying by id let the second overwrite the first's deadline timer and then hand one
 * release back for two holders.
 */
const _holding = new Map<number, { widgetId: string, timer: ReturnType<typeof setTimeout> }>()
let _draining = false
let _cancelDrain: (() => void) | null = null

/**
 * BOOT BOOST. While the first screen's boot gate is open the page is a loading screen:
 * nobody is scrolling or typing, so the "leave gaps for input" reason for admitting one
 * widget at a time does not apply yet — but the cost of serialising does. A sandbox
 * spends most of its boot WAITING (CDN imports, first data), and holding a slot through
 * that wait made N widgets cost N x the wait. Admit up to twice the steady-state budget
 * (2..4) while the gate is open, and drain on the next macrotask instead of an idle
 * slice. The gate closes within CAP_MS whatever happens, so the boost is always bounded
 * and the steady-state (jank-free) budget is back for everything after the boot.
 */
function booting(): boolean {
  return bootGateState().phase === 'open'
}

function limit(): number {
  if (!_limit) _limit = deviceConcurrency()
  return booting() ? Math.min(4, Math.max(2, _limit * 2)) : _limit
}

/**
 * Grant ONE slot now, highest priority first — and the next free slot on the next idle
 * slice. Granting every free slot in the same call put four sandbox documents (each a
 * parse of the runtime and the widget's imports) into the task that mounted the
 * screen's boxes: measured, a cold screen switch was one ~1s task. One grant per task
 * keeps the first widget as immediate as it always was and lets the browser paint
 * between the others, within the same 50ms slices the queue already drains on.
 */
/**
 * HOLD during a screen slide. A sandbox booting is a parse of the runtime and the
 * widget's imports on the host's main thread (srcdoc frames share it), and a cold
 * screen's three or four boots used to land inside the 500ms slide to it — measured on
 * a production build, 44% of the slide's frames dropped. The slide is a compositor
 * transform and stays smooth if nothing boots under it; the widgets fill in behind
 * their posters the moment it lands. Bounded: the hold is a timestamp, never a flag
 * that could be forgotten.
 */
let _holdUntil = 0
let _holdTimer: ReturnType<typeof setTimeout> | null = null
export function holdWidgetMounts(ms: number): void {
  const until = Date.now() + ms
  if (until <= _holdUntil) return
  _holdUntil = until
  if (_holdTimer) clearTimeout(_holdTimer)
  _holdTimer = setTimeout(() => { _holdTimer = null; pump() }, ms + 1)
}

let _grantedThisTask = false
function pump(): void {
  if (_holding.size >= limit() || !_waiting.length) return
  if (Date.now() < _holdUntil) return // the hold's own timer pumps when it ends
  // Every request calls pump: a screen's boxes all ask inside one render flush. The
  // first ask of a task is granted on the spot; the rest wait for the drain's slice.
  if (_grantedThisTask) { scheduleDrain(); return }
  _grantedThisTask = true
  queueMicrotask(() => { _grantedThisTask = false })
  let bestAt = 0
  for (let i = 1; i < _waiting.length; i++) {
    if (_waiting[i]!.priority() < _waiting[bestAt]!.priority()) bestAt = i
  }
  const next = _waiting.splice(bestAt, 1)[0]!
  _holding.set(next.token, {
    widgetId: next.widgetId,
    timer: setTimeout(() => release(next.token), BOOT_HOLD_MS)
  })
  next.grant()
  scheduleDrain()
}

/** Schedule a pump on the next idle slice (capped), coalescing repeated calls. */
function scheduleDrain(): void {
  if (_draining || !_waiting.length) return
  _draining = true
  const run = () => {
    _draining = false
    _cancelDrain = null
    pump()
  }
  if (booting()) {
    const t = setTimeout(run, 0)
    _cancelDrain = () => clearTimeout(t)
    return
  }
  _cancelDrain = whenIdle(run, NEXT_SLICE_MS)
}

function release(token: number): void {
  const held = _holding.get(token)
  if (!held) return
  clearTimeout(held.timer)
  _holding.delete(token)
  scheduleDrain()
}

/**
 * Ask for a mount slot.
 *
 * `grant` is called (once) when this widget may mount its runtime — synchronously and
 * immediately when the queue is not saturated, so a screen with a couple of widgets
 * behaves exactly as it did before the queue existed. Returns a cancel fn for the
 * host's unmount: it withdraws an ungranted request and gives back a granted slot.
 */
export function requestWidgetMount(
  widgetId: string,
  grant: () => void,
  priority: () => number = () => 0
): () => void {
  if (typeof window === 'undefined') {
    // SSR / unit tests with no scheduler: never withhold a render.
    grant()
    return () => {}
  }
  const token = _nextToken++
  let granted = false
  const waiter: Waiter = {
    token,
    widgetId,
    priority,
    grant: () => {
      granted = true
      grant()
    }
  }
  _waiting.push(waiter)
  pump()
  return () => {
    if (granted) {
      release(token)
      return
    }
    const at = _waiting.indexOf(waiter)
    if (at >= 0) _waiting.splice(at, 1)
  }
}

/**
 * "This widget has painted." Called when its sandbox reports boot:done — the signal
 * that the expensive part is over and the next widget can start.
 *
 * Releases every slot held for that widget id: two runtimes of the same widget both
 * boot off the same document, so one report settles both.
 */
export function settleWidgetMount(widgetId: string): void {
  for (const [token, held] of [..._holding]) {
    if (held.widgetId === widgetId) release(token)
  }
}

/** How many widgets are waiting for a slot (diagnostics / tests). */
export function pendingWidgetMounts(): number {
  return _waiting.length
}

/** Test hook: empty the queue and forget the device budget between cases. */
export function __resetWidgetMountQueue(overrideLimit?: number): void {
  _holdUntil = 0
  if (_holdTimer) { clearTimeout(_holdTimer); _holdTimer = null }
  for (const held of _holding.values()) clearTimeout(held.timer)
  _holding.clear()
  _waiting.length = 0
  _cancelDrain?.()
  _cancelDrain = null
  _draining = false
  _limit = overrideLimit ?? 0
}
