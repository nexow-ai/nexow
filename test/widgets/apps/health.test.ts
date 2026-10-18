// @vitest-environment node
//
// The bot retry policy and the health view-model behind it. These are the rules
// that decide when a failing bot gets tried again, when the executor gives up, and
// what the panel is allowed to tell the user — so the invariants worth pinning are
// the ones a careless edit would silently break: backoff may only ever SLOW a bot
// down, jitter may only ever push it LATER, and a paused bot never advertises a
// countdown it isn't going to honour.

import { describe, it, expect } from 'vitest'
import {
  backoffMs,
  botHealth,
  countNeedsAttention,
  nextRunDelayMs,
  scheduleJitterMs,
  shouldAutoPause,
  BACKOFF_CAP_MS,
  MAX_CONSECUTIVE_FAILURES,
  STALL_GRACE_MS,
  type HealthInput
} from '~/widgets/apps/health'

const MINUTE = 60_000
const NOW = Date.parse('2026-08-02T12:00:00.000Z')
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString()

function bot(partial: Partial<HealthInput> = {}): HealthInput {
  return { enabled: true, last_run_at: iso(-MINUTE), next_run_at: iso(MINUTE), ...partial }
}

describe('backoffMs', () => {
  it('retries the first failure at the normal cadence', () => {
    // Most failures are a venue answering 502 for ten seconds. Punishing the first
    // one would make every blip cost the user a missed cycle.
    expect(backoffMs(15 * MINUTE, 1)).toBe(15 * MINUTE)
  })

  it('doubles with each additional consecutive failure', () => {
    expect(backoffMs(15 * MINUTE, 2)).toBe(30 * MINUTE)
    expect(backoffMs(15 * MINUTE, 3)).toBe(60 * MINUTE)
    expect(backoffMs(15 * MINUTE, 4)).toBe(120 * MINUTE)
  })

  it('caps the wait so a broken bot still gets retried a few times a day', () => {
    expect(backoffMs(15 * MINUTE, 20)).toBe(BACKOFF_CAP_MS)
  })

  it('never returns less than the interval, even for a bot slower than the cap', () => {
    // A daily bot's interval exceeds BACKOFF_CAP_MS; clamping to the cap would
    // SPEED IT UP on failure — running a broken daily bot four times an hour.
    const daily = 24 * 60 * MINUTE
    expect(backoffMs(daily, 1)).toBe(daily)
    expect(backoffMs(daily, 9)).toBe(daily)
  })

  it('survives an absurd failure counter without overflowing to Infinity', () => {
    expect(Number.isFinite(backoffMs(15 * MINUTE, 5_000))).toBe(true)
    expect(backoffMs(15 * MINUTE, 5_000)).toBe(BACKOFF_CAP_MS)
  })
})

describe('scheduleJitterMs', () => {
  it('is never negative — a bot may drift later, never earlier', () => {
    // A 5m bot creeping to 4m50s apart is how a fleet walks into a venue's rate
    // limit; the de-sync must be one-directional.
    expect(scheduleJitterMs(5 * MINUTE, () => 0)).toBe(0)
    expect(scheduleJitterMs(5 * MINUTE, () => 0.999)).toBeGreaterThan(0)
  })

  it('stays a small fraction of the interval and is absolutely capped', () => {
    expect(scheduleJitterMs(MINUTE, () => 1)).toBeLessThanOrEqual(6_000)
    expect(scheduleJitterMs(24 * 60 * MINUTE, () => 1)).toBeLessThanOrEqual(20_000)
  })
})

describe('nextRunDelayMs', () => {
  const noJitter = () => 0

  it('schedules a healthy run at its cadence', () => {
    expect(nextRunDelayMs({ intervalMs: 15 * MINUTE, status: 'ok', consecutiveFailures: 0 }, noJitter))
      .toBe(15 * MINUTE)
  })

  it('treats a skipped run as healthy — nothing to do is not a failure', () => {
    expect(nextRunDelayMs({ intervalMs: 15 * MINUTE, status: 'skipped', consecutiveFailures: 0 }, noJitter))
      .toBe(15 * MINUTE)
  })

  it('backs a failing run off by its streak', () => {
    expect(nextRunDelayMs({ intervalMs: 15 * MINUTE, status: 'error', consecutiveFailures: 3 }, noJitter))
      .toBe(60 * MINUTE)
  })

  it('parks an unschedulable bot for an hour instead of hot-looping the sweep', () => {
    // A schedule string that doesn't parse leaves next_run_at in the past forever,
    // so the bot would be re-selected by every single sweep.
    expect(nextRunDelayMs({ intervalMs: null, status: 'error', consecutiveFailures: 1 }, noJitter))
      .toBe(60 * MINUTE)
  })
})

