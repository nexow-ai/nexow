// @vitest-environment node
//
// Pure-logic tests for the browser-safe Trading Economics mappers in
// app/connectors/providers/trading-economics.ts: the interval -> endpoint plan,
// poll cadence, the UTC date parser, and the OHLC -> Candle mapping. No Nuxt
// environment needed — the `~` alias resolves via vitest.config.ts. Anything that
// needs the network / a key lives in the proxy and is not exercised here.

import { describe, it, expect } from 'vitest'
import { teEndpointFor, tePollMs, parseTeDate, mapTeBars } from '~/connections/providers/trading-economics'

describe('teEndpointFor', () => {
  it('maps intraday intervals to the intraday endpoint with an agr', () => {
    expect(teEndpointFor('1m')).toMatchObject({ kind: 'intraday', agr: '1m' })
    expect(teEndpointFor('5m')).toMatchObject({ kind: 'intraday', agr: '5m' })
    expect(teEndpointFor('15m')).toMatchObject({ kind: 'intraday', agr: '15m' })
    expect(teEndpointFor('30m')).toMatchObject({ kind: 'intraday', agr: '30m' })
    expect(teEndpointFor('1h')).toMatchObject({ kind: 'intraday', agr: '1h' })
    expect(teEndpointFor('4h')).toMatchObject({ kind: 'intraday', agr: '4h' })
  })

  it('maps 1d to the historical endpoint with no agr', () => {
    const plan = teEndpointFor('1d')
    expect(plan.kind).toBe('historical')
    expect(plan.agr).toBeUndefined()
  })

  it('falls back to 1d (historical) for unmapped or missing input', () => {
    expect(teEndpointFor('3h')).toMatchObject({ kind: 'historical' })
    expect(teEndpointFor(undefined)).toMatchObject({ kind: 'historical' })
  })
})

describe('tePollMs', () => {
  it('polls intraday faster than daily', () => {
    expect(tePollMs('1m')).toBe(60_000)
    expect(tePollMs('1h')).toBe(60_000)
    expect(tePollMs('1d')).toBe(300_000)
    expect(tePollMs(undefined)).toBe(300_000)
  })
})

describe('parseTeDate', () => {
  it('treats a zoneless timestamp as UTC', () => {
    // 2024-01-05T00:00:00Z = 1704412800
    expect(parseTeDate('2024-01-05T00:00:00')).toBe(1704412800)
  })

  it('accepts a space-separated intraday timestamp as UTC', () => {
    // 2024-01-05T14:30:00Z = 1704465000
    expect(parseTeDate('2024-01-05 14:30:00')).toBe(1704465000)
  })

  it('respects an explicit zone suffix', () => {
    expect(parseTeDate('2024-01-05T00:00:00Z')).toBe(1704412800)
    // +01:00 means the instant is one hour earlier in UTC.
    expect(parseTeDate('2024-01-05T01:00:00+01:00')).toBe(1704412800)
  })

  it('returns NaN for non-strings and garbage', () => {
    expect(Number.isNaN(parseTeDate(undefined))).toBe(true)
    expect(Number.isNaN(parseTeDate(12345))).toBe(true)
    expect(Number.isNaN(parseTeDate('not a date'))).toBe(true)
  })
})

describe('mapTeBars', () => {
  it('maps OHLC rows to Candles with a UTC time and volume 0', () => {
    const candles = mapTeBars([
      { Symbol: 'AAPL:US', Date: '2024-01-05T00:00:00', Open: 100, High: 110, Low: 90, Close: 105 }
    ])
    expect(candles).toEqual([{ time: 1704412800, open: 100, high: 110, low: 90, close: 105, volume: 0 }])
  })

  it('sorts ascending by time and tolerates a non-array body', () => {
    const candles = mapTeBars([
      { Date: '2024-01-06T00:00:00', Open: 2, High: 2, Low: 2, Close: 2 },
      { Date: '2024-01-05T00:00:00', Open: 1, High: 1, Low: 1, Close: 1 }
    ])
    expect(candles.map((c) => c.time)).toEqual([1704412800, 1704499200])
    // An HTML/text error body (not an array) yields no candles instead of throwing.
    expect(mapTeBars('<p>error</p>')).toEqual([])
    expect(mapTeBars(undefined)).toEqual([])
  })

  it('drops rows with an unparseable date or a non-finite price', () => {
    const candles = mapTeBars([
      { Date: '2024-01-05T00:00:00', Open: 100, High: 110, Low: 90, Close: 105 },
      { Date: 'nope', Open: 1, High: 2, Low: 0, Close: 1 }, // bad date
      { Date: '2024-01-06T00:00:00', Open: undefined, High: 2, Low: 0, Close: 1 } // no open
    ])
    expect(candles).toHaveLength(1)
  })
})
