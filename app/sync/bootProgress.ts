// The boot splash's progress bar, driven by the boot instead of by a timer.
//
// The bar used to be pure theatre: an eased crawl that raced to 88% in six seconds,
// then inched toward 98% at ~1%/s and sat there — for ten, twenty seconds on a big
// account — until the real boot happened to finish, whereupon it snapped to 100%.
// So the one number the loading screen shows was, precisely when it mattered most,
// telling the user nothing at all. Worse, the shape was backwards: it spent its
// motion on the part of the boot that is instant and parked on the part that isn't.
//
// This module is the other end of that: the boot chain reports where it actually is
// (`bootStage`), and the splash maps those checkpoints onto the bar. Between two
// checkpoints the bar still creeps — a bar that stops dead reads as a hang even when
// work is happening — but it creeps toward the NEXT checkpoint and can never overtake
// it. Progress is monotonic by construction: a later report can only ever raise it.
//
// A LEAF MODULE on purpose. It is imported by the replicator (Nitro typechecks that
// graph), the widget boot gate and the splash plugin, so it pulls in nothing: no Vue,
// no composables, no store. Everything it touches is `window` and `localStorage`,
// both guarded — see [deps-leaf-modules-not-import-edges].

/** The phases of a cold cloud boot, in the order they happen. */
export type BootStage = 'auth' | 'migrate' | 'hydrate' | 'layout' | 'widgets'

/**
 * Where each phase sits on the bar.
 *
 * The spans are rough *time* shares of a typical cold boot on a real account, not
 * equal slices: hydration (a chain of paged round trips carrying every widget's code)
 * and the widget mount (a sandboxed iframe each) are the two that take seconds and
 * scale with how much the account holds, so between them they own two thirds of the
 * bar. The bar stops at 98 — the last 2% belongs to the finish animation, which only
 * runs once the app underneath is genuinely up.
 */
const STAGES: Record<BootStage, { from: number, to: number }> = {
  auth: { from: 8, to: 20 },
  migrate: { from: 20, to: 26 },
  hydrate: { from: 26, to: 62 },
  layout: { from: 62, to: 72 },
  widgets: { from: 72, to: 98 }
}

/** What the splash may be told to print under the bar (localized there). */
export interface BootStatus {
  key: 'widgets'
  done: number
  total: number
}

interface SplashWindow extends Window {
  nexowSplashProgress?: (value: number, ceiling?: number, status?: BootStatus | null) => void
  nexowSplashQuiet?: () => void
}

/** Highest point reported so far — the bar never goes backwards. */
let _reported = 0
/** Last moment the boot showed it was alive (a phase, a page, a retry). */
let _activityAt = 0

/**
 * How long a boot may sit with no sign of life before the splash gives up.
 *
 * This is silence, not elapsed time. A slow mobile pull that is still receiving
 * pages, and a tab the OS froze while it was backgrounded, are not hangs — the
 * splash asks `hangDelayMs` and only surfaces the error once this much VISIBLE
 * time has passed with nothing to show for it.
 */
export const BOOT_HANG_MS = 30_000

/** The boot did something. The hang clock measures silence from here. */
export function touchBootActivity(now = Date.now()): void {
  if (now >= _activityAt) _activityAt = now
}

/** Unix ms of the last `touchBootActivity`, or 0 before the boot has reported in. */
export function bootActivityAt(): number {
  return _activityAt
}

/**
 * How long to wait before treating the boot as hung. 0 means give up now.
 *
 * A hidden tab and the PIN glass are never hangs — the clock restarts when the
 * user can actually see the splash again. Progress and the unlock each keep
 * their own full window: a boot that is still landing pages is not cut off
 * because the glass came down earlier, and a glass that just came down is not
 * cut off because the last page landed before the user typed the PIN.
 */
