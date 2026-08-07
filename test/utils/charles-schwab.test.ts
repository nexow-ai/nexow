// @vitest-environment node
//
// Pure-logic tests for the browser-safe Charles Schwab mappers in
// app/connections/providers/charles-schwab.ts: symbol normalization, the
// interval -> pricehistory query map, poll cadence, candle mapping, order-body
// building, the Location-header order-id extraction and position mapping.
// Anything that needs the network / a token lives in the proxy and is not
// exercised here.

import { describe, it, expect } from 'vitest'
import {
  schwabSymbol,
  schwabHistoryQuery,
  schwabPollMs,
  mapSchwabCandles,
  schwabOrderBody,
  schwabOrderIdFromLocation,
  mapSchwabOrder,
  mapSchwabPosition
} from '~/connections/providers/charles-schwab'

describe('schwabSymbol', () => {
  it('uppercases and trims, defaulting empty input to AAPL', () => {
    expect(schwabSymbol('  msft ')).toBe('MSFT')
    expect(schwabSymbol('')).toBe('AAPL')
  })
})

describe('schwabHistoryQuery', () => {
  it('maps intraday intervals to periodType=day sized by bars-per-day', () => {
    expect(schwabHistoryQuery('5m', 78)).toEqual({ periodType: 'day', period: 1, frequencyType: 'minute', frequency: 5 })
    expect(schwabHistoryQuery('5m', 300)).toEqual({ periodType: 'day', period: 4, frequencyType: 'minute', frequency: 5 })
    expect(schwabHistoryQuery('1m', 300)).toEqual({ periodType: 'day', period: 1, frequencyType: 'minute', frequency: 1 })
  })

  it('clamps the intraday window to Schwab’s 10-day maximum', () => {
    expect(schwabHistoryQuery('30m', 100_000).period).toBe(10)
  })

  it('maps day-and-up intervals to the smallest legal year period that covers the limit', () => {
    expect(schwabHistoryQuery('1d', 300)).toEqual({ periodType: 'year', period: 2, frequencyType: 'daily', frequency: 1 })
    expect(schwabHistoryQuery('1w', 52)).toEqual({ periodType: 'year', period: 1, frequencyType: 'weekly', frequency: 1 })
    expect(schwabHistoryQuery('1M', 60)).toEqual({ periodType: 'year', period: 5, frequencyType: 'monthly', frequency: 1 })
  })

  it('caps at 20 years and falls back to daily for unmapped intervals', () => {
    expect(schwabHistoryQuery('1d', 100_000).period).toBe(20)
    expect(schwabHistoryQuery('3h', 10).frequencyType).toBe('daily')
    expect(schwabHistoryQuery(undefined, 10).frequencyType).toBe('daily')
  })
})

describe('schwabPollMs', () => {
  it('polls intraday faster than higher timeframes', () => {
    expect(schwabPollMs('1m')).toBe(5000)
    expect(schwabPollMs('15m')).toBe(15_000)
    expect(schwabPollMs('1d')).toBe(30_000)
  })
})

describe('mapSchwabCandles', () => {
  it('maps epoch-ms datetimes to unix seconds', () => {
    const candles = mapSchwabCandles([
      { datetime: 1_700_000_000_000, open: 100, high: 110, low: 90, close: 105, volume: 42 }
    ])
    expect(candles).toEqual([{ time: 1_700_000_000, open: 100, high: 110, low: 90, close: 105, volume: 42 }])
  })

  it('drops rows with a non-finite field and tolerates undefined', () => {
    expect(mapSchwabCandles([{ open: 1, high: 2, low: 0, close: 1 }])).toEqual([]) // no datetime
    expect(mapSchwabCandles(undefined)).toEqual([])
  })
})

