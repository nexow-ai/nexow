// @vitest-environment node
//
// Pure-logic tests for the browser-safe Polygon.io mappers in
// app/connectors/providers/polygon.ts: the interval -> { multiplier, timespan }
// plan, poll cadence, and the aggregate -> Candle mapping. No Nuxt environment
// needed — the `~` alias resolves via vitest.config.ts. Anything that needs the
// network / a key lives in the proxy and is not exercised here.

import { describe, it, expect } from 'vitest'
import { polygonPlanFor, polygonPollMs, mapPolygonBars } from '~/connections/providers/polygon'

describe('polygonPlanFor', () => {
  it('maps intraday intervals to minute/hour multipliers', () => {
    expect(polygonPlanFor('1m')).toMatchObject({ multiplier: 1, timespan: 'minute' })
    expect(polygonPlanFor('5m')).toMatchObject({ multiplier: 5, timespan: 'minute' })
    expect(polygonPlanFor('30m')).toMatchObject({ multiplier: 30, timespan: 'minute' })
    expect(polygonPlanFor('1h')).toMatchObject({ multiplier: 1, timespan: 'hour' })
    expect(polygonPlanFor('4h')).toMatchObject({ multiplier: 4, timespan: 'hour' })
  })

  it('maps day/week/month to multiplier 1 with the right timespan', () => {
    expect(polygonPlanFor('1d')).toMatchObject({ multiplier: 1, timespan: 'day' })
    expect(polygonPlanFor('1w')).toMatchObject({ multiplier: 1, timespan: 'week' })
    expect(polygonPlanFor('1M')).toMatchObject({ multiplier: 1, timespan: 'month' })
  })

  it('falls back to 1d for unmapped or missing input', () => {
    expect(polygonPlanFor('3h')).toMatchObject({ multiplier: 1, timespan: 'day' })
    expect(polygonPlanFor(undefined)).toMatchObject({ multiplier: 1, timespan: 'day' })
  })
})

describe('polygonPollMs', () => {
  it('polls intraday faster than daily and coarser', () => {
    expect(polygonPollMs('1m')).toBe(15_000)
    expect(polygonPollMs('1h')).toBe(15_000)
    expect(polygonPollMs('1d')).toBe(60_000)
    expect(polygonPollMs('1w')).toBe(60_000)
  })
})

describe('mapPolygonBars', () => {
  it('maps epoch-ms timestamps to unix seconds and reads OHLCV', () => {
    const candles = mapPolygonBars([
      { t: 1_700_000_000_000, o: 100, h: 110, l: 90, c: 105, v: 42 }
    ])
    expect(candles).toEqual([{ time: 1_700_000_000, open: 100, high: 110, low: 90, close: 105, volume: 42 }])
  })

  it('sorts ascending by time (Polygon returns sort=desc) and tolerates undefined', () => {
    const candles = mapPolygonBars([
      { t: 2_000_000_000_000, o: 2, h: 2, l: 2, c: 2, v: 1 },
      { t: 1_000_000_000_000, o: 1, h: 1, l: 1, c: 1, v: 1 }
    ])
    expect(candles.map((c) => c.time)).toEqual([1_000_000_000, 2_000_000_000])
    expect(mapPolygonBars(undefined)).toEqual([])
  })

  it('drops rows with a missing timestamp or non-finite price', () => {
    const candles = mapPolygonBars([
      { t: 1_700_000_000_000, o: 100, h: 110, l: 90, c: 105, v: 42 },
      { o: 1, h: 2, l: 0, c: 1, v: 1 }, // no timestamp
      { t: 1_700_000_100_000, o: undefined, h: 2, l: 0, c: 1, v: 1 } // no open
    ])
    expect(candles).toHaveLength(1)
  })

  it('defaults a missing volume to 0', () => {
    const [c] = mapPolygonBars([{ t: 1_700_000_000_000, o: 1, h: 1, l: 1, c: 1 }])
    expect(c?.volume).toBe(0)
  })
})
