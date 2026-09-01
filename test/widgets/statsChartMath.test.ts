// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { bucketSeries, niceMax, pathD, areaD, formatBytes, formatBytesRate, formatPct, formatMs, formatCount } from '~/widgets/stats/chartMath'

describe('bucketSeries', () => {
  it('averages points into their buckets and leaves empty buckets null', () => {
    const out = bucketSeries(
      [
        { t: 0, v: 10 },
        { t: 500, v: 30 }, // same bucket as t=0
        { t: 2000, v: 5 }
      ],
      0,
      1000,
      3
    )
    expect(out).toEqual([20, null, 5])
  })

  it('drops out-of-window and null-valued points', () => {
    const out = bucketSeries(
      [
        { t: -1, v: 100 },
        { t: 5000, v: 100 },
        { t: 100, v: null },
        { t: 200, v: 8 }
      ],
      0,
      1000,
      2
    )
    expect(out).toEqual([8, null])
  })
})

describe('niceMax', () => {
  it('snaps up to the next 1/2/5 step', () => {
    expect(niceMax(3)).toBe(5)
    expect(niceMax(7)).toBe(10)
    expect(niceMax(12)).toBe(20)
    expect(niceMax(50)).toBe(50)
    expect(niceMax(0.3)).toBe(0.5)
  })

  it('is 1 for zero, negatives and non-finite input', () => {
    expect(niceMax(0)).toBe(1)
    expect(niceMax(-5)).toBe(1)
    expect(niceMax(Number.NaN)).toBe(1)
  })
})

describe('pathD / areaD', () => {
  it('draws a run across the 0–100 space, y inverted', () => {
    expect(pathD([0, 50, 100], 100)).toBe('M0.00 100.00L50.00 50.00L100.00 0.00')
  })

  it('breaks the line at nulls — a gap, not a zero', () => {
    const d = pathD([10, null, 10, 20], 100)
    expect(d.match(/M/g)).toHaveLength(2)
    expect(d).not.toContain('L50.00 90.00') // nothing drawn across the gap? no point at index 1
  })

  it('clamps values above max instead of escaping the viewBox', () => {
    expect(pathD([200], 100)).toBe('M49.20 0.00L50.80 0.00')
    expect(pathD([200, 300], 100)).toBe('M0.00 0.00L100.00 0.00')
  })

  it('closes one area subpath per contiguous run, anchored to the baseline', () => {
    const d = areaD([10, 20, null, 30], 100)
    expect(d.match(/Z/g)).toHaveLength(2)
    expect(d.startsWith('M0.00 100')).toBe(true)
    expect(d.endsWith('Z')).toBe(true)
  })

  it('draws a lone point as a short dash rather than an invisible M', () => {
    expect(pathD([50], 100)).toBe('M49.20 50.00L50.80 50.00')
    // A lone run inside a longer window gets the same treatment.
    const d = pathD([null, 25, null], 100)
    expect(d).toContain('L') // strokes something
    // And the area closes a thin column for it.
    expect(areaD([null, 25, null], 100).endsWith('Z')).toBe(true)
  })
})

describe('formatters', () => {
  it('formatBytes picks a sensible unit', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB')
    expect(formatBytes(-1)).toBe('0 B')
  })

  it('formatBytesRate normalizes to per-second', () => {
    expect(formatBytesRate(1024, 2000)).toBe('512 B/s')
    expect(formatBytesRate(100, 0)).toBe('0 B/s')
  })

  it('formatPct shows tiny non-zero values as <1%', () => {
    expect(formatPct(0)).toBe('0%')
    expect(formatPct(0.4)).toBe('<1%')
    expect(formatPct(42.4)).toBe('42%')
  })

  it('formatMs switches to seconds past 1000', () => {
    expect(formatMs(3.14)).toBe('3.1ms')
    expect(formatMs(42)).toBe('42ms')
    expect(formatMs(1500)).toBe('1.5s')
  })

  it('formatCount abbreviates thousands', () => {
    expect(formatCount(999)).toBe('999')
    expect(formatCount(1500)).toBe('1.5k')
    expect(formatCount(2_500_000)).toBe('2.5M')
  })
})
