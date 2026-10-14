// One idle scheduler for the whole app.
//
// Three surfaces used to carry a private copy of this (the panel warm-up, the screen
// warm-up, the thumbnail backfill) and each one drifted: different deadlines, different
// fallbacks, and no way for one of them to know another was already spending the same
// idle slice. Sharing the primitive is also what makes staggering possible — a queue
// that releases ONE item per slice is only fair if everyone is queueing on the same
// clock.
//
// `requestIdleCallback` is not implemented everywhere (Safari shipped it only
// recently) and never fires at all in a hidden tab, so every wait carries a hard
// deadline: work that never runs is worse than work that runs in a busy frame.

type IdleWindow = Window & {
  requestIdleCallback?: (cb: (d?: { timeRemaining: () => number }) => void, opts?: { timeout: number }) => number
  cancelIdleCallback?: (handle: number) => void
}

/** Default deadline: long enough to catch a real idle slice, short enough that a
 *  busy boot still makes progress. */
export const IDLE_DEADLINE_MS = 500

/**
 * Run `cb` on the next idle slice, or at `deadlineMs` — whichever comes first, and
 * exactly once. Returns a cancel fn.
 */
export function whenIdle(cb: () => void, deadlineMs: number = IDLE_DEADLINE_MS): () => void {
  if (typeof window === 'undefined') {
    cb()
    return () => {}
  }
  let fired = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let handle: number | null = null
  const once = () => {
    if (fired) return
    fired = true
    if (timer) { clearTimeout(timer); timer = null }
    if (handle != null) { (window as IdleWindow).cancelIdleCallback?.(handle); handle = null }
    cb()
  }
  const w = window as IdleWindow
  if (typeof w.requestIdleCallback === 'function') {
    handle = w.requestIdleCallback(() => once(), { timeout: deadlineMs })
  }
  timer = setTimeout(once, deadlineMs)
  return () => {
    fired = true
    if (timer) { clearTimeout(timer); timer = null }
    if (handle != null) { w.cancelIdleCallback?.(handle); handle = null }
  }
}

/** Promise form, for `await whenIdleAsync()` inside an async pipeline. */
export function whenIdleAsync(deadlineMs: number = IDLE_DEADLINE_MS): Promise<void> {
  return new Promise((resolve) => whenIdle(resolve, deadlineMs))
}

/**
 * How many heavy things this device should do at once.
 *
 * A phone-class device is not a slower desktop — it has a fraction of the memory
 * budget and a single performance core doing the compositing as well, so "two at a
 * time" there is worse than "one at a time" is on a laptop. Reported cores are the
 * only signal available before anything has run.
 */
export function deviceConcurrency(): number {
  if (typeof navigator === 'undefined') return 1
  const cores = navigator.hardwareConcurrency || 4
  const coarse = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(pointer: coarse)').matches
  if (coarse || cores <= 4) return 1
  // A widget boot is mostly work in ITS OWN sandbox (and, with the CDN, network wait), not
  // main-thread script, so a wide machine can keep more of them in flight without the page
  // stuttering — the cascade fills in noticeably faster, and the idle-slice handoff in the
  // queue still leaves gaps for input.
  if (cores >= 12) return 4
  return cores >= 8 ? 3 : 2
}
