// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { num, numOr } from '~/utils/num'
import { toCandle } from '~/connections/candles'

describe('num / numOr', () => {
  it('returns a finite number or undefined', () => {
    expect(num('1.5')).toBe(1.5)
    expect(num(2)).toBe(2)
    expect(num('not a number')).toBeUndefined()
    expect(num(undefined)).toBeUndefined()
    expect(num(Infinity)).toBeUndefined()
  })

  it('numOr falls back on NaN/missing — including present-but-non-numeric (not just null)', () => {
    expect(numOr('3', 0)).toBe(3)
    expect(numOr(undefined, 0)).toBe(0)
    // The key fix: `Number(x ?? 0)` would yield NaN here; numOr returns the fallback.
    expect(numOr('N/A', 0)).toBe(0)
    expect(numOr(NaN, 7)).toBe(7)
  })
})

describe('toCandle', () => {
  it('builds a candle when time + OHLC are finite, defaulting missing volume to 0', () => {
    expect(toCandle({ time: 100, open: '1', high: '2', low: '0.5', close: '1.5' })).toEqual({
      time: 100,
      open: 1,
      high: 2,
      low: 0.5,
      close: 1.5,
      volume: 0
    })
  })

  it('drops (returns null) when time or any OHLC value is non-finite', () => {
    expect(toCandle({ time: NaN, open: 1, high: 2, low: 1, close: 1 })).toBeNull()
    expect(toCandle({ time: 1, open: 'x', high: 2, low: 1, close: 1 })).toBeNull()
    expect(toCandle({ time: 1, open: 1, high: 2, low: 1, close: undefined })).toBeNull()
  })
})
