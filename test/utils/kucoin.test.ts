// @vitest-environment node
//
// Pure-logic tests for the KuCoin helpers: host + v2/v3 HMAC signing
// (server/utils/kucoin.ts) and the browser-safe symbol/type/candle/order
// mappers (app/connections/providers/kucoin.ts). No Nuxt environment needed —
// the `~`/`~~` aliases resolve via vitest.config.ts. Anything that needs the
// network / a key lives in the proxy and is not exercised here.

import { describe, it, expect } from 'vitest'
import { KUCOIN_BASE_URL, kucoinAuthMessage, kucoinPassphrase, kucoinSign } from '~~/server/utils/kucoin'
import {
  kucoinSymbol,
  kucoinType,
  kucoinPollMs,
  mapKucoinCandles,
  kucoinOrderParams,
  mapKucoinOrderResult
} from '~/connections/providers/kucoin'

describe('kucoin server helpers', () => {
  it('targets the public REST host', () => {
    expect(KUCOIN_BASE_URL).toBe('https://api.kucoin.com')
  })

  it('builds the auth message as timestamp + METHOD + endpoint + body', () => {
    expect(kucoinAuthMessage('1547015186532', 'get', '/api/v1/accounts')).toBe('1547015186532GET/api/v1/accounts')
    expect(kucoinAuthMessage('T', 'POST', '/api/v1/orders', '{"symbol":"BTC-USDT"}')).toBe(
      'TPOST/api/v1/orders{"symbol":"BTC-USDT"}'
    )
  })

  it('HMAC-SHA256 base64-signs the auth message', () => {
    expect(kucoinSign('1547015186532GET/api/v1/accounts', 'SECRET')).toBe('ycXMbVzPruD9H+jnNKnauap4kUFT16CVQpoJcigaFfw=')
  })

  it('signs the passphrase itself with the secret (API key v2/v3)', () => {
    expect(kucoinPassphrase('my-passphrase', 'SECRET')).toBe('sioiIQOO8sxHVMCFjaz/yV9ucjEdBHbkZ4hA5/hBb1I=')
  })
})

describe('kucoinSymbol', () => {
  it('splits concatenated symbols on a known quote and dashes other separators', () => {
    expect(kucoinSymbol('BTCUSDT')).toBe('BTC-USDT')
    expect(kucoinSymbol('btc/usdt')).toBe('BTC-USDT')
    expect(kucoinSymbol('eth_btc')).toBe('ETH-BTC')
  })

  it('passes dash-separated symbols through and defaults empty input', () => {
    expect(kucoinSymbol('sol-usdt')).toBe('SOL-USDT')
    expect(kucoinSymbol('')).toBe('BTC-USDT')
  })
})

describe('kucoinType', () => {
  it('maps intervals to KuCoin worded granularities', () => {
    expect(kucoinType('1m')).toBe('1min')
    expect(kucoinType('30m')).toBe('30min')
    expect(kucoinType('1h')).toBe('1hour')
    expect(kucoinType('4h')).toBe('4hour')
    expect(kucoinType('1d')).toBe('1day')
    expect(kucoinType('1w')).toBe('1week')
  })

  it('falls back to 1hour for unmapped intervals and missing input', () => {
    expect(kucoinType('7h')).toBe('1hour')
    expect(kucoinType(undefined)).toBe('1hour')
  })

  it('polls intraday faster than daily and coarser', () => {
    expect(kucoinPollMs('1m')).toBe(15_000)
    expect(kucoinPollMs('4h')).toBe(15_000)
    expect(kucoinPollMs('1d')).toBe(30_000)
    expect(kucoinPollMs('1w')).toBe(30_000)
  })
})

describe('mapKucoinCandles', () => {
  it('reads the o,c,h,l ORDER (close before high/low) and time in seconds', () => {
    const candles = mapKucoinCandles([['1700000000', '100', '105', '110', '90', '7', '735']])
    expect(candles).toEqual([{ time: 1_700_000_000, open: 100, high: 110, low: 90, close: 105, volume: 7 }])
  })

  it('sorts the newest-first rows ascending', () => {
    const candles = mapKucoinCandles([
      ['1700000060', '2', '2', '2', '2', '1', 'x'],
      ['1700000000', '1', '1', '1', '1', '1', 'x']
    ])
    expect(candles.map((c) => c.time)).toEqual([1_700_000_000, 1_700_000_060])
  })

  it('drops rows with a non-finite value and tolerates undefined', () => {
    expect(mapKucoinCandles([['1700000000', 'nope', '1', '1', '1', '0']])).toEqual([])
    expect(mapKucoinCandles(undefined)).toEqual([])
  })
})

describe('kucoinOrderParams', () => {
  it('builds a market order from signed units (clientOid is the caller’s)', () => {
    expect(kucoinOrderParams({ symbol: 'btcusdt', units: 0.5 })).toEqual({
      symbol: 'BTC-USDT',
      side: 'buy',
      type: 'market',
      size: '0.5'
    })
    expect(kucoinOrderParams({ symbol: 'BTC-USDT', units: -2 })).toMatchObject({ side: 'sell', size: '2' })
  })

  it('builds a limit order with a price', () => {
    expect(kucoinOrderParams({ symbol: 'ETH-USDT', units: 1, type: 'limit', price: 3000 })).toEqual({
      symbol: 'ETH-USDT',
      side: 'buy',
      type: 'limit',
      size: '1',
      price: '3000'
    })
  })

  it('rejects zero units and a priceless limit order', () => {
    expect(() => kucoinOrderParams({ symbol: 'BTC-USDT', units: 0 })).toThrow(/non-zero/)
    expect(() => kucoinOrderParams({ symbol: 'BTC-USDT', units: 1, type: 'limit' })).toThrow(/price/)
  })
})

describe('mapKucoinOrderResult', () => {
  it('maps an ack to pending with the order id (units from the request)', () => {
    expect(mapKucoinOrderResult({ orderId: 'oid-1' }, { symbol: 'btcusdt', units: -1 })).toEqual({
      provider: 'kucoin',
      status: 'pending',
      orderId: 'oid-1',
      instrument: 'BTC-USDT',
      units: -1
    })
    expect(mapKucoinOrderResult(undefined, { symbol: 'BTC-USDT', units: 1 }).orderId).toBeUndefined()
  })
})
