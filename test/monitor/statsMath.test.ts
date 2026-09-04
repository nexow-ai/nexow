// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { avg, maxOf, minOf, percentile, sum } from '~/monitor/statsMath'

describe('percentile', () => {
  it('returns null for an empty list', () => {
    expect(percentile([], 50)).toBeNull()
  })

  it('returns the single value at any p', () => {
    expect(percentile([8], 0)).toBe(8)
    expect(percentile([8], 100)).toBe(8)
  })

  it('interpolates between ranks', () => {
    // 50th of [0, 10] is 5; 95th of 100 zeros + one 100 sits near the top.
    expect(percentile([0, 10], 50)).toBe(5)
    expect(percentile([1, 2, 3, 4], 100)).toBe(4)
    expect(percentile([1, 2, 3, 4], 0)).toBe(1)
  })
})

describe('avg / min / max / sum', () => {
  it('returns null for empty avg/min/max and 0 for empty sum', () => {
    expect(avg([])).toBeNull()
    expect(minOf([])).toBeNull()
    expect(maxOf([])).toBeNull()
    expect(sum([])).toBe(0)
  })

  it('computes the obvious aggregates', () => {
    expect(avg([2, 4, 6])).toBe(4)
    expect(minOf([2, 4, 6])).toBe(2)
    expect(maxOf([2, 4, 6])).toBe(6)
    expect(sum([2, 4, 6])).toBe(12)
  })
})
