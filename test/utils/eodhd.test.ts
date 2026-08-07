// @vitest-environment node
//
// Pure-logic tests for the browser-safe EODHD mappers in
// app/connections/providers/eodhd.ts: the interval -> endpoint plan, poll
// cadence, and the two row shapes (/eod date-keyed days, /intraday unix-second
// bars) -> Candle mappings. No Nuxt environment needed — the `~` alias resolves
// via vitest.config.ts. Anything that needs the network / a key lives in the
// proxy and is not exercised here.

import { describe, it, expect } from 'vitest'
import { eodhdPlanFor, eodhdPollMs, mapEodhdEodRows, mapEodhdIntradayRows } from '~/connections/providers/eodhd'

describe('eodhdPlanFor', () => {
  it('maps 1m/5m/1h to the intraday endpoint', () => {
    expect(eodhdPlanFor('1m')).toMatchObject({ kind: 'intraday', granularity: '1m' })
    expect(eodhdPlanFor('5m')).toMatchObject({ kind: 'intraday', granularity: '5m' })
    expect(eodhdPlanFor('1h')).toMatchObject({ kind: 'intraday', granularity: '1h' })
  })

  it('maps day/week/month to the EOD endpoint periods', () => {
    expect(eodhdPlanFor('1d')).toMatchObject({ kind: 'eod', granularity: 'd' })
    expect(eodhdPlanFor('1w')).toMatchObject({ kind: 'eod', granularity: 'w' })
    expect(eodhdPlanFor('1M')).toMatchObject({ kind: 'eod', granularity: 'm' })
  })

  it('falls back to 1d for unsupported or missing input (EODHD has no 15m/30m)', () => {
    expect(eodhdPlanFor('15m')).toMatchObject({ kind: 'eod', granularity: 'd' })
    expect(eodhdPlanFor(undefined)).toMatchObject({ kind: 'eod', granularity: 'd' })
  })
})

describe('eodhdPollMs', () => {
  it('polls intraday faster than end-of-day', () => {
    expect(eodhdPollMs('1m')).toBe(30_000)
    expect(eodhdPollMs('1h')).toBe(30_000)
    expect(eodhdPollMs('1d')).toBe(60_000)
    expect(eodhdPollMs('1M')).toBe(60_000)
  })
})

describe('mapEodhdEodRows', () => {
  it('reads yyyy-mm-dd trading days as UTC midnight', () => {
    const candles = mapEodhdEodRows([
      { date: '2026-07-20', open: 333.51, high: 333.71, low: 323.68, close: 326.59, adjusted_close: 326.59, volume: 53468000 }
    ])
    expect(candles).toEqual([
      { time: Date.UTC(2026, 6, 20) / 1000, open: 333.51, high: 333.71, low: 323.68, close: 326.59, volume: 53468000 }
    ])
  })

  it('sorts ascending, drops bad rows, and tolerates a non-array error body', () => {
    const candles = mapEodhdEodRows([
      { date: '2026-07-21', open: 2, high: 2, low: 2, close: 2, volume: 1 },
      { date: '2026-07-20', open: 1, high: 1, low: 1, close: 1, volume: 1 },
      { open: 1, high: 1, low: 1, close: 1 }, // no date
      { date: '2026-07-22', high: 1, low: 1, close: 1 } // no open
    ])
    expect(candles.map((c) => c.time)).toEqual([Date.UTC(2026, 6, 20) / 1000, Date.UTC(2026, 6, 21) / 1000])
    expect(mapEodhdEodRows('Unauthenticated')).toEqual([])
    expect(mapEodhdEodRows(undefined)).toEqual([])
  })
})

describe('mapEodhdIntradayRows', () => {
  it('uses the unix-second timestamp directly and reads OHLCV', () => {
    const candles = mapEodhdIntradayRows([
      { timestamp: 1_774_963_800, gmtoffset: 0, datetime: '2026-03-31 13:30:00', open: 247.88, high: 249.1, low: 247.8, close: 248.69, volume: 1889267 }
    ])
    expect(candles).toEqual([
      { time: 1_774_963_800, open: 247.88, high: 249.1, low: 247.8, close: 248.69, volume: 1889267 }
    ])
  })

  it('sorts ascending, drops rows without a timestamp, and defaults volume to 0', () => {
    const candles = mapEodhdIntradayRows([
      { timestamp: 2_000_000_000, open: 2, high: 2, low: 2, close: 2 },
      { timestamp: 1_000_000_000, open: 1, high: 1, low: 1, close: 1 },
      { open: 1, high: 1, low: 1, close: 1 } // no timestamp
    ])
    expect(candles.map((c) => c.time)).toEqual([1_000_000_000, 2_000_000_000])
    expect(candles[0]?.volume).toBe(0)
    expect(mapEodhdIntradayRows(undefined)).toEqual([])
  })
})
