// Deployment / job health + retry policy — shared by client and server. The one
// place that decides WHEN a scheduled job runs next, WHEN it gives up, and WHAT
// the UI says about it. (Written for bots; the rules are the same for a widget
// backend's deployment rows, so the names keep their `bot` prefix unchanged.)
//
// Pure and shared on purpose. The executor (server/utils/botRunner.ts) applies
// these rules; the fleet cards and Mission Control render the same numbers from
// the row the executor wrote. When the two disagree — the panel promising "next
// try in 15m" while the scheduler is actually backing off for four hours — the
// user stops trusting the panel, so both sides read from here.
//
// No I/O, no Nuxt: unit-tested in test/widgets/apps/health.test.ts.

/** A bot's schedule interval is capped for backoff purposes at this. Even a
 *  bot that has failed twenty times in a row gets retried a few times a day —
 *  the upstream it depends on may simply have been down for the weekend. */
export const BACKOFF_CAP_MS = 6 * 60 * 60 * 1000

/** Consecutive failed runs before the executor pauses the bot and tells the user.
 *  Reached only after a long backed-off losing streak (roughly a day and a half
 *  for a 15m bot), so this really does mean "this is broken", not "the network
 *  hiccuped". */
export const MAX_CONSECUTIVE_FAILURES = 10

/** How long an enabled bot may sit past its due time before the UI stops saying
 *  "next run in …" and admits the scheduler hasn't come for it. Two cron periods
 *  plus slack: a sweep that defers a bot for one busy minute is normal. */
export const STALL_GRACE_MS = 5 * 60 * 1000

/**
 * How long to wait before the next run after a run that just FAILED.
 *
 * The first failure retries at the normal cadence — most failures are a venue
 * returning 502 for ten seconds — and each additional consecutive failure doubles
 * the wait, capped so a broken bot settles into a few polite retries a day
 * instead of hammering a dead endpoint every minute forever. Never shorter than
 * the bot's own interval: backoff may only slow a bot down.
 *
 * @param intervalMs the bot's configured cadence
 * @param failures   consecutive failures INCLUDING the run that just failed (>= 1)
 */
export function backoffMs(intervalMs: number, failures: number): number {
  const streak = Math.max(1, Math.floor(failures))
  // 2 ** 30 is already ~1e9; clamp the exponent so a pathological counter can't
  // overflow into Infinity before Math.min sees it.
  const grown = intervalMs * 2 ** Math.min(streak - 1, 30)
  return Math.max(intervalMs, Math.min(grown, BACKOFF_CAP_MS))
}

/**
 * Positive-only jitter added to a successful run's next slot, so a fleet that all
 * became due together (the app was down for an hour; the user enabled six bots in
 * one sitting) spreads out instead of stampeding the same sweep every cycle.
 *
 * Never negative: a bot must not creep EARLIER than its cadence, or a 5m bot
 * drifts into running 4m50s apart and the user's rate limit notices.
 */
export function scheduleJitterMs(intervalMs: number, rand: () => number = Math.random): number {
  const span = Math.min(intervalMs * 0.1, 20_000)
  return Math.floor(rand() * span)
}

/** Should the executor pause this bot rather than schedule another attempt? */
export function shouldAutoPause(consecutiveFailures: number): boolean {
  return consecutiveFailures >= MAX_CONSECUTIVE_FAILURES
}

/**
 * Milliseconds until a bot's next run, given the outcome of the run that just
 * finished. `null` interval means the schedule string didn't parse — back off an
 * hour rather than hot-looping the sweep on a bot nobody can schedule.
 */
export function nextRunDelayMs(
  input: { intervalMs: number | null; status: 'ok' | 'error' | 'skipped'; consecutiveFailures: number },
  rand: () => number = Math.random
): number {
  if (input.intervalMs === null) return 60 * 60 * 1000
  if (input.status === 'error') return backoffMs(input.intervalMs, input.consecutiveFailures)
  return input.intervalMs + scheduleJitterMs(input.intervalMs, rand)
}

