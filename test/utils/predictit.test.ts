// @vitest-environment node
//
// Pure-logic tests for the PredictIt connector's mappers in
// app/connections/providers/predictit.ts: the market/contract symbol parse,
// contract picking, price fallback, and the flat-candle synthesis. The network
// path (via the open-HTTP proxy — PredictIt sends no CORS headers) is
// integration-only; the 60s courtesy cadence is pinned here so a refactor
// can't silently start hammering their API.

import { describe, it, expect } from 'vitest'
import {
  PREDICTIT_POLL_MS,
  PREDICTIT_INTERVALS,
  predictitIntervalSeconds,
  parsePredictitSymbol,
  pickPredictitContract,
  predictitContractPrice,
  predictitContractToCandle,
  predictit
} from '~/connections/providers/predictit'

describe('parsePredictitSymbol', () => {
  it('reads a bare numeric market id', () => {
    expect(parsePredictitSymbol('7589')).toEqual({ marketId: '7589', contract: undefined })
  })

  it('reads contract selectors after : or #', () => {
    expect(parsePredictitSymbol('7589:28361')).toEqual({ marketId: '7589', contract: '28361' })
    expect(parsePredictitSymbol('7589:Republican seats')).toEqual({ marketId: '7589', contract: 'Republican seats' })
    expect(parsePredictitSymbol('7589#1')).toEqual({ marketId: '7589', contract: '1' })
  })

  it('rejects empty and non-numeric market ids with guidance', () => {
    expect(() => parsePredictitSymbol('')).toThrow(/market id/i)
    expect(() => parsePredictitSymbol('house-2026')).toThrow(/numeric market id/i)
  })
})

describe('pickPredictitContract', () => {
  const contracts = [
    { id: 100, name: 'Democratic', shortName: 'Dem', lastTradePrice: 0.4 },
    { id: 200, name: 'Republican', shortName: 'GOP', lastTradePrice: 0.6 }
  ]

  it('defaults to the first contract', () => {
    expect(pickPredictitContract(contracts)).toBe(contracts[0])
  })

  it('matches numeric selectors by contract id first, then index', () => {
    expect(pickPredictitContract(contracts, '200')).toBe(contracts[1])
    expect(pickPredictitContract(contracts, '1')).toBe(contracts[1]) // no id 1 -> index 1
  })

  it('matches text selectors exactly then by substring, case-insensitively', () => {
    expect(pickPredictitContract(contracts, 'gop')).toBe(contracts[1])
    expect(pickPredictitContract(contracts, 'republic')).toBe(contracts[1])
  })

  it('lists the contract names when nothing matches, and rejects empty markets', () => {
    expect(() => pickPredictitContract(contracts, 'Green')).toThrow(/Dem, GOP/)
    expect(() => pickPredictitContract([], undefined)).toThrow(/no contracts/i)
  })
})

describe('predictitContractPrice', () => {
  it('prefers the last trade price', () => {
    expect(predictitContractPrice({ lastTradePrice: 0.42, bestBuyYesCost: 0.5, bestSellYesCost: 0.4 })).toBe(0.42)
  })

  it('falls back to the buy/sell midpoint, then either side, for untraded contracts', () => {
    expect(predictitContractPrice({ lastTradePrice: 0, bestBuyYesCost: 0.5, bestSellYesCost: 0.4 })).toBeCloseTo(0.45)
    expect(predictitContractPrice({ bestBuyYesCost: 0.5, bestSellYesCost: null })).toBe(0.5)
    expect(predictitContractPrice({})).toBeUndefined()
  })
})

describe('predictitContractToCandle', () => {
  it('flattens the price onto the interval bucket start', () => {
    // 12:34:56 UTC on a 1h bucket -> 12:00:00
    const c = predictitContractToCandle({ lastTradePrice: 0.61 }, 1_785_328_496, 3600)
    expect(c).toEqual({ time: 1_785_326_400, open: 0.61, high: 0.61, low: 0.61, close: 0.61, volume: 0 })
  })

  it('returns null when the contract quotes nothing', () => {
    expect(predictitContractToCandle({}, 1_785_328_496, 3600)).toBeNull()
  })

  it('sizes buckets from the advertised intervals', () => {
    expect(PREDICTIT_INTERVALS).toContain('1h')
    expect(predictitIntervalSeconds('5m')).toBe(300)
    expect(predictitIntervalSeconds(undefined)).toBe(3600)
  })
})

describe('predictit provider surface', () => {
  it('pins the 60-second courtesy poll cadence (PredictIt API terms)', () => {
    expect(PREDICTIT_POLL_MS).toBe(60_000)
  })

  it('refuses history with guidance instead of faking a series', () => {
    expect(() => predictit.fetchHistory({ symbol: '7589' }, null)).toThrow(/only current prices/i)
  })
})
