// @vitest-environment node
//
// Pure-logic tests for the browser-safe Massive helpers in
// app/connections/providers/massive.ts. Massive's wire format is Polygon's (it
// is the 2025 Polygon.io rebrand), so the plan/mapping helpers are re-exported
// aliases — these tests pin massive.ts to the shapes it actually parses, plus
// its own embedded-error check. No Nuxt environment needed — the `~` alias
// resolves via vitest.config.ts. Anything that needs the network / a key lives
// in the proxy and is not exercised here.

import { describe, it, expect } from 'vitest'
import { massivePlanFor, massivePollMs, mapMassiveBars, massiveCheckError } from '~/connections/providers/massive'

describe('massivePlanFor', () => {
  it('maps intervals to { multiplier, timespan } aggregate plans', () => {
    expect(massivePlanFor('1m')).toMatchObject({ multiplier: 1, timespan: 'minute' })
    expect(massivePlanFor('4h')).toMatchObject({ multiplier: 4, timespan: 'hour' })
    expect(massivePlanFor('1d')).toMatchObject({ multiplier: 1, timespan: 'day' })
    expect(massivePlanFor('1M')).toMatchObject({ multiplier: 1, timespan: 'month' })
  })

  it('falls back to 1d for unmapped or missing input', () => {
    expect(massivePlanFor('3h')).toMatchObject({ multiplier: 1, timespan: 'day' })
    expect(massivePlanFor(undefined)).toMatchObject({ multiplier: 1, timespan: 'day' })
  })
})

describe('massivePollMs', () => {
  it('polls intraday faster than daily and coarser', () => {
    expect(massivePollMs('1m')).toBe(15_000)
    expect(massivePollMs('1d')).toBe(60_000)
  })
})

describe('mapMassiveBars', () => {
  it('maps epoch-ms aggregate bars to unix-second candles, sorted ascending', () => {
    const candles = mapMassiveBars([
      { t: 2_000_000_000_000, o: 2, h: 2, l: 2, c: 2, v: 1 },
      { t: 1_000_000_000_000, o: 1, h: 1, l: 1, c: 1, v: 1 }
    ])
    expect(candles.map((c) => c.time)).toEqual([1_000_000_000, 2_000_000_000])
    expect(mapMassiveBars(undefined)).toEqual([])
  })

  it('drops rows with a missing timestamp or non-finite price', () => {
    const candles = mapMassiveBars([
      { t: 1_700_000_000_000, o: 100, h: 110, l: 90, c: 105, v: 42 },
      { o: 1, h: 2, l: 0, c: 1, v: 1 } // no timestamp
    ])
    expect(candles).toHaveLength(1)
  })
})

describe('massiveCheckError', () => {
  it('throws the embedded error on an ERROR / NOT_AUTHORIZED body', () => {
    expect(() => massiveCheckError({ status: 'ERROR', error: 'Unknown API Key' })).toThrow('Unknown API Key')
    expect(() => massiveCheckError({ status: 'NOT_AUTHORIZED', message: 'plan required' })).toThrow('plan required')
  })

  it('passes OK / DELAYED bodies through', () => {
    expect(() => massiveCheckError({ status: 'OK', results: [] })).not.toThrow()
    expect(() => massiveCheckError({ status: 'DELAYED' })).not.toThrow()
  })
})
