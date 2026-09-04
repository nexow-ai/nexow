// @vitest-environment node
import { describe, it, expect } from 'vitest'
import type { AppStatsSample } from '~/monitor/appStats'
import { summarizeAppPerf, readBootPerf } from '~/monitor/perfSummary'

function sample(over: Partial<AppStatsSample> = {}): AppStatsSample {
  return {
    at: 1_000,
    winMs: 1000,
    cpuPct: 10,
    longTaskMs: 50,
    fps: 60,
    frameMaxMs: 16,
    loopLagMs: 2,
    heapBytes: 40_000_000,
    heapLimitBytes: 100_000_000,
    domNodes: 200,
    netReqs: 4,
    netInBytes: 2048,
    netFetchReqs: 2,
    netScriptReqs: 1,
    netAssetReqs: 1,
    netCacheHits: 1,
    hidden: false,
    ...over
  }
}

describe('summarizeAppPerf', () => {
  it('returns empty-safe zeros/nulls for no samples', () => {
    const s = summarizeAppPerf([])
    expect(s.samples).toBe(0)
    expect(s.cpuAvg).toBeNull()
    expect(s.netReqs).toBe(0)
    expect(s.hitchCount).toBe(0)
  })

  it('averages, tails, and sums across the window', () => {
    const s = summarizeAppPerf([
      sample({ cpuPct: 10, fps: 60, frameMaxMs: 16, loopLagMs: 1, heapBytes: 40_000_000, netReqs: 2, netInBytes: 1000, longTaskMs: 100 }),
      sample({ cpuPct: 30, fps: 40, frameMaxMs: 80, loopLagMs: 5, heapBytes: 50_000_000, netReqs: 3, netInBytes: 2000, longTaskMs: 100, hidden: true })
    ])
    expect(s.samples).toBe(2)
    expect(s.cpuAvg).toBe(20)
    expect(s.cpuP50).toBe(20)
    expect(s.cpuMax).toBe(30)
    expect(s.fpsAvg).toBe(50)
    expect(s.fpsMin).toBe(40)
    expect(s.frameMaxMs).toBe(80)
    expect(s.hitchCount).toBe(1)
    expect(s.heapPeak).toBe(50_000_000)
    expect(s.heapDelta).toBe(10_000_000)
    expect(s.netReqs).toBe(5)
    expect(s.netInBytes).toBe(3000)
    expect(s.longTaskMs).toBe(200)
    expect(s.longTaskSharePct).toBe(10)
    expect(s.hiddenPct).toBe(50)
  })

  it('treats a missing heap as absent rather than zero', () => {
    const s = summarizeAppPerf([sample({ heapBytes: null }), sample({ heapBytes: null })])
    expect(s.heapPeak).toBeNull()
    expect(s.heapDelta).toBeNull()
  })
})

describe('readBootPerf', () => {
  it('returns a well-formed snapshot without throwing', () => {
    const b = readBootPerf()
    expect(b.ttfbMs === null || typeof b.ttfbMs === 'number').toBe(true)
    expect(b.fcpMs === null || typeof b.fcpMs === 'number').toBe(true)
  })
})
