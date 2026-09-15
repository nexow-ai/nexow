// @vitest-environment node
//
// Pure-logic tests for the Binance helpers: base-URL routing + HMAC signing
// (server/utils/binance.ts) and the browser-safe symbol/order mappers
// (app/utils/binance.ts). No Nuxt environment needed — the `~`/`~~` aliases
// still resolve (see vitest.config.ts).

import { describe, it, expect } from 'vitest'
import { binanceBaseUrl, isBinanceWafBlock, signParams } from '~~/server/utils/binance'
import type { ProviderConnection } from '~/connections/providers/lib/types'
import {
  baseAssetOf,
  BINANCE_SPOT_DATA_HOSTS,
  binanceDataMarket,
  binanceKlineUrl,
  binanceOrderParams,
  binanceStreamUrl,
  binanceSymbol,
  isBinanceRestrictedStatus,
  mapBinanceOrderResult,
  marketForAccount
} from '~/connections/providers/binance'

describe('binance helpers', () => {
  it('routes base URLs by market × environment', () => {
    expect(binanceBaseUrl('spot', 'practice')).toBe('https://testnet.binance.vision')
    // Live Spot goes through api-gcp — api.binance.com is CloudFront-blocked from
    // Cloudflare Workers egress (see server/utils/binance.ts).
    expect(binanceBaseUrl('spot', 'live')).toBe('https://api-gcp.binance.com')
    expect(binanceBaseUrl('futures', 'practice')).toBe('https://demo-fapi.binance.com')
    expect(binanceBaseUrl('futures', 'live')).toBe('https://fapi.binance.com')
  })

  it('detects CloudFront HTML WAF blocks (not JSON auth errors)', () => {
    expect(
      isBinanceWafBlock({
        statusCode: 403,
        data: '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">'
      })
    ).toBe(true)
    expect(isBinanceWafBlock({ statusCode: 403, data: '<html><title>403</title>' })).toBe(true)
    expect(
      isBinanceWafBlock({ statusCode: 401, data: { code: -2015, msg: 'Invalid API-key, IP, or permissions for action.' } })
    ).toBe(false)
    expect(isBinanceWafBlock({ statusCode: 403, data: { code: -2015, msg: 'Invalid API-key' } })).toBe(false)
  })

  it('HMAC-SHA256 signs the canonical query string', () => {
    const secret = 'NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0'
    const qs =
      'symbol=LTCBTC&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1&recvWindow=5000&timestamp=1499827319559'
    expect(signParams(qs, secret)).toBe('b89008e7051ffbf2242be7dc5ae67fd146e6430688627b802c0cbec146e46aef')
  })

  it('normalizes symbols and derives base assets', () => {
    expect(binanceSymbol('btc/usdt')).toBe('BTCUSDT')
    expect(binanceSymbol('ETH-USDT')).toBe('ETHUSDT')
    expect(baseAssetOf('BTCUSDT')).toBe('BTC')
    // FDUSD must win over USD when stripping the quote suffix.
    expect(baseAssetOf('ETHFDUSD')).toBe('ETH')
  })

  it('maps an account id to its market', () => {
    expect(marketForAccount('usdm')).toBe('futures')
    expect(marketForAccount('spot')).toBe('spot')
    expect(marketForAccount(undefined)).toBe('spot')
  })

  it('builds order params from signed units', () => {
    expect(binanceOrderParams({ symbol: 'btcusdt', units: 0.5 })).toEqual({
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      quantity: 0.5
    })
    expect(binanceOrderParams({ symbol: 'BTCUSDT', units: -2 })).toMatchObject({ side: 'SELL', quantity: 2 })
    expect(binanceOrderParams({ symbol: 'BTCUSDT', units: 1, type: 'limit', price: 100 })).toEqual({
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'LIMIT',
      quantity: 1,
      price: 100,
      timeInForce: 'GTC'
    })
    expect(() => binanceOrderParams({ symbol: 'BTCUSDT', units: 0 })).toThrow(/non-zero/)
    expect(() => binanceOrderParams({ symbol: 'BTCUSDT', units: 1, type: 'limit' })).toThrow(/price/)
  })

  it('maps a Binance order response to a normalized OrderResult', () => {
    // Spot fill: average price from fills, units signed by side.
    expect(
      mapBinanceOrderResult({
        symbol: 'BTCUSDT',
        orderId: 7,
        status: 'FILLED',
        side: 'BUY',
        executedQty: '0.5',
        fills: [{ price: '100', qty: '0.5' }]
      })
    ).toMatchObject({
      provider: 'binance',
      status: 'filled',
      orderId: '7',
      instrument: 'BTCUSDT',
      units: 0.5,
      price: 100
    })

    // Resting/unfilled: pending, negative units for a sell, no price.
    const pending = mapBinanceOrderResult({ symbol: 'BTCUSDT', status: 'NEW', side: 'SELL', origQty: '2', avgPrice: '0' })
    expect(pending).toMatchObject({ status: 'pending', units: -2 })
    expect(pending.price).toBeUndefined()

    // Futures fill: avgPrice carries the price.
    expect(
      mapBinanceOrderResult({ symbol: 'BTCUSDT', status: 'FILLED', side: 'SELL', executedQty: '3', avgPrice: '95' })
    ).toMatchObject({ status: 'filled', units: -3, price: 95 })
  })
})

