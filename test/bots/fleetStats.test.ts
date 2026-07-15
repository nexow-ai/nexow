// @vitest-environment node
//
// Pure fleet-stats derivation for the Mission Control stat bar: active-bot count,
// exact 24h counters folded through, error-rate with a divide-by-zero guard, and
// the next-heartbeat selection (soonest enabled bot's next_run_at → countdown).

import { describe, it, expect } from 'vitest'
import { deriveFleetStats, nextHeartbeatAt, type FleetBot } from '~/bots/fleetStats'

const NOW = Date.parse('2026-07-09T12:00:00.000Z')

function bot(partial: Partial<FleetBot>): FleetBot {
  return { enabled: true, next_run_at: null, last_status: null, ...partial }
}

describe('nextHeartbeatAt', () => {
  it('returns the earliest enabled next_run_at', () => {
    const bots = [
      bot({ next_run_at: '2026-07-09T12:10:00.000Z' }),
      bot({ next_run_at: '2026-07-09T12:05:00.000Z' }),
      bot({ next_run_at: '2026-07-09T12:20:00.000Z' })
    ]
    expect(nextHeartbeatAt(bots)).toBe(Date.parse('2026-07-09T12:05:00.000Z'))
  })

  it('ignores disabled bots even if they are sooner', () => {
    const bots = [
      bot({ enabled: false, next_run_at: '2026-07-09T12:01:00.000Z' }),
      bot({ enabled: true, next_run_at: '2026-07-09T12:09:00.000Z' })
    ]
    expect(nextHeartbeatAt(bots)).toBe(Date.parse('2026-07-09T12:09:00.000Z'))
  })

  it('returns null when no bots are enabled', () => {
    expect(nextHeartbeatAt([bot({ enabled: false, next_run_at: '2026-07-09T12:01:00.000Z' })])).toBeNull()
  })

  it('skips null / unparseable dates', () => {
    const bots = [
      bot({ next_run_at: null }),
      bot({ next_run_at: 'not-a-date' }),
      bot({ next_run_at: '2026-07-09T12:07:00.000Z' })
    ]
    expect(nextHeartbeatAt(bots)).toBe(Date.parse('2026-07-09T12:07:00.000Z'))
  })
})

describe('deriveFleetStats', () => {
  it('counts active bots and passes 24h totals through', () => {
    const bots = [bot({ enabled: true }), bot({ enabled: false }), bot({ enabled: true })]
    const s = deriveFleetStats(bots, { runs24h: 40, errorRuns24h: 4, signals24h: 7 }, NOW)
    expect(s.activeBots).toBe(2)
    expect(s.runs24h).toBe(40)
    expect(s.signals24h).toBe(7)
  })

  it('computes error rate as a percentage', () => {
    const s = deriveFleetStats([], { runs24h: 200, errorRuns24h: 5, signals24h: 0 }, NOW)
    expect(s.errorRatePct).toBeCloseTo(2.5)
  })

  it('guards divide-by-zero when there were no runs', () => {
    const s = deriveFleetStats([], { runs24h: 0, errorRuns24h: 0, signals24h: 0 }, NOW)
    expect(s.errorRatePct).toBe(0)
  })

  it('reports the countdown to the next heartbeat (clamped at 0)', () => {
    const bots = [bot({ enabled: true, next_run_at: '2026-07-09T12:05:00.000Z' })]
    const s = deriveFleetStats(bots, { runs24h: 0, errorRuns24h: 0, signals24h: 0 }, NOW)
    expect(s.nextHeartbeatAt).toBe(Date.parse('2026-07-09T12:05:00.000Z'))
    expect(s.nextHeartbeatMs).toBe(5 * 60 * 1000)
  })

  it('clamps an overdue heartbeat to 0 rather than going negative', () => {
    const bots = [bot({ enabled: true, next_run_at: '2026-07-09T11:59:00.000Z' })]
    const s = deriveFleetStats(bots, { runs24h: 1, errorRuns24h: 0, signals24h: 0 }, NOW)
    expect(s.nextHeartbeatMs).toBe(0)
  })

  it('reports null heartbeat when nothing is enabled', () => {
    const s = deriveFleetStats([bot({ enabled: false })], { runs24h: 0, errorRuns24h: 0, signals24h: 0 }, NOW)
    expect(s.nextHeartbeatAt).toBeNull()
    expect(s.nextHeartbeatMs).toBeNull()
  })
})