export function hangDelayMs(opts: {
  now: number
  since: number
  hidden: boolean
  appLockHolding: boolean
  lockResumedAt: number
}): number {
  if (opts.hidden || opts.appLockHolding) return BOOT_HANG_MS
  let wait = 0
  if (opts.lockResumedAt > 0) {
    const sinceLock = opts.now - opts.lockResumedAt
    if (sinceLock < BOOT_HANG_MS) wait = BOOT_HANG_MS - sinceLock
  }
  const idle = opts.now - opts.since
  if (idle < BOOT_HANG_MS) wait = Math.max(wait, BOOT_HANG_MS - idle)
  return wait
}

/** Reject if `p` has not settled in `ms`. A late resolution of `p` is ignored. */
export function withDeadline<T>(p: Promise<T>, ms: number, label = 'timed out'): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms)
  })
  return Promise.race([p, deadline]).finally(() => clearTimeout(timer))
}

function splash(): SplashWindow | null {
  return typeof window === 'undefined' ? null : (window as SplashWindow)
}

/**
 * "The boot is `fraction` of the way through `stage`."
 *
 * `fraction` is clamped to [0,1]; a stage reported without one is just starting. The
 * ceiling handed to the splash is the stage's own end, so the idle creep between two
 * reports can approach the next phase but never enter it.
 */
export function bootStage(stage: BootStage, fraction = 0, status?: BootStatus | null): void {
  // A phase report is proof the boot is alive, even when the bar itself cannot
  // move (a retry re-entering an earlier phase). The splash's hang clock reads it.
  touchBootActivity()
  const span = STAGES[stage]
  if (!span) return
  const f = fraction > 1 ? 1 : fraction < 0 ? 0 : fraction
  const value = span.from + (span.to - span.from) * f
  if (value > _reported) _reported = value
  splash()?.nexowSplashProgress?.(_reported, span.to, status ?? null)
}

/** Stop the splash's decorative canvas loop: everything left in the boot is
 *  main-thread work (widget sandboxes), and the dot field is competing for it. */
export function quietBootSplash(): void {
  splash()?.nexowSplashQuiet?.()
}

/** A fresh boot (post-wall sign-in, account switch) starts the bar over. */
export function resetBootProgress(): void {
  _reported = 0
}

// ---- how big is this account's hydration? -----------------------------------
//
// The paged pull can't know its own total: keyset pagination discovers the end by
// reaching it. But the same account downloads roughly the same number of docs every
// boot, so the LAST boot's count is a good estimate for this one — which turns the
// longest phase from a guess into a real fraction. A first boot (or one that grew a
// lot since) falls back to a saturating curve: always moving, never arriving.

const DOC_COUNT_KEY = 'nexow-boot-doc-count'
/** Scale of the fallback curve — rows at which it reaches half the stage. */
const FALLBACK_HALF = 1_200

function readExpected(): number {
  try {
    const raw = localStorage.getItem(DOC_COUNT_KEY)
    const n = raw ? Number.parseInt(raw, 10) : 0
    return Number.isFinite(n) && n > 0 ? n : 0
  } catch {
    return 0
  }
}

/** Report hydration progress from the running total of docs pulled. */
export function hydrateProgress(rows: number): void {
  const expected = readExpected()
  // Cap the estimate-driven fraction: an account that shrank would otherwise report
  // 100% of a stage that is still fetching.
  const fraction = expected
    ? Math.min(rows / expected, 0.97)
    : rows / (rows + FALLBACK_HALF)
  bootStage('hydrate', fraction)
}

/** Remember what this boot actually cost, so the next one can show a true fraction. */
export function rememberHydrationSize(rows: number): void {
  try {
    localStorage.setItem(DOC_COUNT_KEY, String(rows))
  } catch {
    // Private window / storage disabled — the fallback curve covers it.
  }
}

/** Test hook. */
export function __resetBootProgress(): void {
  _reported = 0
  _activityAt = 0
  try {
    localStorage.removeItem(DOC_COUNT_KEY)
  } catch {
    // ignored
  }
}
