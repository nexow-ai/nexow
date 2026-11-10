// The DOM-free crew core shared by the Copilot crew and the widget builder's teams.
import { describe, expect, it, vi } from 'vitest'
import { affordableWidth, splitAffordable } from '~/crew/crewBudget'
import { createStaggerGate } from '~/crew/crewGate'
import { createLaneStops, registerLaneStops, stopLocalLane, stopLocalLaneIn, widgetLaneScope } from '~/crew/crewStops'
import { crewTotals, formatCrewDuration, laneElapsedMs, laneSpan } from '~/crew/crewSummary'
import type { CrewLane } from '~/crew/crewTypes'

function lane(over: Partial<CrewLane>): CrewLane {
  return { id: 'tu~0', index: 0, title: 'L', task: 't', status: 'done', rounds: 1, toolCount: 0, ...over }
}

describe('splitAffordable', () => {
  it('shares the budget evenly, capped per lane', () => {
    expect(splitAffordable(40_000, 4, { floor: 4_000, cap: 16_000 })).toBe(10_000)
    expect(splitAffordable(1_000_000, 4, { floor: 4_000, cap: 16_000 })).toBe(16_000)
    expect(splitAffordable(Number.POSITIVE_INFINITY, 8, { floor: 4_000, cap: 16_000 })).toBe(16_000)
  })
  it('returns 0 below the floor instead of lanes that stop mid-answer', () => {
    expect(splitAffordable(10_000, 4, { floor: 4_000, cap: 16_000 })).toBe(0)
    expect(splitAffordable(10_000, 0, { floor: 4_000, cap: 16_000 })).toBe(0)
  })
  it('affordableWidth: the widest crew the budget funds', () => {
    expect(affordableWidth(10_000, 8, 4_000)).toBe(2)
    expect(affordableWidth(1e9, 8, 4_000)).toBe(8)
    expect(affordableWidth(Number.POSITIVE_INFINITY, 8, 4_000)).toBe(8)
  })
})

describe('createStaggerGate', () => {
  it('opens on release, and on its own after the backstop', async () => {
    vi.useFakeTimers()
    try {
      const a = createStaggerGate(1000)
      let opened = false
      void a.ready.then(() => { opened = true })
      await vi.advanceTimersByTimeAsync(999)
      expect(opened).toBe(false)
      await vi.advanceTimersByTimeAsync(2)
      expect(opened).toBe(true)

      const b = createStaggerGate(1000)
      let early = false
      void b.ready.then(() => { early = true })
      b.release()
      await vi.advanceTimersByTimeAsync(0)
      expect(early).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('lane stops', () => {
  it('aborts one lane\'s signal only', () => {
    const stops = createLaneStops()
    const a = stops.signalFor('tu~0')
    const b = stops.signalFor('tu~1')
    stops.stop('tu~1')
    expect(a.aborted).toBe(false)
    expect(b.aborted).toBe(true)
    expect(stops.isStopped('tu~1')).toBe(true)
  })

  it('reaches a crew running in this tab by its lane id, until it is released', () => {
    const reg = registerLaneStops('toolu_X')
    const sig = reg.signalFor('toolu_X~2')
    expect(stopLocalLane('toolu_X~2')).toBe(true)
    expect(sig.aborted).toBe(true)
    reg.release()
    expect(stopLocalLane('toolu_X~2')).toBe(false)
  })

  it('scopes a widget team\'s lanes by widget (their ids repeat across widgets)', () => {
    const reg = registerLaneStops(widgetLaneScope('w1'))
    const sig = reg.signalFor('plan~1')
    expect(stopLocalLaneIn(widgetLaneScope('w2'), 'plan~1')).toBe(false)
    expect(stopLocalLaneIn(widgetLaneScope('w1'), 'plan~1')).toBe(true)
    expect(sig.aborted).toBe(true)
    reg.release()
  })
})

describe('crewTotals', () => {
  it('counts statuses, work vs wall, spend and widgets (deduplicated)', () => {
    const lanes = [
      lane({ id: 'a', status: 'done', startedAt: 0, endedAt: 60_000, credits: 100, widgets: [{ id: 'w1' }], usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }, toolCount: 2 }),
      lane({ id: 'b', status: 'failed', startedAt: 1_000, endedAt: 30_000, credits: 20, widgets: [{ id: 'w1' }, { id: 'w2' }], toolCount: 1 }),
      lane({ id: 'c', status: 'working', startedAt: 2_000 })
    ]
    const t = crewTotals({ startedAt: 0 }, lanes, 90_000)
    expect(t).toMatchObject({ count: 3, settled: 2, done: 1, failed: 1, working: 1, credits: 120, toolCount: 3 })
    expect(t.workMs).toBe(60_000 + 29_000 + 88_000)
    expect(t.wallMs).toBe(90_000)
    expect(t.widgets.map((w) => w.id)).toEqual(['w1', 'w2'])
    expect(t.usage.outputTokens).toBe(5)
  })

  it('leaves credits undefined on the user\'s own key', () => {
    expect(crewTotals(undefined, [lane({})], 0).credits).toBeUndefined()
  })

  it('places a lane on the shared axis', () => {
    expect(laneSpan({ startedAt: 50, endedAt: 100 }, 0, 100, 100)).toEqual({ left: 0.5, width: 0.5 })
    expect(laneSpan({}, 0, 100, 100)).toEqual({ left: 0, width: 0 })
    expect(laneElapsedMs({ startedAt: 10 }, 40)).toBe(30)
  })

  it('formats durations compactly', () => {
    expect(formatCrewDuration(400)).toBe('0.4s')
    expect(formatCrewDuration(38_000)).toBe('38s')
    expect(formatCrewDuration(112_000)).toBe('1m 52s')
    expect(formatCrewDuration(120_000)).toBe('2m')
  })
})
