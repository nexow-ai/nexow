// @vitest-environment node
//
// Pure-logic tests for the Jupiter connector's browser-safe mappers in
// app/connections/providers/jupiter.ts: interval -> datapi token, symbol -> mint
// resolution, poll cadence, and the chart-bar -> Candle mapping. The network
// paths (lite-api / datapi, both keyless + CORS-open) are integration-only and
// not exercised here.

import { describe, it, expect } from 'vitest'
import {
  JUPITER_INTERVALS,
  jupiterChartInterval,
  jupiterIntervalSeconds,
  jupiterPollMs,
  jupiterMint,
  mapJupiterCandles
} from '~/connections/providers/jupiter'
import { WSOL_MINT } from '~/connections/providers/phantom'

describe('jupiterChartInterval', () => {
  it('maps every advertised interval to a datapi token', () => {
    expect(jupiterChartInterval('1m')).toBe('1_MINUTE')
    expect(jupiterChartInterval('30m')).toBe('30_MINUTE')
    expect(jupiterChartInterval('1h')).toBe('1_HOUR')
    expect(jupiterChartInterval('8h')).toBe('8_HOUR')
    expect(jupiterChartInterval('1d')).toBe('1_DAY')
    expect(jupiterChartInterval('1M')).toBe('1_MONTH')
  })

  it('defaults unknown / missing intervals to 1_HOUR', () => {
    expect(jupiterChartInterval('3h')).toBe('1_HOUR')
    expect(jupiterChartInterval(undefined)).toBe('1_HOUR')
  })

  it('advertises exactly the datapi-verified interval set', () => {
    expect(JUPITER_INTERVALS).toEqual(['1m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '1d', '1w', '1M'])
  })
})

describe('jupiterIntervalSeconds / jupiterPollMs', () => {
  it('sizes buckets by unit', () => {
    expect(jupiterIntervalSeconds('1m')).toBe(60)
    expect(jupiterIntervalSeconds('4h')).toBe(14_400)
    expect(jupiterIntervalSeconds('1w')).toBe(604_800)
  })

  it('polls intraday faster than hour-and-up', () => {
    expect(jupiterPollMs('1m')).toBe(15_000)
    expect(jupiterPollMs('30m')).toBe(15_000)
    expect(jupiterPollMs('1h')).toBe(30_000)
    expect(jupiterPollMs('1d')).toBe(30_000)
  })
})

describe('jupiterMint', () => {
  it('maps SOL / wSOL aliases to the wrapped-SOL mint', () => {
    expect(jupiterMint('SOL')).toBe(WSOL_MINT)
    expect(jupiterMint('sol')).toBe(WSOL_MINT)
    expect(jupiterMint('wsol')).toBe(WSOL_MINT)
  })

  it('passes valid base58 mints through unchanged (case preserved)', () => {
    const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    expect(jupiterMint(usdc)).toBe(usdc)
  })

  it('rejects empty and non-base58 input with guidance', () => {
    expect(() => jupiterMint('')).toThrow(/mint address/i)
    expect(() => jupiterMint('0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2')).toThrow(/base58/i)
  })
})

describe('mapJupiterCandles', () => {
  it('reads unix-second bars with volume and sorts ascending', () => {
    const candles = mapJupiterCandles([
      { time: 1_785_190_000, open: 2, high: 2.5, low: 1.5, close: 2.2, volume: 10 },
      { time: 1_785_180_000, open: 1, high: 1.2, low: 0.9, close: 1.1, volume: 5 }
    ])
    expect(candles.map((c) => c.time)).toEqual([1_785_180_000, 1_785_190_000])
    expect(candles[1]).toEqual({ time: 1_785_190_000, open: 2, high: 2.5, low: 1.5, close: 2.2, volume: 10 })
  })

  it('drops malformed rows and tolerates undefined input', () => {
    expect(mapJupiterCandles(undefined)).toEqual([])
    const candles = mapJupiterCandles([
      { time: 1_785_180_000, open: 1, high: 1, low: 1, close: 1 },
      { open: 1, high: 1, low: 1, close: 1 }, // no time
      { time: 1_785_190_000, open: Number.NaN, high: 1, low: 1, close: 1 } // bad open
    ])
    expect(candles).toHaveLength(1)
    expect(candles[0]?.volume).toBe(0)
  })
})
