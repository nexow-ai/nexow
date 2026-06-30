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
  coinbaseGranularity,
  coinbaseOrderConfig,
  coinbaseProduct,
  mapCoinbaseCandles,
  mapCoinbaseOrderResult
} from '~/connectors/providers/coinbase'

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
    // Unknown / missing interval falls back to ONE_HOUR.
    expect(coinbaseGranularity('nope')).toEqual({ gran: 'ONE_HOUR', seconds: 3600 })
    expect(coinbaseGranularity(undefined)).toEqual({ gran: 'ONE_HOUR', seconds: 3600 })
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
