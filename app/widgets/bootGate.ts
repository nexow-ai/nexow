// "IS THE FIRST SCREEN ACTUALLY UP?" — the gate that keeps the boot splash on screen
// until the widgets the user booted onto have painted.
//
// The boot used to hand over the moment the cloud data was in memory: the splash ran
// to 100%, faded, and revealed a stage of empty boxes that then spent several more
// seconds building their sandboxes one at a time. Two loading experiences back to
// back, the second one uncovered — which is the one people describe as "and THEN it
// loads the widgets". The data being ready is not the app being ready.
//
// So the workspace now mounts UNDER the splash (it always did — `setBootState('ready')`
// renders it while the overlay is still up) and the overlay simply stays until the
// widgets on the visible screen report that they have painted. Nothing is mounted
// earlier or later than before; the only change is where the curtain falls.
//
// EVERY EXIT IS BOUNDED, because a splash that never leaves is far worse than one
// that leaves early:
//   * settled — every tracked widget painted. The normal path.
//   * stalled — nothing has settled for STALL_MS. One widget waiting on a dead feed
//     must not hold the whole app hostage.
//   * timeout — CAP_MS since the first widget registered, whatever is still pending.
//
// A LEAF MODULE: imported by Runtime.vue, the splash plugin and the boot trace, and
// it imports only ~/sync/bootProgress (itself a leaf). No Vue, no store.

/** Hard ceiling on the extra time the splash may spend waiting for widgets. */
const CAP_MS = 5_000
/** No widget has settled for this long — stop waiting for the stragglers. */
const STALL_MS = 2_000
/** Nothing pending: a beat for late registrations before calling it done. */
const QUIET_MS = 300
/** ...and longer when NOTHING has ever registered. The gate can be waited on the
 *  moment the boot reports 'ready', which is a tick or two before the workspace
 *  renders its first runtime — closing on the short beat there would hand back a
 *  "no widgets" answer for a screen full of them. An account whose screen really is
 *  empty pays this once. */
const EMPTY_MS = 900

export type BootGateReason = 'settled' | 'stalled' | 'timeout' | 'skipped'

export interface BootGateResult {
  /** Widgets that registered while the gate was open. */
  total: number
  /** ...and how many of them painted before it closed. */
  done: number
  reason: BootGateReason
}

type Phase = 'idle' | 'open' | 'closed'

let _phase: Phase = 'idle'
let _nextToken = 1
const _pending = new Set<number>()
let _total = 0
let _done = 0
let _result: BootGateResult | null = null
let _waiters: ((r: BootGateResult) => void)[] = []
const _listeners = new Set<(done: number, total: number) => void>()
let _capTimer: ReturnType<typeof setTimeout> | null = null
let _quietTimer: ReturnType<typeof setTimeout> | null = null

function emit(): void {
  for (const cb of [..._listeners]) cb(_done, _total)
}

function close(reason: BootGateReason): void {
  if (_phase === 'closed') return
  _phase = 'closed'
  if (_capTimer) { clearTimeout(_capTimer); _capTimer = null }
  if (_quietTimer) { clearTimeout(_quietTimer); _quietTimer = null }
  _result = { total: _total, done: _done, reason }
  _pending.clear()
  const waiters = _waiters
  _waiters = []
  for (const w of waiters) w(_result)
  _listeners.clear()
}

function open(): void {
  if (_phase !== 'idle') return
  _phase = 'open'
  // The cap runs from the first sign of life, not from the first `whenBootWidgetsSettled`
  // call: on a boot where nobody ever waits (an account switch skips the splash) this
  // is what stops the gate tracking registrations for the rest of the session.
  _capTimer = setTimeout(() => close('timeout'), CAP_MS)
}

/** Re-arm the "are we there yet" clock. Empty → the short quiet beat; still pending →
 *  the stall deadline, pushed forward by every bit of progress. */
function rearm(): void {
  if (_phase !== 'open') return
  if (_quietTimer) clearTimeout(_quietTimer)
  _quietTimer = _pending.size
    ? setTimeout(() => close('stalled'), STALL_MS)
    : setTimeout(() => close('settled'), _total ? QUIET_MS : EMPTY_MS)
}

