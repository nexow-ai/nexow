// @vitest-environment node
//
// Pure-logic tests for the Kraken helpers: the API-Sign signer
// (server/utils/kraken.ts) and the browser-safe symbol/interval/response mappers
// (app/connectors/providers/kraken.ts). No Nuxt environment needed — the `~`/`~~`
// aliases still resolve (see vitest.config.ts).

import { describe, it, expect } from 'vitest'
import { krakenFuturesSign, krakenSign } from '~~/server/utils/kraken'
import {
  extractOHLC,
  krakenAsset,
  krakenBaseQuote,
  krakenFuturesOrderParams,
  krakenFuturesResolution,
  krakenFuturesSymbol,
  krakenInterval,
  krakenMarketForSymbol,
  krakenOrderParams,
  krakenRestPair,
  krakenWsSymbol,
  mapKrakenFuturesCandles,
  mapKrakenFuturesOrderResult,
  mapKrakenOHLC,
  mapKrakenOrderResult,
  marketForAccount,
  krakenTradingMarket
} from '~/connections/providers/kraken'

describe('kraken signer', () => {
  it('reproduces Kraken\'s documented API-Sign vector', () => {
    // Official example from the Kraken REST auth docs.
    const secret =
      'kQH5HW/8p1uGOVjbgWA7FunAmGO8lsSUXNsu3eow76sz84Q18fWxnyRzBHCd3pd5nE9qa99HAZtuZuj6F1huXg=='
    const nonce = '1616492376594'
    const postData = 'nonce=1616492376594&ordertype=limit&pair=XBTUSD&price=37500&type=buy&volume=1.25'
    expect(krakenSign('/0/private/AddOrder', postData, nonce, secret)).toBe(
      '4/dpxb3iT4tp/ZCVEwSnEsLxx0bqyhLpdfOpc6fn7OR8+UClSV5n9E6aSS8MPtnRfp32bAb0nmbRn6H8ndwLUQ=='
    )
  })
})

describe('kraken futures signer', () => {
  // Cross-checked against an independent Python (hashlib/hmac) implementation of the
  // documented algorithm: HMAC-SHA512( SHA256(postData + nonce + endpoint) ).
  const secret = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWYwMTIzNDU2Nzg5YWJjZGVm'
  const nonce = '1700000000000'
  const postData = 'orderType=mkt&side=buy&size=1&symbol=PF_XBTUSD'
  const expected = 'JosGS2hS757PfOjJqSrSwnKvv9PACZS0nl2Ur1uGYfJV36ElNqVoaU4jJ0hz6oi7HIizOATTlIAyW/xwyAuc/g=='

  it('signs postData + nonce + endpointPath', () => {
    expect(krakenFuturesSign('/api/v3/sendorder', postData, nonce, secret)).toBe(expected)
  })

  it('strips the /derivatives prefix before signing', () => {
    expect(krakenFuturesSign('/derivatives/api/v3/sendorder', postData, nonce, secret)).toBe(expected)
  })
})

describe('kraken market routing', () => {
  it('routes futures-prefixed symbols to the futures market', () => {
    expect(krakenMarketForSymbol('PI_XBTUSD')).toBe('futures')
    expect(krakenMarketForSymbol('pf_ethusd')).toBe('futures')
    expect(krakenMarketForSymbol('FI_XBTUSD_260925')).toBe('futures')
    expect(krakenMarketForSymbol('XBTUSD')).toBe('spot')
    expect(krakenMarketForSymbol('')).toBe('spot')
  })

  it('routes accounts by discovered id', () => {
    expect(marketForAccount('futures')).toBe('futures')
    expect(marketForAccount('spot')).toBe('spot')
    expect(marketForAccount(undefined)).toBe('spot')
  })

  // Trading used to route purely on the account, so a PF_ symbol on a spot
  // connection was sent to the spot AddOrder endpoint — the chart and the order
  // could be different markets.
  it('krakenTradingMarket: a Futures-prefixed symbol wins over the account', () => {
    expect(krakenTradingMarket('PF_XBTUSD', 'spot')).toBe('futures')
    expect(krakenTradingMarket('PI_XBTUSD', undefined)).toBe('futures')
    expect(krakenTradingMarket('FI_XBTUSD_260925', 'spot')).toBe('futures')
  })

  it('krakenTradingMarket: a bare spot-shaped symbol falls back to the account', () => {
    expect(krakenTradingMarket('XBTUSD', 'futures')).toBe('futures')
    expect(krakenTradingMarket('XBTUSD', 'spot')).toBe('spot')
    expect(krakenTradingMarket('XBTUSD', undefined)).toBe('spot')
    expect(krakenTradingMarket(undefined, undefined)).toBe('spot')
  })
})

