// @vitest-environment node
//
// Pure-logic tests for the Bybit helpers: host routing + V5 HMAC signing
// (server/utils/bybit.ts) and the browser-safe symbol/interval/candle/order
// mappers (app/connections/providers/bybit.ts). No Nuxt environment needed —
// the `~`/`~~` aliases resolve via vitest.config.ts. Anything that needs the
// network / a key lives in the proxy and is not exercised here.

import { describe, it, expect } from 'vitest'
import { bybitAuthPayload, bybitBaseUrl, bybitSign } from '~~/server/utils/bybit'
import {
  BYBIT_PUBLIC_REST_HOSTS,
  bybitSymbol,
  bybitCategoryForSymbol,
  bybitInterval,
  bybitKlineUrl,
  isBybitRestrictedStatus,
  mapBybitKlines,
  bybitOrderParams,
  mapBybitOrderResult,
  mapBybitPosition
} from '~/connections/providers/bybit'

describe('bybit server helpers', () => {
  it('routes base URLs by environment (demo trading is its own host)', () => {
    expect(bybitBaseUrl('practice')).toBe('https://api-demo.bybit.com')
    expect(bybitBaseUrl('demo')).toBe('https://api-demo.bybit.com')
    expect(bybitBaseUrl('live')).toBe('https://api.bybit.com')
    expect(bybitBaseUrl(undefined)).toBe('https://api.bybit.com')
  })

  it('builds the auth payload as timestamp + apiKey + recvWindow + payload', () => {
    expect(bybitAuthPayload('1658384314791', 'XXXXXXXXXX', '5000', 'category=option')).toBe(
      '1658384314791XXXXXXXXXX5000category=option'
    )
  })

  it('HMAC-SHA256 hex-signs the auth payload', () => {
    const payload = bybitAuthPayload('1658384314791', 'XXXXXXXXXX', '5000', 'category=option&symbol=BTC-29JUL22-25000-C')
    expect(bybitSign(payload, 'SECRET')).toBe('127fcc9af2478ece79faf001bb923e88bffacd4cc6218287491a8e5fb8d6c432')
  })
})

describe('bybitSymbol / bybitCategoryForSymbol', () => {
  it('normalizes symbols to the concatenated uppercase form', () => {
    expect(bybitSymbol('btc/usdt')).toBe('BTCUSDT')
    expect(bybitSymbol('ETH-USDT')).toBe('ETHUSDT')
    expect(bybitSymbol('')).toBe('BTCUSDT')
  })

  it('routes USDC perpetuals (…PERP) to linear, everything else to spot', () => {
    expect(bybitCategoryForSymbol('BTCPERP')).toBe('linear')
    expect(bybitCategoryForSymbol('btc-perp')).toBe('linear')
    expect(bybitCategoryForSymbol('BTCUSDT')).toBe('spot')
  })
})

describe('bybit public kline URL / geo-block', () => {
  it('builds /v5/market/kline on the preferred host, and on a caller-picked backup', () => {
    expect(bybitKlineUrl('BTCUSDT', 'spot', '60', 50)).toBe(
      'https://api.bybit.com/v5/market/kline?category=spot&symbol=BTCUSDT&interval=60&limit=50'
    )
    expect(bybitKlineUrl('BTCUSDT', 'spot', '60', 50, BYBIT_PUBLIC_REST_HOSTS[1])).toBe(
      'https://api.bytick.com/v5/market/kline?category=spot&symbol=BTCUSDT&interval=60&limit=50'
    )
  })

  it('treats 403/451 as a restricted-location refusal (try the next host)', () => {
    expect(isBybitRestrictedStatus(403)).toBe(true)
    expect(isBybitRestrictedStatus(451)).toBe(true)
    expect(isBybitRestrictedStatus(429)).toBe(false)
    expect(isBybitRestrictedStatus(500)).toBe(false)
  })
})

describe('bybitInterval', () => {
  it('maps intervals to minute tokens plus D/W/M', () => {
    expect(bybitInterval('1m')).toBe('1')
    expect(bybitInterval('30m')).toBe('30')
    expect(bybitInterval('1h')).toBe('60')
    expect(bybitInterval('4h')).toBe('240')
    expect(bybitInterval('1d')).toBe('D')
    expect(bybitInterval('1w')).toBe('W')
  })

  it('falls back to 60 (1h) for unmapped intervals and missing input', () => {
    expect(bybitInterval('7h')).toBe('60')
    expect(bybitInterval(undefined)).toBe('60')
  })
})

