// @vitest-environment node
//
// Pure-logic tests for the Curve Finance connector's browser-safe mappers in
// app/connections/providers/curve-finance.ts: the token/pool symbol parse, the
// interval -> aggregation maps, and the OHLC / price-point -> Candle mappings.
// The keyless prices.curve.finance transport is integration-only and not here.

import { describe, it, expect } from 'vitest'
import {
  CURVE_INTERVALS,
  curvePoolAgg,
  curveTokenInterval,
  curveIntervalSeconds,
  curvePollMs,
  parseCurveSymbol,
  mapCurveOhlc,
  curvePricePointToCandle
} from '~/connections/providers/curve-finance'

const DAI = '0x6B175474E89094C44Da98b954EedeAC495271d0F'
const POOL = '0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7'
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'

describe('parseCurveSymbol', () => {
  it('reads a single address as a token on ethereum (lower-cased)', () => {
    expect(parseCurveSymbol(DAI)).toEqual({ chain: 'ethereum', token: DAI.toLowerCase() })
  })

  it('reads a chain prefix', () => {
    expect(parseCurveSymbol(`arbitrum:${DAI}`)).toEqual({ chain: 'arbitrum', token: DAI.toLowerCase() })
  })

  it('reads pool:main/ref (mixing : and / separators) as a pool pair', () => {
    const expected = {
      chain: 'ethereum',
      pool: POOL.toLowerCase(),
      mainToken: DAI.toLowerCase(),
      referenceToken: USDC.toLowerCase()
    }
    expect(parseCurveSymbol(`${POOL}:${DAI}/${USDC}`)).toEqual(expected)
    expect(parseCurveSymbol(`ethereum:${POOL}:${DAI}:${USDC}`)).toEqual(expected)
  })

  it('rejects empty input, non-addresses, and a two-address form', () => {
    expect(() => parseCurveSymbol('')).toThrow(/token address|pool pair/i)
    expect(() => parseCurveSymbol('DAI')).toThrow(/0x/)
    expect(() => parseCurveSymbol(`${POOL}:${DAI}`)).toThrow(/0xPOOL:0xMAIN\/0xREF/)
  })
})

describe('interval maps', () => {
  it('maps intervals to agg_number x agg_units for pool OHLC', () => {
    expect(curvePoolAgg('1m')).toEqual({ n: 1, units: 'minute' })
    expect(curvePoolAgg('30m')).toEqual({ n: 30, units: 'minute' })
    expect(curvePoolAgg('4h')).toEqual({ n: 4, units: 'hour' })
    expect(curvePoolAgg('1w')).toEqual({ n: 7, units: 'day' })
    expect(curvePoolAgg(undefined)).toEqual({ n: 1, units: 'hour' })
  })

  it('snaps token-history intervals to the unit (no multiplier upstream)', () => {
    expect(curveTokenInterval('5m')).toBe('minute')
    expect(curveTokenInterval('4h')).toBe('hour')
    expect(curveTokenInterval('1w')).toBe('day')
  })

  it('sizes seconds and poll cadence off the aggregation', () => {
    expect(curveIntervalSeconds('5m')).toBe(300)
    expect(curveIntervalSeconds('1w')).toBe(604_800)
    expect(curvePollMs('1m')).toBe(15_000)
    expect(curvePollMs('1h')).toBe(30_000)
  })

  it('advertises exactly the mapped interval set', () => {
    expect(CURVE_INTERVALS).toEqual(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'])
  })
})

describe('mapCurveOhlc', () => {
  it('maps rows to volume-0 candles sorted ascending, dropping malformed ones', () => {
    const candles = mapCurveOhlc([
      { time: 1_785_020_400, open: 1, high: 1.1, low: 0.9, close: 1.05 },
      { time: 1_785_016_800, open: 0.9, high: 1, low: 0.9, close: 1 },
      { open: 1, high: 1, low: 1, close: 1 }, // no time
      { time: 1_785_024_000, open: Number.NaN, high: 1, low: 1, close: 1 } // bad open
    ])
    expect(candles.map((c) => c.time)).toEqual([1_785_016_800, 1_785_020_400])
    expect(candles[0]).toEqual({ time: 1_785_016_800, open: 0.9, high: 1, low: 0.9, close: 1, volume: 0 })
    expect(mapCurveOhlc(undefined)).toEqual([])
  })
})

describe('curvePricePointToCandle', () => {
  it('treats naive-UTC timestamps as UTC and flattens the price', () => {
    const c = curvePricePointToCandle({ price: 1.0002, timestamp: '2026-07-26T00:00:00' })
    expect(c).toEqual({ time: 1_785_024_000, open: 1.0002, high: 1.0002, low: 1.0002, close: 1.0002, volume: 0 })
  })

  it('respects an explicit zone suffix and rejects unusable points', () => {
    expect(curvePricePointToCandle({ price: 1, timestamp: '2026-07-26T00:00:00Z' })?.time).toBe(1_785_024_000)
    expect(curvePricePointToCandle({ price: 1 })).toBeNull()
    expect(curvePricePointToCandle({ timestamp: '2026-07-26T00:00:00' })).toBeNull()
    expect(curvePricePointToCandle({ price: 1, timestamp: 'garbage' })).toBeNull()
  })
})