// Charts used to be hardcoded to the SPOT host regardless of the targeted
// account, so a `usdm` widget drew spot candles beside a futures position (and
// a perp-only symbol 400'd). Data now follows the same market account/trading do.
describe('binance chart market routing', () => {
  // `meta` is Record<string, string>, so an absent accountId is an absent KEY,
  // not an `undefined` value.
  const conn = (accountId?: string): ProviderConnection => ({
    providerId: 'binance',
    apiKey: 'k',
    meta: accountId === undefined ? {} : { accountId }
  })

  it('defaults to spot with no connection (keyless public data)', () => {
    expect(binanceDataMarket({ symbol: 'BTCUSDT' })).toBe('spot')
    expect(binanceDataMarket({ symbol: 'BTCUSDT' }, null)).toBe('spot')
  })

  it("follows the connection's account when the widget names none", () => {
    expect(binanceDataMarket({ symbol: 'BTCUSDT' }, conn('usdm'))).toBe('futures')
    expect(binanceDataMarket({ symbol: 'BTCUSDT' }, conn('spot'))).toBe('spot')
  })

  it('an explicit params.account wins over the connection', () => {
    expect(binanceDataMarket({ symbol: 'BTCUSDT', account: 'usdm' }, conn('spot'))).toBe('futures')
    expect(binanceDataMarket({ symbol: 'BTCUSDT', account: 'spot' }, conn('usdm'))).toBe('spot')
  })

  it('picks the matching public REST + WS host per market', () => {
    expect(binanceKlineUrl('spot', 'BTCUSDT', '1h', 300)).toBe(
      'https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=300'
    )
    expect(binanceKlineUrl('futures', 'BTCUSDT', '1h', 300)).toBe(
      'https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=300'
    )
    expect(binanceStreamUrl('spot', 'btcusdt', '1h')).toBe('wss://data-stream.binance.vision/ws/btcusdt@kline_1h')
    expect(binanceStreamUrl('futures', 'btcusdt', '1h')).toBe('wss://fstream.binance.com/ws/btcusdt@kline_1h')
    expect(BINANCE_SPOT_DATA_HOSTS[0]).toBe('https://data-api.binance.vision')
    expect(isBinanceRestrictedStatus(451)).toBe(true)
    expect(isBinanceRestrictedStatus(403)).toBe(true)
    expect(isBinanceRestrictedStatus(429)).toBe(false)
  })
})