describe('kraken futures mappers', () => {
  it('normalizes futures symbols and resolutions', () => {
    expect(krakenFuturesSymbol('pf_xbtusd')).toBe('PF_XBTUSD')
    expect(krakenFuturesResolution('1h')).toEqual({ res: '1h', sec: 3600 })
    expect(krakenFuturesResolution('1d')).toEqual({ res: '1d', sec: 86400 })
    expect(krakenFuturesResolution('bogus')).toEqual({ res: '1h', sec: 3600 })
  })

  it('maps futures chart candles (ms time, string OHLCV)', () => {
    expect(
      mapKrakenFuturesCandles([{ time: 1740002400000, open: '96324', high: '96670', low: '96324', close: '96560', volume: '115.6' }])
    ).toEqual([{ time: 1740002400, open: 96324, high: 96670, low: 96324, close: 96560, volume: 115.6 }])
  })

  it('builds futures sendorder params from signed units', () => {
    expect(krakenFuturesOrderParams({ symbol: 'pf_xbtusd', units: 3 })).toEqual({
      orderType: 'mkt',
      symbol: 'PF_XBTUSD',
      side: 'buy',
      size: '3'
    })
    expect(krakenFuturesOrderParams({ symbol: 'PI_ETHUSD', units: -2, type: 'limit', price: 2500 })).toEqual({
      orderType: 'lmt',
      symbol: 'PI_ETHUSD',
      side: 'sell',
      size: '2',
      limitPrice: '2500'
    })
    expect(() => krakenFuturesOrderParams({ symbol: 'PF_XBTUSD', units: 0 })).toThrow(/non-zero/)
    expect(() => krakenFuturesOrderParams({ symbol: 'PF_XBTUSD', units: 1, type: 'limit' })).toThrow(/price/)
  })

  it('maps a futures sendorder response (status + averaged fill price)', () => {
    const filled = mapKrakenFuturesOrderResult(
      {
        sendStatus: {
          order_id: 'abc',
          status: 'filled',
          orderEvents: [
            { type: 'EXECUTION', price: '100', amount: '1' },
            { type: 'EXECUTION', price: '102', amount: '1' }
          ]
        }
      },
      { symbol: 'pf_xbtusd', units: 2 }
    )
    expect(filled).toMatchObject({ provider: 'kraken', status: 'filled', orderId: 'abc', instrument: 'PF_XBTUSD', units: 2, price: 101 })

    expect(mapKrakenFuturesOrderResult({ sendStatus: { status: 'placed' } }, { symbol: 'PF_XBTUSD', units: -1 })).toMatchObject({
      status: 'pending',
      units: -1
    })
    expect(
      mapKrakenFuturesOrderResult({ sendStatus: { status: 'insufficientAvailableFunds' } }, { symbol: 'PF_XBTUSD', units: 1 })
    ).toMatchObject({ status: 'rejected' })
  })
})

