// @vitest-environment node
//
// The execution-timeline geometry: now-anchored x-mapping (right edge = now),
// windowing (old + future runs dropped), stable per-bot lanes, and bucket density.

import { describe, it, expect } from 'vitest'
import { timelineLayout, bucketRuns, laneFor, type TimelineRun } from '~/bots/timeline'

const NOW = Date.parse('2026-07-09T12:00:00.000Z')
const HOUR = 60 * 60 * 1000

function run(id: string, minutesAgo: number, bot = 'b1', status = 'ok'): TimelineRun {
  return { id, bot_id: bot, status, started_at: new Date(NOW - minutesAgo * 60_000).toISOString() }
}

describe('timelineLayout', () => {
  it('anchors now at the right edge and window start at the left', () => {
    const dots = timelineLayout([run('now', 0), run('start', 60), run('mid', 30)], { nowMs: NOW, windowMs: HOUR })
    const by = Object.fromEntries(dots.map((d) => [d.runId, d.x]))
    expect(by.now).toBeCloseTo(100)
    expect(by.start).toBeCloseTo(0)
    expect(by.mid).toBeCloseTo(50)
  })

  it('drops runs older than the window', () => {
    const dots = timelineLayout([run('keep', 30), run('old', 120)], { nowMs: NOW, windowMs: HOUR })
    expect(dots.map((d) => d.runId)).toEqual(['keep'])
  })

  it('keeps every dot within 0..100', () => {
    const dots = timelineLayout([run('a', 0), run('b', 15), run('c', 59)], { nowMs: NOW, windowMs: HOUR })
    for (const d of dots) {
      expect(d.x).toBeGreaterThanOrEqual(0)
      expect(d.x).toBeLessThanOrEqual(100)
    }
  })

  it('carries status + bot id through', () => {
    const [d] = timelineLayout([run('x', 10, 'botZ', 'error')], { nowMs: NOW, windowMs: HOUR })
    expect(d).toMatchObject({ runId: 'x', botId: 'botZ', status: 'error' })
  })
})

describe('laneFor', () => {
  it('is deterministic and within range', () => {
    expect(laneFor('bot-a', 5)).toBe(laneFor('bot-a', 5))
    for (const id of ['bot-a', 'bot-b', 'bot-c', 'x']) {
      const l = laneFor(id, 5)
      expect(l).toBeGreaterThanOrEqual(0)
      expect(l).toBeLessThan(5)
    }
  })
})

describe('bucketRuns', () => {
  it('counts runs into equal-width time buckets (oldest left)', () => {
    // 6 buckets over 1h ⇒ 10-min buckets. bucket i covers [i*10, (i+1)*10) min from
    // the window start (60m ago). 58m & 52m ago → bucket 0; 3m ago → bucket 5.
    const runs = [run('a', 58), run('b', 52), run('c', 3)]
    const buckets = bucketRuns(runs, { nowMs: NOW, windowMs: HOUR, buckets: 6 })
    expect(buckets).toHaveLength(6)
    expect(buckets[0]).toBe(2)
    expect(buckets[5]).toBe(1)
    expect(buckets.reduce((a, b) => a + b, 0)).toBe(3)
  })
})
