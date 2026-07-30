// @vitest-environment node
//
// Pure-logic tests for the browser-safe Twelve Data mappers in
// app/connections/providers/twelve-data.ts: the interval plan, poll cadence, the
// zone-less-UTC datetime parsing, the values[] -> Candle mapping, and the
// embedded { status: 'error' } detection. No Nuxt environment needed — the `~`
// alias resolves via vitest.config.ts. Anything that needs the network / a key
// lives in the proxy and is not exercised here.

import { describe, it, expect } from 'vitest'
import { tdPlanFor, tdPollMs, tdCheckError, parseTdDatetime, mapTdValues } from '~/connections/providers/twelve-data'

describe('tdPlanFor', () => {
  it('maps intraday intervals to Twelve Data interval strings', () => {
    expect(tdPlanFor('1m')).toMatchObject({ interval: '1min', intraday: true })
    expect(tdPlanFor('30m')).toMatchObject({ interval: '30min', intraday: true })
    expect(tdPlanFor('1h')).toMatchObject({ interval: '1h', intraday: true })
    expect(tdPlanFor('4h')).toMatchObject({ interval: '4h', intraday: true })
  })

  it('maps day/week/month and falls back to 1day', () => {
    expect(tdPlanFor('1d')).toMatchObject({ interval: '1day', intraday: false })
    expect(tdPlanFor('1w')).toMatchObject({ interval: '1week', intraday: false })
    expect(tdPlanFor('1M')).toMatchObject({ interval: '1month', intraday: false })
    expect(tdPlanFor('3h')).toMatchObject({ interval: '1day' })
    expect(tdPlanFor(undefined)).toMatchObject({ interval: '1day' })
  })
})

describe('tdPollMs', () => {
  it('polls intraday faster than daily and coarser', () => {
    expect(tdPollMs('1m')).toBe(30_000)
    expect(tdPollMs('4h')).toBe(30_000)
    expect(tdPollMs('1d')).toBe(60_000)
    expect(tdPollMs('1w')).toBe(60_000)
  })
})

describe('tdCheckError', () => {
  it('throws the embedded message on status error', () => {
    expect(() => tdCheckError({ code: 401, message: 'apikey is incorrect', status: 'error' })).toThrow(
      'apikey is incorrect'
    )
  })

  it('passes ok responses and non-objects through', () => {
    expect(() => tdCheckError({ status: 'ok', values: [] })).not.toThrow()
    expect(() => tdCheckError(undefined)).not.toThrow()
    expect(() => tdCheckError(null)).not.toThrow()
  })
})

describe('parseTdDatetime', () => {
  it('reads a date-only daily datetime as UTC midnight', () => {
    expect(parseTdDatetime('2026-07-28')).toBe(Date.UTC(2026, 6, 28) / 1000)
  })

  it('reads a space-separated intraday datetime as UTC', () => {
    expect(parseTdDatetime('2026-07-28 15:30:00')).toBe(Date.UTC(2026, 6, 28, 15, 30, 0) / 1000)
  })

  it('respects an explicit zone and rejects garbage', () => {
    expect(parseTdDatetime('2026-07-28T15:30:00Z')).toBe(Date.UTC(2026, 6, 28, 15, 30, 0) / 1000)
    expect(Number.isNaN(parseTdDatetime('not a date'))).toBe(true)
    expect(Number.isNaN(parseTdDatetime(undefined))).toBe(true)
  })
})

describe('mapTdValues', () => {
  it('parses the decimal-string OHLCV rows', () => {
    const candles = mapTdValues([
      { datetime: '2026-07-28', open: '340.02', high: '342.89', low: '335.60', close: '340.16', volume: '82695725' }
    ])
    expect(candles).toEqual([
      {
        time: Date.UTC(2026, 6, 28) / 1000,
        open: 340.02,
        high: 342.89,
        low: 335.6,
        close: 340.16,
        volume: 82695725
      }
    ])
  })

  it('sorts ascending by time (Twelve Data returns most-recent-first) and tolerates undefined', () => {
    const candles = mapTdValues([
      { datetime: '2026-07-28', open: '2', high: '2', low: '2', close: '2' },
      { datetime: '2026-07-27', open: '1', high: '1', low: '1', close: '1' }
    ])
    expect(candles.map((c) => c.time)).toEqual([Date.UTC(2026, 6, 27) / 1000, Date.UTC(2026, 6, 28) / 1000])
    expect(mapTdValues(undefined)).toEqual([])
  })

  it('drops rows with an unparseable datetime or missing price', () => {
    const candles = mapTdValues([
      { datetime: '2026-07-28', open: '1', high: '1', low: '1', close: '1' },
      { open: '1', high: '1', low: '1', close: '1' }, // no datetime
      { datetime: '2026-07-27', high: '1', low: '1', close: '1' } // no open
    ])
    expect(candles).toHaveLength(1)
  })

  it('defaults a missing volume (forex rows) to 0', () => {
    const [c] = mapTdValues([{ datetime: '2026-07-28', open: '1', high: '1', low: '1', close: '1' }])
    expect(c?.volume).toBe(0)
  })
})