describe('kraken symbol mappers', () => {
  it('normalizes the REST pair (separators dropped, upper-cased)', () => {
    expect(krakenRestPair('btc/usd')).toBe('BTCUSD')
    expect(krakenRestPair('XBT-USD')).toBe('XBTUSD')
    expect(krakenRestPair('ethusd')).toBe('ETHUSD')
  })

  it('splits base/quote with and without a separator', () => {
    expect(krakenBaseQuote('XBT/USD')).toEqual({ base: 'XBT', quote: 'USD' })
    expect(krakenBaseQuote('ETHUSDT')).toEqual({ base: 'ETH', quote: 'USDT' })
    expect(krakenBaseQuote('SOLUSD')).toEqual({ base: 'SOL', quote: 'USD' })
  })

  it('builds the WebSocket symbol with BTC (not XBT) and a slash', () => {
    expect(krakenWsSymbol('XBTUSD')).toBe('BTC/USD')
    expect(krakenWsSymbol('BTC/USD')).toBe('BTC/USD')
    expect(krakenWsSymbol('ETHUSD')).toBe('ETH/USD')
  })

  it('normalizes balance asset codes (X/Z class prefix + staking suffix)', () => {
    expect(krakenAsset('XXBT')).toBe('XBT')
    expect(krakenAsset('XETH')).toBe('ETH')
    expect(krakenAsset('ZUSD')).toBe('USD')
    expect(krakenAsset('USDT')).toBe('USDT')
    expect(krakenAsset('SOL')).toBe('SOL')
    expect(krakenAsset('ETH.S')).toBe('ETH')
  })

  it('maps interval strings to Kraken minutes (defaulting to 1h)', () => {
    expect(krakenInterval('1m')).toBe(1)
    expect(krakenInterval('1h')).toBe(60)
    expect(krakenInterval('1d')).toBe(1440)
    expect(krakenInterval(undefined)).toBe(60)
    expect(() => krakenInterval('bogus')).toThrow(/does not support the 'bogus' interval/)
  })
})

describe('kraken response mappers', () => {
  it('extracts OHLC rows from the unpredictable pair key', () => {
    const rows = [[1, '1', '2', '0', '1.5', '1.2', '10', 3]]
    expect(extractOHLC({ XXBTZUSD: rows, last: 1 })).toBe(rows)
    expect(extractOHLC({ last: 1 })).toEqual([])
  })

  it('maps OHLC rows, reading volume from index 6 (not the VWAP at 5)', () => {
    const candles = mapKrakenOHLC([[1700000000, '100', '110', '90', '105', '102', '42', 7]])
    expect(candles).toEqual([{ time: 1700000000, open: 100, high: 110, low: 90, close: 105, volume: 42 }])
  })

  it('drops non-finite rows rather than charting a NaN', () => {
    expect(mapKrakenOHLC([['x', 'y', 'z', 'q', 'w', '0', '0', 0]])).toEqual([])
  })

  it('builds AddOrder params from signed units', () => {
    expect(krakenOrderParams({ symbol: 'xbtusd', units: 0.5 })).toEqual({
      pair: 'XBTUSD',
      type: 'buy',
      ordertype: 'market',
      volume: '0.5'
    })
    expect(krakenOrderParams({ symbol: 'XBTUSD', units: -2 })).toMatchObject({ type: 'sell', volume: '2' })
    expect(krakenOrderParams({ symbol: 'ETHUSD', units: 1, type: 'limit', price: 1000 })).toEqual({
      pair: 'ETHUSD',
      type: 'buy',
      ordertype: 'limit',
      volume: '1',
      price: '1000'
    })
    expect(() => krakenOrderParams({ symbol: 'XBTUSD', units: 0 })).toThrow(/non-zero/)
    expect(() => krakenOrderParams({ symbol: 'XBTUSD', units: 1, type: 'limit' })).toThrow(/price/)
  })

  it('maps an AddOrder response to a pending OrderResult', () => {
    const res = mapKrakenOrderResult({ descr: { order: 'buy 0.5 XBTUSD @ market' }, txid: ['OABC-123'] }, {
      symbol: 'xbt/usd',
      units: 0.5
    })
    expect(res).toEqual({
      provider: 'kraken',
      status: 'pending',
      orderId: 'OABC-123',
      instrument: 'XBTUSD',
      units: 0.5
    })
  })
})