describe('shouldAutoPause', () => {
  it('holds out until the streak reaches the limit', () => {
    expect(shouldAutoPause(MAX_CONSECUTIVE_FAILURES - 1)).toBe(false)
    expect(shouldAutoPause(MAX_CONSECUTIVE_FAILURES)).toBe(true)
  })
})

describe('botHealth', () => {
  it('reports a healthy enabled bot with its countdown', () => {
    const h = botHealth(bot({ last_status: 'ok' }), NOW)
    expect(h.state).toBe('ok')
    expect(h.nextRunMs).toBe(MINUTE)
    expect(h.needsAttention).toBe(false)
  })

  it('calls a bot that has never run "pending", not "ok"', () => {
    expect(botHealth(bot({ last_run_at: null }), NOW).state).toBe('pending')
  })

  it('separates a user pause from an executor pause', () => {
    // These look identical on the row (enabled: false) and mean opposite things to
    // the user: one they did, one happened to them and needs a Resume.
    expect(botHealth(bot({ enabled: false, pause_reason: 'user' }), NOW).state).toBe('paused')
    const auto = botHealth(bot({ enabled: false, pause_reason: 'failing', consecutive_failures: 10 }), NOW)
    expect(auto.state).toBe('autoPaused')
    expect(auto.needsAttention).toBe(true)
  })

  it('never advertises a countdown for a paused bot', () => {
    // next_run_at is a leftover pointer on a paused row, not a promise.
    const h = botHealth(bot({ enabled: false, pause_reason: 'user', next_run_at: iso(MINUTE) }), NOW)
    expect(h.nextRunAt).toBeNull()
    expect(h.nextRunMs).toBeNull()
  })

  it('reports a live lease as running, whatever the last run did', () => {
    const h = botHealth(
      bot({ lease_until: iso(30_000), last_status: 'error', consecutive_failures: 2 }),
      NOW
    )
    expect(h.state).toBe('running')
    // Mid-run is not a call to action — the answer is seconds away.
    expect(h.needsAttention).toBe(false)
  })

  it('ignores an EXPIRED lease — that bot is not running, it was abandoned', () => {
    expect(botHealth(bot({ lease_until: iso(-30_000) }), NOW).state).toBe('ok')
  })

  it('counts down the backoff while retrying, and says how many tries are left', () => {
    const h = botHealth(
      bot({ last_status: 'error', last_error: 'venue timed out', consecutive_failures: 3, next_run_at: iso(20 * MINUTE) }),
      NOW
    )
    expect(h.state).toBe('retrying')
    expect(h.failures).toBe(3)
    expect(h.failuresLeft).toBe(MAX_CONSECUTIVE_FAILURES - 3)
    expect(h.error).toBe('venue timed out')
    expect(h.needsAttention).toBe(true)
  })

  it('admits when the scheduler is behind rather than promising a run', () => {
    const h = botHealth(bot({ next_run_at: iso(-STALL_GRACE_MS - MINUTE) }), NOW)
    expect(h.state).toBe('stalled')
    expect(h.needsAttention).toBe(true)
  })

  it('tolerates a bot one sweep late without crying stall', () => {
    expect(botHealth(bot({ next_run_at: iso(-MINUTE) }), NOW).state).toBe('ok')
  })

  it('survives unparseable timestamps', () => {
    const h = botHealth(bot({ next_run_at: 'not-a-date', lease_until: 'nope' }), NOW)
    expect(h.state).toBe('ok')
    expect(h.nextRunMs).toBeNull()
  })
})

describe('countNeedsAttention', () => {
  it('counts only the bots the user can do something about', () => {
    const rows: HealthInput[] = [
      bot({ last_status: 'ok' }),
      bot({ enabled: false, pause_reason: 'user' }),
      bot({ enabled: false, pause_reason: 'failing' }),
      bot({ consecutive_failures: 2 }),
      bot({ next_run_at: iso(-STALL_GRACE_MS - MINUTE) })
    ]
    expect(countNeedsAttention(rows, NOW)).toBe(3)
  })
})
