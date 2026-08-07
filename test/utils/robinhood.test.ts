// @vitest-environment node
//
// Pure-logic tests for the browser-safe Robinhood mappers in
// app/connections/providers/robinhood.ts: pair normalization, synth-candle
// interval buckets, quote-mid extraction, order-body building (crypto is
// fractional — no truncation), order-result mapping and holding → position
// mapping. Ed25519 signing lives server-side and is tested in
// test/server/robinhood.test.ts.

import { describe, it, expect } from 'vitest'
import {
  robinhoodPair,
  robinhoodIntervalSeconds,
  robinhoodPollMs,
  robinhoodQuoteMid,
  robinhoodOrderBody,
  mapRobinhoodOrder,
  mapRobinhoodHolding,
  ROBINHOOD_INTERVALS
} from '~/connections/providers/robinhood'

describe('robinhoodPair', () => {
  it('normalizes separators and bare codes to DASH-USD pairs', () => {
    expect(robinhoodPair('btc')).toBe('BTC-USD')
    expect(robinhoodPair('BTCUSD')).toBe('BTC-USD')
    expect(robinhoodPair('btc/usd')).toBe('BTC-USD')
    expect(robinhoodPair('btc_usd')).toBe('BTC-USD')
    expect(robinhoodPair('DOGE-USD')).toBe('DOGE-USD')
  })

  it('defaults empty input to BTC-USD', () => {
    expect(robinhoodPair('')).toBe('BTC-USD')
  })
})

describe('robinhoodIntervalSeconds / robinhoodPollMs', () => {
  it('buckets the synth intervals and falls back to 1h', () => {
    expect(robinhoodIntervalSeconds('1m')).toBe(60)
    expect(robinhoodIntervalSeconds('1d')).toBe(86_400)
    expect(robinhoodIntervalSeconds('3h')).toBe(3600)
    expect(ROBINHOOD_INTERVALS).toContain('1m')
  })

  it('polls small buckets faster', () => {
    expect(robinhoodPollMs('1m')).toBe(3000)
    expect(robinhoodPollMs('15m')).toBe(5000)
    expect(robinhoodPollMs('1d')).toBe(10_000)
  })
})

describe('robinhoodQuoteMid', () => {
  it('prefers the venue price, then the spread-inclusive bid/ask mid', () => {
    expect(robinhoodQuoteMid({ price: '100.5' })).toBe(100.5)
    expect(robinhoodQuoteMid({ bid_inclusive_of_sell_spread: 99, ask_inclusive_of_buy_spread: 101 })).toBe(100)
    expect(robinhoodQuoteMid({ bid_inclusive_of_sell_spread: '99' })).toBe(99)
  })

  it('returns undefined for an empty or missing quote', () => {
    expect(robinhoodQuoteMid(undefined)).toBeUndefined()
    expect(robinhoodQuoteMid({})).toBeUndefined()
  })
})

describe('robinhoodOrderBody', () => {
  it('builds a buy market order with a fractional asset quantity', () => {
    expect(robinhoodOrderBody({ symbol: 'btc', units: 0.005 }, 'fixed-uuid')).toEqual({
      client_order_id: 'fixed-uuid',
      symbol: 'BTC-USD',
      side: 'buy',
      type: 'market',
      market_order_config: { asset_quantity: 0.005 }
    })
  })

  it('builds a sell limit order with limit config and gtc', () => {
    const body = robinhoodOrderBody({ symbol: 'ETH-USD', units: -1.5, type: 'limit', price: 3000 }, 'fixed-uuid')
    expect(body.side).toBe('sell')
    expect(body.type).toBe('limit')
    expect(body.limit_order_config).toEqual({ asset_quantity: 1.5, limit_price: 3000, time_in_force: 'gtc' })
    expect(body.market_order_config).toBeUndefined()
  })

  it('generates a client_order_id when none is injected', () => {
    const body = robinhoodOrderBody({ symbol: 'BTC', units: 1 })
    expect(String(body.client_order_id)).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('rejects zero units and a priceless limit order', () => {
    expect(() => robinhoodOrderBody({ symbol: 'BTC', units: 0 })).toThrow(/non-zero/)
    expect(() => robinhoodOrderBody({ symbol: 'BTC', units: 1, type: 'limit' })).toThrow(/price/)
  })
})

describe('mapRobinhoodOrder', () => {
  it('maps open → pending and filled → filled with the average price', () => {
    expect(mapRobinhoodOrder({ id: 'o1', state: 'open' }, 'BTC-USD', 0.01)).toEqual({
      provider: 'robinhood',
      status: 'pending',
      orderId: 'o1',
      instrument: 'BTC-USD',
      units: 0.01,
      price: undefined
    })
    const filled = mapRobinhoodOrder({ id: 'o2', state: 'filled', average_price: '65000.1' }, 'BTC-USD', 0.01)
    expect(filled.status).toBe('filled')
    expect(filled.price).toBe(65000.1)
  })

  it('maps canceled/failed states and an id-less response to rejection shapes', () => {
    expect(mapRobinhoodOrder({ id: 'o3', state: 'canceled' }, 'BTC-USD', 1).status).toBe('cancelled')
    expect(mapRobinhoodOrder({ id: 'o4', state: 'failed' }, 'BTC-USD', 1).status).toBe('rejected')
    expect(mapRobinhoodOrder({}, 'BTC-USD', 1).status).toBe('rejected')
  })
})

describe('mapRobinhoodHolding', () => {
  it('maps a holding to a long-only position with honest zeroes', () => {
    expect(mapRobinhoodHolding({ asset_code: 'btc', total_quantity: '0.5' })).toEqual({
      provider: 'robinhood',
      symbol: 'BTC-USD',
      units: 0.5,
      side: 'long',
      averagePrice: 0,
      unrealizedPL: 0,
      realizedPL: 0,
      marginUsed: 0
    })
  })

  it('maps an empty holding to flat', () => {
    expect(mapRobinhoodHolding({ asset_code: 'ETH', total_quantity: 0 }).side).toBe('flat')
  })
})
