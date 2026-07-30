// @vitest-environment node
//
// Pure-logic tests for the browser-safe tastytrade mappers in
// app/connections/providers/tastytrade.ts: symbol normalization, the
// position-aware action picker, order-body building, order-result mapping and
// position mapping (quantity-direction → signed units). Session minting lives
// in the proxy and is not exercised here.

import { describe, it, expect } from 'vitest'
import {
  tastytradeSymbol,
  tastytradeAction,
  tastytradeOrderBody,
  mapTastytradeOrder,
  mapTastytradePosition
} from '~/connections/providers/tastytrade'

describe('tastytradeSymbol', () => {
  it('uppercases and trims, defaulting empty input to AAPL', () => {
    expect(tastytradeSymbol('  spy ')).toBe('SPY')
    expect(tastytradeSymbol('')).toBe('AAPL')
  })
})

describe('tastytradeAction', () => {
  it('opens when nothing (or the same direction) is held', () => {
    expect(tastytradeAction(10, 0)).toBe('Buy to Open')
    expect(tastytradeAction(10, 5)).toBe('Buy to Open')
    expect(tastytradeAction(-10, 0)).toBe('Sell to Open')
    expect(tastytradeAction(-10, -5)).toBe('Sell to Open')
  })

  it('closes when trading against the held direction', () => {
    expect(tastytradeAction(10, -5)).toBe('Buy to Close')
    expect(tastytradeAction(-10, 5)).toBe('Sell to Close')
  })
})

describe('tastytradeOrderBody', () => {
  it('builds a Day market equity order with a single leg', () => {
    expect(tastytradeOrderBody({ symbol: 'msft', units: 10 }, 'Buy to Open')).toEqual({
      'time-in-force': 'Day',
      'order-type': 'Market',
      legs: [{ 'instrument-type': 'Equity', symbol: 'MSFT', quantity: 10, action: 'Buy to Open' }]
    })
  })

  it('builds a limit order with string price and the right price-effect per side', () => {
    const buy = tastytradeOrderBody({ symbol: 'aapl', units: 5, type: 'limit', price: 200 }, 'Buy to Open')
    expect(buy.price).toBe('200')
    expect(buy['price-effect']).toBe('Debit')
    const sell = tastytradeOrderBody({ symbol: 'aapl', units: -5, type: 'limit', price: 200 }, 'Sell to Close')
    expect(sell['price-effect']).toBe('Credit')
  })

  it('rejects zero units and a priceless limit order', () => {
    expect(() => tastytradeOrderBody({ symbol: 'MSFT', units: 0 }, 'Buy to Open')).toThrow(/non-zero/)
    expect(() => tastytradeOrderBody({ symbol: 'MSFT', units: 1, type: 'limit' }, 'Buy to Open')).toThrow(/price/)
  })
})

describe('mapTastytradeOrder', () => {
  it('maps a routed order to pending with its id', () => {
    expect(mapTastytradeOrder({ data: { order: { id: 123, status: 'Routed' } } }, 'MSFT', 10)).toEqual({
      provider: 'tastytrade',
      status: 'pending',
      orderId: '123',
      instrument: 'MSFT',
      units: 10
    })
  })

  it('maps terminal venue statuses through', () => {
    expect(mapTastytradeOrder({ data: { order: { id: 1, status: 'Filled' } } }, 'M', 1).status).toBe('filled')
    expect(mapTastytradeOrder({ data: { order: { id: 1, status: 'Cancelled' } } }, 'M', 1).status).toBe('cancelled')
    expect(mapTastytradeOrder({ data: { order: { id: 1, status: 'Rejected' } } }, 'M', 1).status).toBe('rejected')
  })

  it('maps an id-less response to rejected with the venue message', () => {
    const r = mapTastytradeOrder({ error: { message: 'insufficient buying power' } }, 'MSFT', 10)
    expect(r.status).toBe('rejected')
    expect(r.reason).toBe('insufficient buying power')
  })
})

describe('mapTastytradePosition', () => {
  it('signs units from quantity-direction and marks P/L against close-price', () => {
    expect(
      mapTastytradePosition({
        symbol: 'MSFT',
        quantity: 10,
        'quantity-direction': 'Long',
        'average-open-price': 100,
        'close-price': 110,
        multiplier: 1,
        'realized-day-gain': 5
      })
    ).toEqual({
      provider: 'tastytrade',
      symbol: 'MSFT',
      units: 10,
      side: 'long',
      averagePrice: 100,
      unrealizedPL: 100, // (110 - 100) * 10
      realizedPL: 5,
      marginUsed: 0
    })
  })

  it('maps a short: negative units and inverted P/L', () => {
    const p = mapTastytradePosition({
      symbol: 'TSLA',
      quantity: 5,
      'quantity-direction': 'Short',
      'average-open-price': 100,
      'close-price': 90
    })
    expect(p.units).toBe(-5)
    expect(p.side).toBe('short')
    expect(p.unrealizedPL).toBe(50) // price dropped 10 on a 5-lot short
  })

  it('maps Zero direction to flat and tolerates missing fields', () => {
    const p = mapTastytradePosition({ symbol: 'X', quantity: 0, 'quantity-direction': 'Zero' })
    expect(p.side).toBe('flat')
    expect(p.unrealizedPL).toBe(0)
  })
})
