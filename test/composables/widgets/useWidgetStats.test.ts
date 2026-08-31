import { describe, it, expect, vi, afterEach } from 'vitest'
import { useWidgetStats } from '~/composables/widgets/useWidgetStats'
import { getStatsRollups } from '~/widgets/db/statsDb'
import type { WidgetPerfProbe } from '~/widgets/stats/types'

// Aligned to a minute so bucket math in assertions stays readable.
const MINUTE = 1_700_000_040_000 - (1_700_000_040_000 % 60_000)

function probe(over: Partial<WidgetPerfProbe> = {}): WidgetPerfProbe {
  return {
    winMs: 1000,
    rafMs: 250,
    rafFrames: 60,
    rafMaxMs: 12,
    loopLagMs: 2,
    heapBytes: 50_000_000,
    domNodes: 120,
    stateBytes: 256,
    resCount: 1,
    resMs: 20,
    netReqs: 2,
    netInBytes: 2048,
    netOutBytes: 128,
    netLatMs: 45,
    paused: false,
    ...over
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  // The store keeps module-level accumulators; clear them so minutes from one
  // test can't roll into the next.
  await useWidgetStats().clearHistory('w1')
  await useWidgetStats().clearHistory('w2')
})

describe('useWidgetStats', () => {
  it('normalizes a probe into a live sample', () => {
    vi.spyOn(Date, 'now').mockReturnValue(MINUTE)
    const stats = useWidgetStats()
    stats.recordProbe('w1', probe())

    const s = stats.latestFor('w1')!
    expect(s.cpuPct).toBeCloseTo(25)
    expect(s.fps).toBeCloseTo(60)
    expect(s.frameAvgMs).toBeCloseTo(250 / 60)
    expect(s.heapBytes).toBe(50_000_000)
    expect(s.netInBytes).toBe(2048)
    expect(s.paused).toBe(false)
  })

  it('reports null fps/frame cost for a widget that runs no animation frames', () => {
    vi.spyOn(Date, 'now').mockReturnValue(MINUTE)
    const stats = useWidgetStats()
    stats.recordProbe('w1', probe({ rafFrames: 0, rafMs: 0, rafMaxMs: 0 }))

    const s = stats.latestFor('w1')!
    expect(s.cpuPct).toBe(0)
    expect(s.fps).toBeNull()
    expect(s.frameAvgMs).toBeNull()
  })

  it('ignores an empty-window probe and caps the live ring', () => {
    const now = vi.spyOn(Date, 'now')
    const stats = useWidgetStats()
    now.mockReturnValue(MINUTE)
    stats.recordProbe('w1', probe({ winMs: 0 }))
    expect(stats.liveFor('w1')).toHaveLength(0)

    for (let i = 0; i < 200; i++) {
      now.mockReturnValue(MINUTE + i * 1000)
      stats.recordProbe('w1', probe())
    }
    expect(stats.liveFor('w1')).toHaveLength(180)
  })

  it('rolls samples into per-minute rows: avg/max within a minute, one row per minute', async () => {
    const now = vi.spyOn(Date, 'now')
    const stats = useWidgetStats()
    now.mockReturnValue(MINUTE)
    stats.recordProbe('w1', probe({ rafMs: 100 })) // 10%
    now.mockReturnValue(MINUTE + 1000)
    stats.recordProbe('w1', probe({ rafMs: 300 })) // 30%
    now.mockReturnValue(MINUTE + 60_000)
    stats.recordProbe('w1', probe({ rafMs: 500, paused: true })) // next minute, 50%

    await stats.flush()
    const rows = await getStatsRollups('w1', 0)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ id: `w1:${MINUTE}`, n: 2 })
    expect(rows[0]!.cpuAvg).toBeCloseTo(20)
    expect(rows[0]!.cpuMax).toBeCloseTo(30)
    expect(rows[0]!.netInBytes).toBe(4096) // summed, not averaged
    expect(rows[0]!.pausedPct).toBe(0)
    expect(rows[1]).toMatchObject({ id: `w1:${MINUTE + 60_000}`, n: 1 })
    expect(rows[1]!.pausedPct).toBe(100)
  })

  it('hydrateHistory loads persisted rows and mergeIntoHistory keeps them current', async () => {
    const now = vi.spyOn(Date, 'now')
    const stats = useWidgetStats()
    now.mockReturnValue(MINUTE)
    stats.recordProbe('w1', probe())
    await stats.flush()

    await stats.hydrateHistory('w1')
    expect(stats.historyFor('w1')).toHaveLength(1)

    // Another sample in the same minute updates the loaded row in place…
    now.mockReturnValue(MINUTE + 1000)
    stats.recordProbe('w1', probe())
    expect(stats.historyFor('w1')).toHaveLength(1)
    expect(stats.historyFor('w1')[0]!.n).toBe(2)

    // …and a new minute appends.
    now.mockReturnValue(MINUTE + 60_000)
    stats.recordProbe('w1', probe())
    expect(stats.historyFor('w1')).toHaveLength(2)
  })

  it('clearHistory wipes ring, history and persisted rows for one widget only', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(MINUTE)
    const stats = useWidgetStats()
    stats.recordProbe('w1', probe())
    stats.recordProbe('w2', probe())
    await stats.flush()

    await stats.clearHistory('w1')
    expect(stats.liveFor('w1')).toHaveLength(0)
    expect(await getStatsRollups('w1', 0)).toHaveLength(0)
    expect(await getStatsRollups('w2', 0)).toHaveLength(1)
  })
})
