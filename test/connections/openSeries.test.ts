// @vitest-environment node
//
// Turning public data into candles. These helpers are what let a bot watch a temperature
// or an earthquake with processors written for prices, so the properties they guarantee
// are the ones every non-market bot depends on:
//
//   · chronological order — every lookback processor walks the array assuming it,
//   · honest highs and lows — `high` is a field a threshold bot fires on, so it must be a
//     real measurement and never an invented spread,
//   · `volume` = observation count for event feeds, which is the whole basis of pointing
//     volume-spike at earthquakes.

import { describe, it, expect } from 'vitest'
import {
  boundedLimit,
  bucketCandles,
  flatCandles,
  intervalToMs,
  tail,
  type SeriesPoint
} from '~/connections/providers/lib/openSeries'

const HOUR = 3_600_000
const pt = (time: number, value: number): SeriesPoint => ({ time, value })

describe('flatCandles', () => {
  it('maps one reading per period to a flat candle', () => {
    const [c] = flatCandles([pt(1000, 1.08)])
    // A source that publishes ONE number never measured a spread; inventing one would put
    // a number in front of the user that nothing reported.
    expect(c).toEqual({ time: 1000, open: 1.08, high: 1.08, low: 1.08, close: 1.08 })
  })

  it('sorts chronologically whatever order the feed returned', () => {
    const out = flatCandles([pt(3000, 3), pt(1000, 1), pt(2000, 2)])
    expect(out.map((c) => c.time)).toEqual([1000, 2000, 3000])
  })

  it('de-duplicates repeated timestamps, keeping the last value', () => {
    // A revised fixing, or an overlapping page of results — without this it lands as a
    // phantom flat bar in the middle of the series.
    const out = flatCandles([pt(1000, 1), pt(1000, 2)])
    expect(out).toHaveLength(1)
    expect(out[0]!.close).toBe(2)
  })

  it('drops non-finite readings rather than poisoning the series', () => {
    const out = flatCandles([pt(1000, 1), pt(2000, Number.NaN), pt(3000, 3)])
    expect(out.map((c) => c.close)).toEqual([1, 3])
  })

  it('attaches volume only when asked', () => {
    expect(flatCandles([pt(1000, 5)])[0]!.volume).toBeUndefined()
    expect(flatCandles([pt(1000, 5)], (p) => p.value)[0]!.volume).toBe(5)
  })
})

describe('bucketCandles', () => {
  it('rolls many readings into real OHLC', () => {
    const out = bucketCandles([pt(0, 10), pt(60_000, 14), pt(120_000, 8), pt(180_000, 12)], HOUR)
    expect(out).toHaveLength(1)
    // High and low are the period's ACTUAL max and min — a day's peak temperature is
    // exactly what a heatwave bot means by "did it get above 35".
    expect(out[0]).toMatchObject({ open: 10, high: 14, low: 8, close: 12, volume: 4 })
  })

  it('counts observations as volume, which is what event feeds need', () => {
    // Three quakes in one hour, one in the next: volume-spike reads that as a swarm.
    const quakes = [pt(0, 4.1), pt(1000, 5.2), pt(2000, 4.4), pt(HOUR + 5, 4.0)]
    const out = bucketCandles(quakes, HOUR)
    expect(out.map((c) => c.volume)).toEqual([3, 1])
    expect(out[0]!.high).toBe(5.2)
  })

  it('aligns buckets to the interval grid', () => {
    const out = bucketCandles([pt(HOUR + 1, 1), pt(HOUR + 2, 2)], HOUR)
    expect(out[0]!.time).toBe(HOUR)
  })

  it('omits empty periods instead of carrying a value forward', () => {
    // For an event feed "nothing happened" is a real and frequent answer; a synthesized
    // bar would claim the source reported something it did not.
    const out = bucketCandles([pt(0, 1), pt(3 * HOUR, 2)], HOUR)
    expect(out.map((c) => c.time)).toEqual([0, 3 * HOUR])
  })

  it('stays chronological and internally consistent', () => {
    const points = Array.from({ length: 200 }, (_, i) => pt(i * 90_000, Math.sin(i) * 10 + 20))
    const out = bucketCandles(points, HOUR)
    for (let i = 0; i < out.length; i++) {
      const c = out[i]!
      expect(c.high).toBeGreaterThanOrEqual(c.low)
      expect(c.high).toBeGreaterThanOrEqual(Math.max(c.open, c.close))
      expect(c.low).toBeLessThanOrEqual(Math.min(c.open, c.close))
      if (i > 0) expect(c.time).toBeGreaterThan(out[i - 1]!.time)
    }
  })

  it('falls back to flat candles for a nonsense bucket size', () => {
    expect(bucketCandles([pt(1000, 1)], 0)).toEqual(flatCandles([pt(1000, 1)]))
  })
})

describe('intervalToMs', () => {
  it('knows the interval vocabulary', () => {
    expect(intervalToMs('1h')).toBe(HOUR)
    expect(intervalToMs('1d')).toBe(24 * HOUR)
  })

  it('returns null for anything it does not bucket by', () => {
    expect(intervalToMs(undefined)).toBeNull()
    expect(intervalToMs('3s')).toBeNull()
  })
})

describe('boundedLimit', () => {
  it('caps what a caller asks for', () => {
    // The limit reaches here from a bot spec (user- or AI-authored) and this runs on every
    // tick — unbounded, it is a large repeated download every minute.
    expect(boundedLimit(9999, 60, 100)).toBe(100)
  })

  it('falls back for a missing or nonsense limit', () => {
    expect(boundedLimit(undefined, 60, 100)).toBe(60)
    expect(boundedLimit(0, 60, 100)).toBe(60)
    expect(boundedLimit(-5, 60, 100)).toBe(60)
    expect(boundedLimit(Number.NaN, 60, 100)).toBe(60)
  })

  it('never lets the fallback exceed the cap', () => {
    expect(boundedLimit(undefined, 500, 100)).toBe(100)
  })
})

describe('tail', () => {
  it('trims from the OLD end so the newest candles survive', () => {
    const cs = flatCandles([pt(1000, 1), pt(2000, 2), pt(3000, 3)])
    expect(tail(cs, 2).map((c) => c.close)).toEqual([2, 3])
  })

  it('is a no-op when there is less than asked for', () => {
    const cs = flatCandles([pt(1000, 1)])
    expect(tail(cs, 5)).toHaveLength(1)
  })
})
