// @vitest-environment node
//
// Pure-logic tests for the browser-safe TradeStation mappers in
// app/connectors/providers/tradestation.ts: symbol normalization, the interval ->
// { interval, unit } map, poll cadence, order-request building, order-result
// mapping and the bar zip. No Nuxt environment needed — the `~` alias resolves via
// vitest.config.ts. Anything that needs the network / a token lives in the proxy
// and is not exercised here.

import { describe, it, expect } from 'vitest'
import {
  tradestationSymbol,
  tradestationBarUnit,
  tradestationPollMs,
  mapTradeStationBars,
  tradestationOrderRequest,
  mapTradeStationOrder
} from '~/connections/providers/tradestation'

describe('tradestationSymbol', () => {
  it('uppercases and trims, keeping the symbol whole', () => {
    expect(tradestationSymbol('  msft ')).toBe('MSFT')
    expect(tradestationSymbol('@es')).toBe('@ES')
    expect(tradestationSymbol('msft 240119c400')).toBe('MSFT 240119C400')
  })

  it('defaults empty input to MSFT', () => {
    expect(tradestationSymbol('')).toBe('MSFT')
  })
})

describe('tradestationBarUnit', () => {
  it('maps intraday intervals to a numeric interval + Minute unit', () => {
    expect(tradestationBarUnit('1m')).toEqual({ interval: '1', unit: 'Minute' })
    expect(tradestationBarUnit('1h')).toEqual({ interval: '60', unit: 'Minute' })
    expect(tradestationBarUnit('4h')).toEqual({ interval: '240', unit: 'Minute' })
  })

  it('maps day/week/month to interval 1 with the right unit', () => {
    expect(tradestationBarUnit('1d')).toEqual({ interval: '1', unit: 'Daily' })
    expect(tradestationBarUnit('1w')).toEqual({ interval: '1', unit: 'Weekly' })
    expect(tradestationBarUnit('1M')).toEqual({ interval: '1', unit: 'Monthly' })
  })

  it('falls back to 1h (60 Minute) for unmapped or missing input', () => {
    expect(tradestationBarUnit('3h')).toEqual({ interval: '60', unit: 'Minute' })
    expect(tradestationBarUnit(undefined)).toEqual({ interval: '60', unit: 'Minute' })
  })
})

describe('tradestationPollMs', () => {
  it('polls intraday faster than higher timeframes', () => {
    expect(tradestationPollMs('1m')).toBe(3000)
    expect(tradestationPollMs('15m')).toBe(10_000)
    expect(tradestationPollMs('1h')).toBe(20_000)
    expect(tradestationPollMs('1d')).toBe(30_000)
  })
})

describe('mapTradeStationBars', () => {
  it('maps ISO TimeStamps to unix seconds and parses string OHLC', () => {
    const candles = mapTradeStationBars([
      { TimeStamp: '2023-11-14T20:00:00Z', Open: '100', High: '110', Low: '90', Close: '105', TotalVolume: '42' }
    ])
    expect(candles).toEqual([
      { time: Math.floor(Date.parse('2023-11-14T20:00:00Z') / 1000), open: 100, high: 110, low: 90, close: 105, volume: 42 }
    ])
  })

  it('drops rows with a non-finite field and tolerates undefined', () => {
    const candles = mapTradeStationBars([
      { TimeStamp: '2023-11-14T20:00:00Z', Open: '100', High: '110', Low: '90', Close: '105', TotalVolume: '42' },
      { TimeStamp: 'not-a-date', Open: '1', High: '2', Low: '0', Close: '1' }
    ])
    expect(candles).toHaveLength(1)
    expect(mapTradeStationBars(undefined)).toEqual([])
  })
})

describe('tradestationOrderRequest', () => {
  it('builds a BUY market order with absolute string quantity + Intelligent route', () => {
    expect(tradestationOrderRequest({ symbol: 'msft', units: 10 }, 'ACC1')).toEqual({
      AccountID: 'ACC1',
      Symbol: 'MSFT',
      Quantity: '10',
      OrderType: 'Market',
      TradeAction: 'BUY',
      TimeInForce: { Duration: 'DAY' },
      Route: 'Intelligent'
    })
  })

  it('builds a SELL limit order with LimitPrice and mapped duration', () => {
    expect(tradestationOrderRequest({ symbol: 'aapl', units: -5, type: 'limit', price: 200, tif: 'IOC' }, 'ACC1')).toEqual({
      AccountID: 'ACC1',
      Symbol: 'AAPL',
      Quantity: '5',
      OrderType: 'Limit',
      TradeAction: 'SELL',
      TimeInForce: { Duration: 'IOC' },
      Route: 'Intelligent',
      LimitPrice: '200'
    })
  })

  it('rejects zero units and a priceless limit order', () => {
    expect(() => tradestationOrderRequest({ symbol: 'MSFT', units: 0 }, 'ACC1')).toThrow(/non-zero/)
    expect(() => tradestationOrderRequest({ symbol: 'MSFT', units: 1, type: 'limit' }, 'ACC1')).toThrow(/price/)
  })
})

describe('mapTradeStationOrder', () => {
  it('maps an accepted order to pending with its OrderID + signed units', () => {
    expect(mapTradeStationOrder({ Orders: [{ OrderID: '123', Message: 'Sent' }] }, 'MSFT', 10)).toEqual({
      provider: 'tradestation',
      status: 'pending',
      orderId: '123',
      instrument: 'MSFT',
      units: 10
    })
  })

  it('maps an order-level error to rejected with the message', () => {
    const r = mapTradeStationOrder({ Orders: [{ Error: 'BadRequest', Message: 'Insufficient buying power' }] }, 'MSFT', 10)
    expect(r.status).toBe('rejected')
    expect(r.reason).toBe('Insufficient buying power')
    expect(r.orderId).toBeUndefined()
  })

  it('falls back to a top-level Errors[] message, then a default', () => {
    expect(mapTradeStationOrder({ Errors: [{ Message: 'Account closed' }] }, 'MSFT', -5).reason).toBe('Account closed')
    expect(mapTradeStationOrder({}, 'MSFT', -5)).toEqual({
      provider: 'tradestation',
      status: 'rejected',
      instrument: 'MSFT',
      units: -5,
      reason: 'Order rejected'
    })
  })
})
