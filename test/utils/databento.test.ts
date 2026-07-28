// @vitest-environment node
//
// Pure-logic tests for the browser-safe Databento helpers in
// app/connections/providers/databento.ts: the interval -> ohlcv schema plan,
// poll cadence, the DATASET:SYMBOL addressing split, the JSON-lines parsing, the
// 1e-9 fixed-precision price decode, and the record -> Candle mapping. No Nuxt
// environment needed — the `~` alias resolves via vitest.config.ts. Anything
// that needs the network / a key lives in the proxy and is not exercised here.

import { describe, it, expect } from 'vitest'
import {
  databentoPlanFor,
  databentoPollMs,
  databentoSymbolFor,
  parseDatabentoJsonl,
  databentoPx,
  mapDatabentoBars
} from '~/connections/providers/databento'

describe('databentoPlanFor', () => {
  it('maps supported intervals to ohlcv schemas', () => {
    expect(databentoPlanFor('1m').schema).toBe('ohlcv-1m')
    expect(databentoPlanFor('1h').schema).toBe('ohlcv-1h')
    expect(databentoPlanFor('1d').schema).toBe('ohlcv-1d')
  })

  it('falls back to 1d for unsupported or missing input', () => {
    expect(databentoPlanFor('5m').schema).toBe('ohlcv-1d')
    expect(databentoPlanFor(undefined).schema).toBe('ohlcv-1d')
  })
})

describe('databentoPollMs', () => {
  it('polls intraday faster than daily', () => {
    expect(databentoPollMs('1m')).toBe(30_000)
    expect(databentoPollMs('1h')).toBe(30_000)
    expect(databentoPollMs('1d')).toBe(60_000)
  })
})

describe('databentoSymbolFor', () => {
  it('defaults a bare symbol to the XNAS.ITCH dataset', () => {
    expect(databentoSymbolFor('AAPL')).toEqual({ dataset: 'XNAS.ITCH', symbol: 'AAPL' })
    expect(databentoSymbolFor(' msft ')).toEqual({ dataset: 'XNAS.ITCH', symbol: 'MSFT' })
  })

  it('splits DATASET:SYMBOL addressing on the first colon', () => {
    expect(databentoSymbolFor('GLBX.MDP3:ESZ6')).toEqual({ dataset: 'GLBX.MDP3', symbol: 'ESZ6' })
    expect(databentoSymbolFor('dbeq.basic:tsla')).toEqual({ dataset: 'DBEQ.BASIC', symbol: 'TSLA' })
  })
})

describe('parseDatabentoJsonl', () => {
  it('parses one record per line and skips blank/torn lines', () => {
    const records = parseDatabentoJsonl('{"a":1}\n\n{"b":2}\n{"torn":')
    expect(records).toEqual([{ a: 1 }, { b: 2 }])
    expect(parseDatabentoJsonl('')).toEqual([])
  })
})

describe('databentoPx', () => {
  it('decodes 1e-9-scaled int64 strings', () => {
    expect(databentoPx('2408000000000')).toBeCloseTo(2408, 9)
    expect(databentoPx(1_500_000_000)).toBeCloseTo(1.5, 9)
  })

  it('treats the INT64_MAX sentinel and garbage as undefined', () => {
    expect(databentoPx('9223372036854775807')).toBeUndefined()
    expect(databentoPx(undefined)).toBeUndefined()
    expect(databentoPx(null)).toBeUndefined()
    expect(databentoPx('nope')).toBeUndefined()
  })
})

describe('mapDatabentoBars', () => {
  it('floors nanosecond ts_event to unix seconds and decodes prices', () => {
    const candles = mapDatabentoBars([
      {
        hd: { ts_event: '1700000000000000000' },
        open: '100000000000',
        high: '110000000000',
        low: '90000000000',
        close: '105000000000',
        volume: '42'
      }
    ])
    expect(candles).toEqual([{ time: 1_700_000_000, open: 100, high: 110, low: 90, close: 105, volume: 42 }])
  })

  it('sorts ascending by time and drops undecodable rows', () => {
    const candles = mapDatabentoBars([
      { hd: { ts_event: '2000000000000000000' }, open: '2000000000', high: '2000000000', low: '2000000000', close: '2000000000', volume: 1 },
      { hd: { ts_event: '1000000000000000000' }, open: '1000000000', high: '1000000000', low: '1000000000', close: '1000000000', volume: 1 },
      { open: '1000000000', high: '1000000000', low: '1000000000', close: '1000000000' }, // no header/ts
      { hd: { ts_event: '1500000000000000000' }, open: '9223372036854775807', high: '1000000000', low: '1000000000', close: '1000000000' } // sentinel open
    ])
    expect(candles.map((c) => c.time)).toEqual([1_000_000_000, 2_000_000_000])
    expect(mapDatabentoBars([])).toEqual([])
  })

  it('defaults a missing volume to 0', () => {
    const [c] = mapDatabentoBars([
      { hd: { ts_event: '1700000000000000000' }, open: '1000000000', high: '1000000000', low: '1000000000', close: '1000000000' }
    ])
    expect(c?.volume).toBe(0)
  })
})
