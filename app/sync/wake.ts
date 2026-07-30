// Wake recovery: the missing "we're back" half of the tab lifecycle.
//
// Every sync surface in the app flushes when the tab HIDES (visibilitychange→hidden,
// pagehide), but nothing ever ran when it came BACK. On desktop that mostly works out
// — timers keep firing and the realtime socket usually survives — but a backgrounded
// mobile/PWA tab is a different machine: the OS freezes timers, kills the WebSocket
// without a clean close, and thaws the page hours later. supabase-js recovers the AUTH
// side on its own (GoTrueClient refreshes on visibilitychange and the fresh token
// propagates to realtime), but nobody rejoins dead channels promptly, nobody re-reads
// what changed while the socket was down, and the outbox/layout retry timers the OS
// froze can sit tens of seconds away from their next attempt.
//
// This module is a tiny hook registry + one set of event bindings. Sync modules
// register a hook when they start (replicator, layoutSync) and unregister when they
// stop; the bindings fire on every "we were actually away" signal:
//
//   visibilitychange → visible   after being hidden LONGER than the away threshold
//                                (backgrounded tab thawed — THE mobile path)
//   pageshow (persisted)         bfcache restore: the page was frozen whole
//   online                       network came back
//
// A quick tab-flick (hidden for a couple of seconds) deliberately does NOT wake:
// the socket survives that, and waking would turn every alt-tab into a round of
// network calls. Anything the short gap did drop is covered by the channels' own
// heartbeat recovery and each module's retry backoff.
//
// Wakes are also coalesced behind a short cooldown — the events arrive in clusters —
// and every hook must tolerate running while everything is healthy: a no-op wake is
// the common case.

type WakeHook = () => void | Promise<void>

const WAKE_COOLDOWN_MS = 1_000
/** Hidden for longer than this counts as "away" (long enough for a mobile OS to have
 *  frozen timers / killed the socket; short flicks stay free). */
const AWAY_THRESHOLD_MS = 15_000

const _hooks = new Set<WakeHook>()
let _bound = false
let _lastWake = 0
let _hiddenAt = 0

/** Register a recovery hook. Returns the unregister function. */
export function onWake(fn: WakeHook): () => void {
  _hooks.add(fn)
  bindWakeEvents()
  return () => _hooks.delete(fn)
}

/** Run every registered hook now (cooldown-guarded). Exposed so a manual "sync now"
 *  affordance can share the exact recovery path the lifecycle events use. */
export function triggerWake(): void {
  const now = Date.now()
  if (now - _lastWake < WAKE_COOLDOWN_MS) return
  _lastWake = now
  for (const fn of _hooks) {
    try {
      const r = fn()
      // A rejected recovery must never surface as an unhandled rejection — the next
      // wake (or the module's own retry backoff) is the retry path.
      if (r && typeof (r as Promise<void>).catch === 'function') {
        void (r as Promise<void>).catch(() => {})
      }
    } catch {
      /* same rule for synchronous throws */
    }
  }
}

function bindWakeEvents(): void {
  if (_bound || typeof window === 'undefined' || typeof document === 'undefined') return
  _bound = true
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      _hiddenAt = Date.now()
      return
    }
    // Thawed after a real absence. (A freeze can also stall the clock itself; if the
    // OS suspended the whole process, Date.now() jumps forward on thaw and the
    // comparison still reads as a long absence — the direction we want.)
    if (_hiddenAt && Date.now() - _hiddenAt >= AWAY_THRESHOLD_MS) triggerWake()
    _hiddenAt = 0
  })
  window.addEventListener('pageshow', (e) => {
    if ((e as PageTransitionEvent).persisted) triggerWake()
  })
  window.addEventListener('online', () => triggerWake())
}

/** Test hook: forget hooks/bindings state (listeners themselves are per-environment). */
export function __resetWake(): void {
  _hooks.clear()
  _lastWake = 0
  _hiddenAt = 0
}