/** The row fields health derivation needs. Deliberately a structural subset of
 *  the DB row so both the server row and a client projection satisfy it. */
export interface HealthInput {
  enabled: boolean
  last_status?: string | null
  last_error?: string | null
  last_run_at?: string | null
  next_run_at?: string | null
  lease_until?: string | null
  consecutive_failures?: number | null
  pause_reason?: string | null
}

export type BotHealthState =
  /** A run is in flight right now (the executor holds a live lease). */
  | 'running'
  /** Disabled by the executor after MAX_CONSECUTIVE_FAILURES — needs a Resume. */
  | 'autoPaused'
  /** Disabled by the owner. */
  | 'paused'
  /** Enabled, but overdue by more than the grace period — the scheduler hasn't
   *  picked it up. Nothing the user can fix; the UI says so honestly. */
  | 'stalled'
  /** Enabled, failing, still retrying (with backoff). */
  | 'retrying'
  /** Enabled and healthy. */
  | 'ok'
  /** Enabled but has never produced a run yet. */
  | 'pending'

export interface BotHealth {
  state: BotHealthState
  /** Consecutive failed runs (0 when healthy). */
  failures: number
  /** Failures remaining before the executor auto-pauses it, or null when the bot
   *  isn't on a losing streak. */
  failuresLeft: number | null
  /** Epoch ms of the next scheduled run, or null when it isn't scheduled. */
  nextRunAt: number | null
  /** Milliseconds until the next run (clamped at 0), or null. */
  nextRunMs: number | null
  /** Last error text, when the bot is in a failing state. */
  error: string | null
  /** True when the state is one the user should act on. */
  needsAttention: boolean
}

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null
  const t = Date.parse(value)
  return Number.isNaN(t) ? null : t
}

/**
 * Fold a bot row into what the UI should say about it.
 *
 * Precedence matters more than the individual cases: a bot that is mid-run is
 * "running" even if its last run failed, and a paused bot never shows a countdown
 * (its next_run_at is a leftover pointer, not a promise).
 */
export function botHealth(row: HealthInput, now: number = Date.now()): BotHealth {
  const failures = Math.max(0, row.consecutive_failures ?? 0)
  const nextRunAt = parseTime(row.next_run_at)
  const leaseUntil = parseTime(row.lease_until)
  const error = row.last_error ?? null
  const failuresLeft = failures > 0 ? Math.max(0, MAX_CONSECUTIVE_FAILURES - failures) : null

  const base = { failures, failuresLeft, error }

  if (leaseUntil !== null && leaseUntil > now) {
    return { ...base, state: 'running', nextRunAt, nextRunMs: null, needsAttention: false }
  }
  if (!row.enabled) {
    const auto = row.pause_reason === 'failing'
    return {
      ...base,
      state: auto ? 'autoPaused' : 'paused',
      nextRunAt: null,
      nextRunMs: null,
      needsAttention: auto
    }
  }

  const nextRunMs = nextRunAt === null ? null : Math.max(0, nextRunAt - now)
  const overdue = nextRunAt !== null && now - nextRunAt > STALL_GRACE_MS
  if (overdue) return { ...base, state: 'stalled', nextRunAt, nextRunMs, needsAttention: true }
  if (failures > 0) return { ...base, state: 'retrying', nextRunAt, nextRunMs, needsAttention: true }
  if (!row.last_run_at) return { ...base, state: 'pending', nextRunAt, nextRunMs, needsAttention: false }
  return { ...base, state: 'ok', nextRunAt, nextRunMs, needsAttention: false }
}

/** Count the bots a user should look at — the number Mission Control badges. */
export function countNeedsAttention(rows: HealthInput[], now: number = Date.now()): number {
  return rows.reduce((n, row) => n + (botHealth(row, now).needsAttention ? 1 : 0), 0)
}
