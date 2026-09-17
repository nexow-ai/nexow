// @vitest-environment node
//
// Pure-logic tests for the BitMEX helpers: base-URL routing + request signing
// (server/utils/bitmex.ts) and the browser-safe symbol/bin/order mappers
// (app/connectors/providers/bitmex.ts). No Nuxt environment needed — the `~`/`~~`
// aliases still resolve (see vitest.config.ts).
//
// The signature assertions use BitMEX's OFFICIAL test vectors
// (https://www.bitmex.com/app/apiKeysUsage), so a regression in the signer is
// caught against an independent ground truth.

import { describe, it, expect } from 'vitest'
import { bitmexBaseUrl, signRequest } from '~~/server/utils/bitmex'
import {
  bitmexBinSize,
  bitmexBucketStart,
  bitmexOrderParams,
  bitmexSymbol,
  mapBitmexOrderResult
} from '~/connections/providers/bitmex'

const SECRET = 'chNOOS4KvNXR_Xq4k4c9qsfoKWvnDecLATCRlcBwyKDYnWgO'

describe('bitmex server helpers', () => {
  it('routes base URLs by environment', () => {
    expect(bitmexBaseUrl('practice')).toBe('https://testnet.bitmex.com')
    expect(bitmexBaseUrl('live')).toBe('https://www.bitmex.com')
  })

  it('signs requests against BitMEX official vectors', () => {
    // GET, no body, no query.
    expect(signRequest(SECRET, 'GET', '/api/v1/instrument', 1518064236)).toBe(
      'c7682d435d0cfe87c16098df34ef2eb5a549d4c5a3c2b1f0f77b8af73423bf00'
    )
    // GET with a query string in the path (must be covered by the signature).
    expect(
      signRequest(SECRET, 'GET', '/api/v1/instrument?filter=%7B%22symbol%22%3A+%22XBTM15%22%7D', 1518064237)
    ).toBe('e2f422547eecb5b3cb29ade2127e21b858b235b386bfa45e1c1756eb3383919f')
    // POST with a JSON body.
    const data = '{"symbol":"XBTM15","price":219.0,"clOrdID":"mm_bitmex_1a/oemUeQ4CAJZgP3fjHsA","orderQty":98}'
    expect(signRequest(SECRET, 'POST', '/api/v1/order', 1518064238, data)).toBe(
      '1749cd2ccae4aa49048ae09f0b95110cee706e0944e6a14ad0b3a8cb45bd336b'
    )
  })
})

describe('bitmex mappers', () => {
  it('normalizes a written pair to the underscored SPOT form, BTC -> XBT', () => {
    // Spot is all BitMEX still lists, and spot pairs are underscored. Stripping the
    // separator (the pre-2026-09 behaviour) aimed every pair at a settled contract.
    expect(bitmexSymbol('btc/usdt')).toBe('XBT_USDT')
    expect(bitmexSymbol('BTC-USDT')).toBe('XBT_USDT')
    expect(bitmexSymbol('XBT_USDT')).toBe('XBT_USDT')
    expect(bitmexSymbol('eth usdt')).toBe('ETH_USDT')
    expect(bitmexSymbol(undefined as unknown as string)).toBe('XBT_USDT')
    // A symbol written WITHOUT a separator is BitMEX's own derivative shape and
    // passes through untouched — settled, but still queryable for history.
    expect(bitmexSymbol('ethusd')).toBe('ETHUSD')
    expect(bitmexSymbol('XBTUSD')).toBe('XBTUSD')
    expect(bitmexSymbol('btc/usd')).toBe('XBT_USD')
  })

  it('resolves supported bin sizes and throws on the rest', () => {
    expect(bitmexBinSize('1m')).toBe('1m')
    expect(bitmexBinSize('1h')).toBe('1h')
    expect(bitmexBinSize('1d')).toBe('1d')
    // No interval means "use the default".
    expect(bitmexBinSize(undefined)).toBe('1m')
    // BitMEX offers only 1m/5m/1h/1d. '15m' and '4h' used to silently become
    // '1m', so a "4h chart" rendered 1-minute bars with a 4h axis label.
    expect(() => bitmexBinSize('15m')).toThrow(/does not support the '15m' interval/)
    expect(() => bitmexBinSize('4h')).toThrow(/BitMEX does not support/)
  })

  it('shifts a period-END bucket timestamp back to its open', () => {
    // A 1m bucket stamped at 00:01:00Z opened at 00:00:00Z.
    expect(bitmexBucketStart('2024-01-01T00:01:00.000Z', '1m')).toBe(Date.parse('2024-01-01T00:00:00Z') / 1000)
    // A 1h bucket stamped at 01:00:00Z opened at 00:00:00Z.
    expect(bitmexBucketStart('2024-01-01T01:00:00.000Z', '1h')).toBe(Date.parse('2024-01-01T00:00:00Z') / 1000)
    // Unparseable timestamps yield NaN (toCandle then drops the row).
    expect(Number.isNaN(bitmexBucketStart('not-a-date', '1m'))).toBe(true)
  })

  it('builds order params from signed units (the instrument\'s own unit)', () => {
    expect(bitmexOrderParams({ symbol: 'btc/usdt', units: 100 })).toEqual({
      symbol: 'XBT_USDT',
      orderQty: 100,
      ordType: 'Market'
    })
    expect(bitmexOrderParams({ symbol: 'XBTUSD', units: -50 })).toMatchObject({ orderQty: -50, ordType: 'Market' })
    expect(bitmexOrderParams({ symbol: 'XBTUSD', units: 10, type: 'limit', price: 65000 })).toEqual({
      symbol: 'XBTUSD',
      orderQty: 10,
      ordType: 'Limit',
      price: 65000,
      timeInForce: 'GoodTillCancel'
    })
    expect(bitmexOrderParams({ symbol: 'XBTUSD', units: 1, type: 'limit', price: 100, tif: 'IOC' })).toMatchObject({
      timeInForce: 'ImmediateOrCancel'
    })
    expect(() => bitmexOrderParams({ symbol: 'XBTUSD', units: 0 })).toThrow(/non-zero/)
    expect(() => bitmexOrderParams({ symbol: 'XBTUSD', units: 1, type: 'limit' })).toThrow(/price/)
  })

  it('maps a BitMEX order response to a normalized OrderResult', () => {
    // Filled buy: units positive, price from avgPx.
    expect(
      mapBitmexOrderResult({
        orderID: 'abc',
        symbol: 'XBTUSD',
        side: 'Buy',
        ordStatus: 'Filled',
        cumQty: 100,
        avgPx: 65000
      })
    ).toMatchObject({
      provider: 'bitmex',
      status: 'filled',
      orderId: 'abc',
      instrument: 'XBTUSD',
      units: 100,
      price: 65000
    })

    // Resting sell: pending, negative units, no avg price yet.
    const pending = mapBitmexOrderResult({ symbol: 'XBTUSD', side: 'Sell', ordStatus: 'New', orderQty: 50, avgPx: null })
    expect(pending).toMatchObject({ status: 'pending', units: -50 })
    expect(pending.price).toBeUndefined()

    // Rejected order surfaces the reason and an unknown-safe status.
    expect(
      mapBitmexOrderResult({ symbol: 'XBTUSD', side: 'Buy', ordStatus: 'Rejected', ordRejReason: 'INSUFFICIENT_BALANCE' })
    ).toMatchObject({ status: 'rejected', reason: 'INSUFFICIENT_BALANCE' })
  })
})
