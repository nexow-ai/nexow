// @vitest-environment happy-dom
// The Monitor panel's app-level probe: a snapshot-and-reset delta, like the
// widget perf probe it mirrors. These tests run against whatever the test DOM
// actually provides (happy-dom has no PerformanceObserver), which is exactly
// the graceful-degradation path a non-Chromium browser exercises: no observer
// support must still produce a well-formed sample, never a throw.

import { describe, it, expect } from 'vitest'
import { createAppStatsProbe, readConnectionInfo, readDeviceInfo } from '~/monitor/appStats'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('createAppStatsProbe', () => {
  it('produces a well-formed delta sample and resets its counters', async () => {
    const probe = createAppStatsProbe()
    try {
      // Long enough for at least one heartbeat tick (500ms) and a few frames.
      await wait(620)

      const sample = probe.read()
      expect(sample.winMs).toBeGreaterThan(0)
      expect(sample.cpuPct).toBeGreaterThanOrEqual(0)
      expect(sample.cpuPct).toBeLessThanOrEqual(100)
      expect(sample.loopLagMs).toBeGreaterThanOrEqual(0)
      // The test document is a real DOM tree — html/head/body at minimum.
      expect(sample.domNodes).toBeGreaterThan(0)
      // fps is null for a frameless window (hidden tab, rAF-less env), a
      // non-negative rate otherwise — both are valid here.
      if (sample.fps !== null) expect(sample.fps).toBeGreaterThanOrEqual(0)
      expect(sample.netReqs).toBeGreaterThanOrEqual(0)
      expect(sample.netInBytes).toBeGreaterThanOrEqual(0)
      expect(sample.netFetchReqs).toBeGreaterThanOrEqual(0)
      expect(sample.netScriptReqs).toBeGreaterThanOrEqual(0)
      expect(sample.netAssetReqs).toBeGreaterThanOrEqual(0)
      expect(sample.netCacheHits).toBeGreaterThanOrEqual(0)
      expect(typeof sample.hidden).toBe('boolean')

      // Counters are deltas: an immediate second read covers a near-zero window
      // with nothing accumulated in it.
      const next = probe.read()
      expect(next.winMs).toBeLessThan(sample.winMs)
      expect(next.netReqs).toBe(0)
      expect(next.netInBytes).toBe(0)
    }
    finally {
      probe.dispose()
    }
  })

  it('disposes cleanly and can be recreated', async () => {
    const probe = createAppStatsProbe()
    probe.dispose()
    // A disposed probe's read still answers (the panel may race one last tick).
    expect(() => probe.read()).not.toThrow()

    const again = createAppStatsProbe()
    await wait(30)
    expect(again.read().winMs).toBeGreaterThan(0)
    again.dispose()
  })
})

describe('environment readouts', () => {
  it('reads device info without throwing, with numbers or nulls', () => {
    const info = readDeviceInfo()
    expect(info.cores === null || typeof info.cores === 'number').toBe(true)
    expect(info.deviceMemoryGb === null || typeof info.deviceMemoryGb === 'number').toBe(true)
  })

  it('reads connection info as null where the API is missing', () => {
    const info = readConnectionInfo()
    if (info !== null) {
      expect(info.effectiveType === null || typeof info.effectiveType === 'string').toBe(true)
    }
  })
})