describe('mapBybitKlines', () => {
  it('maps newest-first string rows to ascending candles (start ms -> seconds)', () => {
    const candles = mapBybitKlines([
      ['1700000060000', '101', '103', '100', '102', '6', '384'],
      ['1700000000000', '100', '102', '99', '101', '5', '505']
    ])
    expect(candles).toHaveLength(2)
    expect(candles[0]).toEqual({ time: 1_700_000_000, open: 100, high: 102, low: 99, close: 101, volume: 5 })
    expect(candles[1]!.time).toBe(1_700_000_060)
  })

  it('drops rows with a non-finite value and tolerates undefined', () => {
    expect(mapBybitKlines([['1700000000000', 'nope', '1', '1', '1', '0']])).toEqual([])
    expect(mapBybitKlines(undefined)).toEqual([])
  })
})

describe('bybitOrderParams', () => {
  it('builds a spot market order sized in the BASE coin (marketUnit)', () => {
    expect(bybitOrderParams({ symbol: 'btcusdt', units: 0.5 })).toEqual({
      category: 'spot',
      symbol: 'BTCUSDT',
      side: 'Buy',
      orderType: 'Market',
      qty: '0.5',
      marketUnit: 'baseCoin'
    })
  })

  it('builds a limit order with price + TIF (abs qty for a sell)', () => {
    expect(bybitOrderParams({ symbol: 'ETHUSDT', units: -2, type: 'limit', price: 3000, tif: 'IOC' })).toEqual({
      category: 'spot',
      symbol: 'ETHUSDT',
      side: 'Sell',
      orderType: 'Limit',
      qty: '2',
      price: '3000',
      timeInForce: 'IOC'
    })
    expect(bybitOrderParams({ symbol: 'ETHUSDT', units: 1, type: 'limit', price: 1 }).timeInForce).toBe('GTC')
  })

  it('rejects zero units and a priceless limit order', () => {
    expect(() => bybitOrderParams({ symbol: 'BTCUSDT', units: 0 })).toThrow(/non-zero/)
    expect(() => bybitOrderParams({ symbol: 'BTCUSDT', units: 1, type: 'limit' })).toThrow(/price/)
  })

  it('routes a PERP symbol to category linear, with no marketUnit (spot-only field)', () => {
    expect(bybitOrderParams({ symbol: 'BTCPERP', units: 0.5 })).toEqual({
      category: 'linear',
      symbol: 'BTCPERP',
      side: 'Buy',
      orderType: 'Market',
      qty: '0.5'
    })
  })

  it('carries category through to a linear limit order', () => {
    expect(bybitOrderParams({ symbol: 'btc-perp', units: -1, type: 'limit', price: 50000 })).toEqual({
      category: 'linear',
      symbol: 'BTCPERP',
      side: 'Sell',
      orderType: 'Limit',
      qty: '1',
      price: '50000',
      timeInForce: 'GTC'
    })
  })
})

describe('mapBybitOrderResult', () => {
  it('maps an ack to pending with the order id (units from the request)', () => {
    expect(mapBybitOrderResult({ orderId: 'abc' }, { symbol: 'btc-usdt', units: -1 })).toEqual({
      provider: 'bybit',
      status: 'pending',
      orderId: 'abc',
      instrument: 'BTCUSDT',
      units: -1
    })
    expect(mapBybitOrderResult(undefined, { symbol: 'BTCUSDT', units: 1 }).orderId).toBeUndefined()
  })
})

describe('mapBybitPosition', () => {
  it('signs the unsigned size by side', () => {
    const p = mapBybitPosition({
      symbol: 'BTCUSDT',
      side: 'Sell',
      size: '0.4',
      avgPrice: '60000',
      unrealisedPnl: '-12',
      curRealisedPnl: '3',
      positionIM: '240'
    })
    expect(p).toEqual({
      provider: 'bybit',
      symbol: 'BTCUSDT',
      units: -0.4,
      side: 'short',
      averagePrice: 60_000,
      unrealizedPL: -12,
      realizedPL: 3,
      marginUsed: 240
    })
    expect(mapBybitPosition({ symbol: 'X', side: 'Buy', size: '1' }).units).toBe(1)
  })

  it('maps a zero size to flat', () => {
    expect(mapBybitPosition({ symbol: 'X', side: 'None', size: '0' }).side).toBe('flat')
  })
})