describe('schwabOrderBody', () => {
  it('builds a single-leg BUY market equity order with Day duration', () => {
    expect(schwabOrderBody({ symbol: 'msft', units: 10 })).toEqual({
      orderType: 'MARKET',
      session: 'NORMAL',
      duration: 'DAY',
      orderStrategyType: 'SINGLE',
      orderLegCollection: [{ instruction: 'BUY', quantity: 10, instrument: { symbol: 'MSFT', assetType: 'EQUITY' } }]
    })
  })

  it('builds a SELL limit order with a string price and GTC duration', () => {
    const body = schwabOrderBody({ symbol: 'aapl', units: -5, type: 'limit', price: 200 })
    expect(body.orderType).toBe('LIMIT')
    expect(body.price).toBe('200')
    expect(body.duration).toBe('GOOD_TILL_CANCEL')
    expect(body.orderLegCollection).toEqual([
      { instruction: 'SELL', quantity: 5, instrument: { symbol: 'AAPL', assetType: 'EQUITY' } }
    ])
  })

  it('honours an explicit closing instruction (BUY_TO_COVER)', () => {
    const body = schwabOrderBody({ symbol: 'MSFT', units: 3 }, 'BUY_TO_COVER')
    expect((body.orderLegCollection as { instruction: string }[])[0]!.instruction).toBe('BUY_TO_COVER')
  })

  it('rejects zero units and a priceless limit order', () => {
    expect(() => schwabOrderBody({ symbol: 'MSFT', units: 0 })).toThrow(/non-zero/)
    expect(() => schwabOrderBody({ symbol: 'MSFT', units: 1, type: 'limit' })).toThrow(/price/)
  })
})

describe('schwabOrderIdFromLocation', () => {
  it('extracts the order id from the Location header URL', () => {
    expect(schwabOrderIdFromLocation('https://api.schwabapi.com/trader/v1/accounts/HASH/orders/456789')).toBe('456789')
  })

  it('returns undefined for a missing or empty location', () => {
    expect(schwabOrderIdFromLocation(undefined)).toBeUndefined()
    expect(schwabOrderIdFromLocation('')).toBeUndefined()
  })
})

describe('mapSchwabOrder', () => {
  it('maps a Location-bearing response to pending with the order id', () => {
    expect(mapSchwabOrder({ location: 'https://x/trader/v1/accounts/H/orders/42' }, 'MSFT', 10)).toEqual({
      provider: 'charles_schwab',
      status: 'pending',
      orderId: '42',
      instrument: 'MSFT',
      units: 10
    })
  })

  it('maps an id-less response to unknown', () => {
    expect(mapSchwabOrder({}, 'MSFT', -5).status).toBe('unknown')
  })
})

describe('mapSchwabPosition', () => {
  it('maps a long position, preferring Schwab’s own open P/L', () => {
    expect(
      mapSchwabPosition({
        longQuantity: 10,
        shortQuantity: 0,
        averagePrice: 100,
        marketValue: 1100,
        longOpenProfitLoss: 99,
        maintenanceRequirement: 330,
        instrument: { symbol: 'MSFT' }
      })
    ).toEqual({
      provider: 'charles_schwab',
      symbol: 'MSFT',
      units: 10,
      side: 'long',
      averagePrice: 100,
      unrealizedPL: 99,
      realizedPL: 0,
      marginUsed: 330
    })
  })

  it('computes short units and falls back to marketValue − cost for P/L', () => {
    const p = mapSchwabPosition({ shortQuantity: 10, averagePrice: 100, marketValue: -900, instrument: { symbol: 'TSLA' } })
    expect(p.units).toBe(-10)
    expect(p.side).toBe('short')
    // cost = 100 * -10 = -1000; PL = -900 - (-1000) = +100 (price dropped)
    expect(p.unrealizedPL).toBe(100)
  })

  it('maps a zero position to flat with zero P/L', () => {
    const p = mapSchwabPosition({ instrument: { symbol: 'X' } })
    expect(p.side).toBe('flat')
    expect(p.unrealizedPL).toBe(0)
  })
})
