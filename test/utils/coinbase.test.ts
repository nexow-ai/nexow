// @vitest-environment node
//
// Pure-logic tests for the Coinbase helpers: the ES256 CDP JWT signer
// (server/utils/coinbase.ts) and the browser-safe symbol/candle/order mappers
// (app/connectors/providers/coinbase.ts). No Nuxt environment needed — the
// `~`/`~~` aliases still resolve (see vitest.config.ts).

import { describe, it, expect } from 'vitest'
import { createVerify, generateKeyPairSync } from 'node:crypto'
import { coinbaseJwt, COINBASE_API_HOST } from '~~/server/utils/coinbase'
import {
  baseAssetOf,
  bucketStart,
  coinbaseGranularity,
  coinbaseOrderConfig,
  coinbaseProduct,
  foldTickIntoCandle,
  mapCoinbaseCandles,
  mapCoinbaseOrderResult,
  tickerPrice
} from '~/connections/providers/coinbase'

function b64urlToJson(seg: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(seg.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'))
}

describe('coinbaseJwt', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pem = privateKey.export({ type: 'sec1', format: 'pem' }) as string
  const keyName = 'organizations/o1/apiKeys/k1'

  it('builds a 3-part ES256 JWT whose header + claims bind the request', () => {
    const jwt = coinbaseJwt(keyName, pem, 'get', '/api/v3/brokerage/accounts')
    const [h, p] = jwt.split('.')
    const header = b64urlToJson(h!)
    const claims = b64urlToJson(p!)
    expect(header.alg).toBe('ES256')
    expect(header.kid).toBe(keyName)
    expect(header.nonce).toBeTruthy()
    expect(claims.sub).toBe(keyName)
    expect(claims.iss).toBe('cdp')
    // uri binds METHOD (upper-cased) + host + path, no query string.
    expect(claims.uri).toBe(`GET ${COINBASE_API_HOST}/api/v3/brokerage/accounts`)
    expect(Number(claims.exp) - Number(claims.nbf)).toBe(120)
  })

  it('produces a raw r||s (64-byte) signature the public key verifies', () => {
    const jwt = coinbaseJwt(keyName, pem, 'GET', '/api/v3/brokerage/accounts')
    const [h, p, sig] = jwt.split('.')
    const raw = Buffer.from(sig!.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
    expect(raw.length).toBe(64)
    const ok = createVerify('SHA256')
      .update(`${h}.${p}`)
      .verify({ key: publicKey, dsaEncoding: 'ieee-p1363' }, raw)
    expect(ok).toBe(true)
  })

  it('restores escaped newlines in a pasted PEM', () => {
    const escaped = pem.replace(/\n/g, '\\n')
    expect(() => coinbaseJwt(keyName, escaped, 'GET', '/api/v3/brokerage/accounts')).not.toThrow()
  })
})

describe('coinbase mappers', () => {
  it('normalizes symbols to BASE-QUOTE product ids', () => {
    expect(coinbaseProduct('btc/usd')).toBe('BTC-USD')
    expect(coinbaseProduct('eth_usd')).toBe('ETH-USD')
    expect(coinbaseProduct('SOL-USD')).toBe('SOL-USD')
    expect(baseAssetOf('BTC-USD')).toBe('BTC')
  })

  it('maps intervals to granularity enum + period seconds', () => {
    expect(coinbaseGranularity('1h')).toEqual({ gran: 'ONE_HOUR', seconds: 3600 })
    expect(coinbaseGranularity('1m')).toEqual({ gran: 'ONE_MINUTE', seconds: 60 })
    // A MISSING interval means "use the default" — still ONE_HOUR.
    expect(coinbaseGranularity(undefined)).toEqual({ gran: 'ONE_HOUR', seconds: 3600 })
    // An UNSUPPORTED one throws rather than charting the wrong resolution.
    expect(() => coinbaseGranularity('nope')).toThrow(/does not support the 'nope' interval/)
  })

  it('sorts newest-first candles ascending and drops non-finite rows', () => {
    const out = mapCoinbaseCandles([
      { start: '200', low: '1', high: '3', open: '2', close: '2.5', volume: '10' },
      { start: '100', low: '1', high: '3', open: '2', close: '2.5', volume: '10' },
      { start: 'nope', low: '1', high: '3', open: '2', close: '2.5' }
    ])
    expect(out.map((c) => c.time)).toEqual([100, 200])
  })

  it('builds market and limit order configurations', () => {
    expect(coinbaseOrderConfig({ symbol: 'BTC-USD', units: 0.5 })).toEqual({
      market_market_ioc: { base_size: '0.5' }
    })
    expect(coinbaseOrderConfig({ symbol: 'BTC-USD', units: -0.5, type: 'limit', price: 60000 })).toEqual({
      limit_limit_gtc: { base_size: '0.5', limit_price: '60000', post_only: false }
    })
    expect(() => coinbaseOrderConfig({ symbol: 'BTC-USD', units: 0 })).toThrow(/non-zero/)
    expect(() => coinbaseOrderConfig({ symbol: 'BTC-USD', units: 1, type: 'limit' })).toThrow(/price/)
  })

  it('buckets timestamps to the start of their interval', () => {
    // 1h buckets: 13:37:20 (49040s past a day) floors to the 13:00 bucket.
    expect(bucketStart(3600 * 13 + 37 * 60 + 20, 3600)).toBe(3600 * 13)
    expect(bucketStart(125, 60)).toBe(120)
  })

  it('synthesizes a live candle from ticks, rolling over at the bucket boundary', () => {
    const iv = 60
    // First tick opens the 60s bucket at t=70 (bucket start 60).
    let c = foldTickIntoCandle(null, 100, 70, iv)
    expect(c).toEqual({ time: 60, open: 100, high: 100, low: 100, close: 100, volume: 0 })
    // Higher then lower tick within the same bucket updates high/low/close, keeps open.
    c = foldTickIntoCandle(c, 105, 80, iv)
    c = foldTickIntoCandle(c, 95, 90, iv)
    expect(c).toEqual({ time: 60, open: 100, high: 105, low: 95, close: 95, volume: 0 })
    // A tick in the next bucket (t=130 → start 120) opens a fresh candle.
    c = foldTickIntoCandle(c, 98, 130, iv)
    expect(c).toEqual({ time: 120, open: 98, high: 98, low: 98, close: 98, volume: 0 })
  })

  it('extracts the price from a ticker frame and ignores non-ticker frames', () => {
    expect(
      tickerPrice({ channel: 'ticker', events: [{ tickers: [{ price: '21932.98' }] }] })
    ).toBe(21932.98)
    // Last finite price wins across multiple tickers in one frame.
    expect(
      tickerPrice({ channel: 'ticker', events: [{ tickers: [{ price: '1' }, { price: '2' }] }] })
    ).toBe(2)
    expect(tickerPrice({ channel: 'heartbeats', events: [] })).toBeUndefined()
    expect(tickerPrice({ channel: 'ticker', events: [{ tickers: [{ price: 'NaN' }] }] })).toBeUndefined()
  })

  it('maps a success response to a pending OrderResult and throws on rejection', () => {
    const ok = mapCoinbaseOrderResult(
      { success: true, success_response: { order_id: 'abc', product_id: 'BTC-USD' } },
      { symbol: 'BTC-USD', units: 0.5 }
    )
    expect(ok).toMatchObject({ provider: 'coinbase', status: 'pending', orderId: 'abc', instrument: 'BTC-USD', units: 0.5 })
    expect(() =>
      mapCoinbaseOrderResult({ success: false, error_response: { message: 'insufficient funds' } }, {
        symbol: 'BTC-USD',
        units: 0.5
      })
    ).toThrow(/insufficient funds/)
  })
})
