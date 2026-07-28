// @vitest-environment node
//
// Pure-logic tests for the PancakeSwap connector's browser-safe mappers in
// app/connections/providers/pancakeswap.ts: the [chain:]0xTOKEN[@protocol]
// symbol parse, interval -> chart period, poll cadence, and the explorer
// bucket -> Candle mapping. The keyless explorer transport is integration-only.

import { describe, it, expect } from 'vitest'
import {
  PANCAKESWAP_INTERVALS,
  PANCAKESWAP_PROTOCOLS,
  pancakeswapPeriod,
  pancakeswapPollMs,
  parsePancakeswapSymbol,
  mapPancakeswapBuckets
} from '~/connections/providers/pancakeswap'

const CAKE = '0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82'

describe('parsePancakeswapSymbol', () => {
  it('defaults to bsc + v3 and lower-cases the address', () => {
    expect(parsePancakeswapSymbol(CAKE)).toEqual({ chain: 'bsc', address: CAKE.toLowerCase(), protocol: 'v3' })
  })

  it('reads chain prefix and protocol suffix', () => {
    expect(parsePancakeswapSymbol(`ethereum:${CAKE}@v2`)).toEqual({
      chain: 'ethereum',
      address: CAKE.toLowerCase(),
      protocol: 'v2'
    })
    expect(parsePancakeswapSymbol(`${CAKE}@infinityCl`).protocol).toBe('infinityCl')
  })

  it('rejects unknown protocols with the full list, and non-addresses', () => {
    expect(() => parsePancakeswapSymbol(`${CAKE}@v9`)).toThrow(new RegExp(PANCAKESWAP_PROTOCOLS.join(', ')))
    expect(() => parsePancakeswapSymbol('CAKE')).toThrow(/0x/)
    expect(() => parsePancakeswapSymbol('')).toThrow(/token address/i)
  })
})

describe('pancakeswapPeriod', () => {
  it('selects the period whose endpoint bucket best fits the interval', () => {
    expect(pancakeswapPeriod('1m')).toBe('1H')
    expect(pancakeswapPeriod('5m')).toBe('1D')
    expect(pancakeswapPeriod('30m')).toBe('1D')
    expect(pancakeswapPeriod('1h')).toBe('1W')
    expect(pancakeswapPeriod('4h')).toBe('1M')
    expect(pancakeswapPeriod('1d')).toBe('1Y')
  })

  it('defaults unknown / missing intervals to 1W (1h buckets)', () => {
    expect(pancakeswapPeriod('3h')).toBe('1W')
    expect(pancakeswapPeriod(undefined)).toBe('1W')
  })

  it('advertises exactly the mapped interval set', () => {
    expect(PANCAKESWAP_INTERVALS).toEqual(['1m', '5m', '15m', '30m', '1h', '4h', '1d'])
  })
})

describe('pancakeswapPollMs', () => {
  it('polls intraday periods faster', () => {
    expect(pancakeswapPollMs('1m')).toBe(15_000)
    expect(pancakeswapPollMs('5m')).toBe(15_000)
    expect(pancakeswapPollMs('1h')).toBe(30_000)
    expect(pancakeswapPollMs('1d')).toBe(30_000)
  })
})

describe('mapPancakeswapBuckets', () => {
  it('parses ISO buckets to unix seconds and string prices to numbers', () => {
    const candles = mapPancakeswapBuckets([
      { bucket: '2026-07-28T00:00:00.000Z', open: '1.1', high: '1.3', low: '1.0', close: '1.2' }
    ])
    expect(candles).toEqual([{ time: 1_785_196_800, open: 1.1, high: 1.3, low: 1, close: 1.2, volume: 0 }])
  })

  it('sorts ascending and drops malformed rows', () => {
    const candles = mapPancakeswapBuckets([
      { bucket: '2026-07-28T01:00:00.000Z', open: '2', high: '2', low: '2', close: '2' },
      { bucket: '2026-07-28T00:00:00.000Z', open: '1', high: '1', low: '1', close: '1' },
      { open: '1', high: '1', low: '1', close: '1' }, // no bucket
      { bucket: 'not-a-date', open: '1', high: '1', low: '1', close: '1' },
      { bucket: '2026-07-28T02:00:00.000Z', open: 'x', high: '1', low: '1', close: '1' } // bad open
    ])
    expect(candles.map((c) => c.open)).toEqual([1, 2])
    expect(mapPancakeswapBuckets(undefined)).toEqual([])
  })
})
