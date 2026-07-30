// @vitest-environment node
//
// Pure-logic tests for the browser-safe Tradovate mappers in
// app/connections/providers/tradovate.ts: symbol normalization, order-body
// building (isAutomated invariant), order-result mapping (including
// HTTP-200-with-failureReason rejections), position mapping and the
// cash-snapshot → AccountSummary map. Token minting + deviceId derivation live
// server-side and are tested in test/server/tradovate.test.ts.

import { describe, it, expect } from 'vitest'
import {
  tradovateSymbol,
  tradovateOrderBody,
  mapTradovateOrder,
  mapTradovatePosition,
  mapTradovateAccount
} from '~/connections/providers/tradovate'

const ACCOUNT = { id: 12345, name: 'DEMO0001' }

describe('tradovateSymbol', () => {
  it('uppercases and trims, defaulting empty input to ESU5', () => {
    expect(tradovateSymbol('  mnqz5 ')).toBe('MNQZ5')
    expect(tradovateSymbol('')).toBe('ESU5')
  })
})

describe('tradovateOrderBody', () => {
  it('builds a Buy market order with accountSpec + accountId and isAutomated', () => {
    expect(tradovateOrderBody({ symbol: 'esu5', units: 2 }, ACCOUNT)).toEqual({
      accountSpec: 'DEMO0001',
      accountId: 12345,
      action: 'Buy',
      symbol: 'ESU5',
      orderQty: 2,
      orderType: 'Market',
      isAutomated: true
    })
  })

  it('builds a Sell limit order with a numeric price', () => {
    const body = tradovateOrderBody({ symbol: 'ESU5', units: -1, type: 'limit', price: 5432.25 }, ACCOUNT)
    expect(body.action).toBe('Sell')
    expect(body.orderType).toBe('Limit')
    expect(body.price).toBe(5432.25)
    expect(body.orderQty).toBe(1)
  })

  it('rejects zero units and a priceless limit order', () => {
    expect(() => tradovateOrderBody({ symbol: 'ESU5', units: 0 }, ACCOUNT)).toThrow(/non-zero/)
    expect(() => tradovateOrderBody({ symbol: 'ESU5', units: 1, type: 'limit' }, ACCOUNT)).toThrow(/price/)
  })
})

describe('mapTradovateOrder', () => {
  it('maps an accepted order to pending with its id', () => {
    expect(mapTradovateOrder({ orderId: 987 }, 'ESU5', 2)).toEqual({
      provider: 'tradovate',
      status: 'pending',
      orderId: '987',
      instrument: 'ESU5',
      units: 2
    })
  })

  it('maps a failureReason/failureText (HTTP 200 rejection) to rejected', () => {
    const r = mapTradovateOrder({ failureReason: 'MaxOrderQtyLimitReached', failureText: 'Too big' }, 'ESU5', 200)
    expect(r.status).toBe('rejected')
    expect(r.reason).toBe('Too big')
    expect(mapTradovateOrder({}, 'ESU5', 1).reason).toBe('Order rejected')
  })
})

describe('mapTradovatePosition', () => {
  it('maps signed netPos with the resolved contract name', () => {
    expect(mapTradovatePosition({ accountId: 1, contractId: 42, netPos: -3, netPrice: 5400.5 }, 'ESU5')).toEqual({
      provider: 'tradovate',
      symbol: 'ESU5',
      units: -3,
      side: 'short',
      averagePrice: 5400.5,
      unrealizedPL: 0,
      realizedPL: 0,
      marginUsed: 0
    })
  })

  it('maps a zero position to flat', () => {
    expect(mapTradovatePosition({ netPos: 0 }, 'X').side).toBe('flat')
  })
})

describe('mapTradovateAccount', () => {
  it('maps a cash snapshot, preferring netLiq for NAV', () => {
    const s = mapTradovateAccount(
      { id: 12345, name: 'DEMO0001', currencyName: 'USD' },
      { totalCashValue: 50_000, netLiq: 50_250, openPnL: 250, realizedPnL: 100, initialMargin: 1320 },
      2
    )
    expect(s).toEqual({
      provider: 'tradovate',
      accountId: '12345',
      currency: 'USD',
      balance: 50_000,
      nav: 50_250,
      unrealizedPL: 250,
      realizedPL: 100,
      marginUsed: 1320,
      marginAvailable: 48_930,
      openPositionCount: 2,
      openTradeCount: 2
    })
  })

  it('falls back to cash + openPnL when netLiq is absent, and USD currency', () => {
    const s = mapTradovateAccount({ id: 1 }, { totalCashValue: 100, openPnL: -10 }, 0)
    expect(s.nav).toBe(90)
    expect(s.currency).toBe('USD')
    expect(s.marginUsed).toBe(0)
  })
})