/**
 * "This widget box is part of the first screen." Called by a widget runtime as it
 * mounts, and the returned callback once it has handed over to the live widget (or
 * unmounted — a box that goes away is no longer something to wait for).
 *
 * A no-op once the gate is closed, which is every mount after the boot: the
 * marketplace mosaic, the Stats tab preview and a screen the user opens later all
 * call this and all get an inert callback back.
 */
export function trackBootWidget(): () => void {
  open()
  if (_phase !== 'open') return () => {}
  const token = _nextToken++
  _pending.add(token)
  _total++
  emit()
  rearm()
  return () => {
    if (!_pending.delete(token)) return
    _done++
    emit()
    rearm()
  }
}

/**
 * Resolves when the first screen is up (or the gate gave up on it).
 *
 * Singleton: the splash plugin and the boot trace both wait on the same gate, and the
 * deadlines belong to the gate rather than to either caller. Safe to call at any time
 * — before the boot (it arms the gate) and after it (it resolves immediately).
 */
export function whenBootWidgetsSettled(): Promise<BootGateResult> {
  if (_result) return Promise.resolve(_result)
  open()
  // A wait that starts with nothing pending still gets the quiet beat: the runtimes
  // register during the workspace's first render, and the caller may be a tick early.
  rearm()
  return new Promise<BootGateResult>((resolve) => {
    if (_result) return resolve(_result)
    _waiters.push(resolve)
  })
}

/**
 * Subscribe to "n of m widgets are up" while the gate is open.
 *
 * Fires once immediately with the current count: the splash subscribes when the
 * workspace has already painted, so the registrations (and often some of the
 * settles) happened before it asked, and a subscriber that only heard about
 * CHANGES would leave the bar showing nothing for a screen that is nearly up.
 */
export function onBootWidgetProgress(cb: (done: number, total: number) => void): () => void {
  if (_phase === 'closed') return () => {}
  _listeners.add(cb)
  cb(_done, _total)
  return () => _listeners.delete(cb)
}

/** Close the gate now — the boot ended somewhere that has no widgets (the auth wall,
 *  the error surface), so nothing is going to settle. */
export function releaseBootGate(): void {
  if (_phase === 'closed') return
  open()
  close('skipped')
}

/**
 * Put the gate back to 'idle' for a NEW boot.
 *
 * The wall is the case that needs this: a signed-out visitor's splash releases the
 * gate to dismiss itself, and the sign-in that follows is a full boot — with a
 * workspace and widgets — that must be able to hold the restored splash again. A
 * closed gate would resolve its wait instantly and hand that user the empty-boxes
 * reveal this whole module exists to prevent. Stale settle callbacks from the
 * previous boot are inert: their tokens are no longer pending.
 */
export function rearmBootGate(): void {
  // Resolve anyone already waiting before wiping the state: a dropped promise is a
  // splash that never hears back. They are told 'skipped'; the caller re-waits on the
  // fresh gate (the splash tokens its wait, exactly as it tokens its paint).
  if (_phase === 'open') close('skipped')
  __resetBootGate()
}

/** Test hook. */
export function __resetBootGate(): void {
  if (_capTimer) clearTimeout(_capTimer)
  if (_quietTimer) clearTimeout(_quietTimer)
  _capTimer = null
  _quietTimer = null
  _phase = 'idle'
  _pending.clear()
  _total = 0
  _done = 0
  _result = null
  _waiters = []
  _listeners.clear()
}

/** Diagnostics / tests. */
export function bootGateState(): { phase: Phase, total: number, done: number } {
  return { phase: _phase, total: _total, done: _done }
}

/**
 * Is the boot splash still covering the app? Cheap (one id lookup, no layout) — for
 * the chrome's measuring code to skip its reads while nothing it measures can be
 * seen, and to measure at once in a boot that never had a splash (tests, NUXT_NO_SPLASH).
 * The splash plugin removes the element when the gate settles.
 */
export function bootSplashUp(): boolean {
  return typeof document !== 'undefined' && !!document.getElementById('nexow-splash')
}

