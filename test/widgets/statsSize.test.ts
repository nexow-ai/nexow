// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { roughByteSize } from '~/widgets/stats/size'

describe('roughByteSize', () => {
  it('counts primitives and buffers directly', () => {
    expect(roughByteSize('abcd')).toBe(4)
    expect(roughByteSize(42)).toBe(8)
    expect(roughByteSize(true)).toBe(4)
    expect(roughByteSize(null)).toBe(4)
    expect(roughByteSize(new Uint8Array(100))).toBe(100)
    expect(roughByteSize(new ArrayBuffer(64))).toBe(64)
  })

  it('walks small objects and arrays', () => {
    // {a:'xx'} → 2 (object) + 1 (key) + 2 (string)
    expect(roughByteSize({ a: 'xx' })).toBe(5)
    // [1,2] → 2 (array) + 8 + 8
    expect(roughByteSize([1, 2])).toBe(18)
  })

  it('extrapolates long arrays from a sample instead of walking every row', () => {
    const candle = { t: 1, o: 2, h: 3, l: 4, c: 5, v: 6 }
    const rows = Array.from({ length: 10_000 }, () => ({ ...candle }))
    const one = roughByteSize(candle)
    const est = roughByteSize(rows)
    // Same-shaped rows: the estimate is the per-row cost scaled to the length.
    expect(est).toBeGreaterThan(one * 9000)
    expect(est).toBeLessThan(one * 11_000)
  })

  it('terminates on cyclic structures via the node budget', () => {
    const a: Record<string, unknown> = {}
    a.self = a
    expect(roughByteSize(a)).toBeGreaterThan(0)
  })
})
