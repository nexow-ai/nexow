// @vitest-environment node
//
// Pure-logic tests for the Kalshi connector: the browser-safe mappers in
// app/connectors/providers/kalshi.ts, the server-side RSA-PSS signer in
// server/utils/kalshi.ts, and the catalog/registry/direct wiring. No Nuxt
// environment needed — the `~` alias still resolves (vitest.config).

import { describe, it, expect } from 'vitest'
import { constants, createVerify, generateKeyPairSync } from 'node:crypto'
import {
  kalshi,
  kalshiOrderBody,
  kalshiOrderSide,
  kalshiPeriodInterval,
  kalshiSeriesTicker,
  kalshiTicker,
  mapKalshiAccount,
  mapKalshiCandles,
  mapKalshiOrderResult,
  mapKalshiPositions
} from '~/connections/providers/kalshi'
import { PROVIDERS, DIRECT_FLAG_KEYS, DIRECT_BLOCKED_VENUES } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'
import { kalshiAuthMessage, kalshiBaseUrl, kalshiSign, KALSHI_DEMO_HOST, KALSHI_LIVE_HOST } from '~~/server/utils/kalshi'

describe('kalshiTicker + kalshiSeriesTicker', () => {
  it('upper-cases the market ticker and trims', () => {
    expect(kalshiTicker(' kxbtcd-25jun3017-t100000 ')).toBe('KXBTCD-25JUN3017-T100000')
    expect(kalshiTicker(undefined)).toBe('')
  })

  it('derives the series ticker as the prefix before the first dash', () => {
    expect(kalshiSeriesTicker('KXBTCD-25JUN3017-T100000')).toBe('KXBTCD')
    expect(kalshiSeriesTicker('kxnflgame-25oct12clepit-cle')).toBe('KXNFLGAME')
    expect(kalshiSeriesTicker('')).toBe('')
  })
})

describe('kalshiPeriodInterval', () => {
  it('maps the three supported granularities in minutes', () => {
    expect(kalshiPeriodInterval('1m')).toBe(1)
    expect(kalshiPeriodInterval('1h')).toBe(60)
    expect(kalshiPeriodInterval('1d')).toBe(1440)
  })

  it('snaps unsupported intervals to the nearest supported bucket', () => {
    expect(kalshiPeriodInterval('5m')).toBe(60)
    expect(kalshiPeriodInterval('30m')).toBe(60)
    expect(kalshiPeriodInterval('4h')).toBe(60)
    expect(kalshiPeriodInterval('1w')).toBe(1440)
    expect(kalshiPeriodInterval(undefined)).toBe(60)
  })
})

describe('mapKalshiCandles', () => {
  it('maps cents OHLCV and sorts ascending by time', () => {
    const candles = mapKalshiCandles([
      { end_period_ts: 200, price: { open: 60, high: 65, low: 58, close: 63 }, volume: 10 },
      { end_period_ts: 100, price: { open: 55, high: 61, low: 54, close: 60 }, volume: 4 }
    ])
    expect(candles).toEqual([
      { time: 100, open: 55, high: 61, low: 54, close: 60, volume: 4 },
      { time: 200, open: 60, high: 65, low: 58, close: 63, volume: 10 }
    ])
  })

  it('falls back to the yes bid/ask midpoint when a period has no traded price', () => {
    const [c] = mapKalshiCandles([
      {
        end_period_ts: 100,
        price: null,
        yes_bid: { open: 40, high: 42, low: 39, close: 41 },
        yes_ask: { open: 44, high: 46, low: 43, close: 45 },
        volume: 0
      }
    ])
    // Each field is the bid/ask midpoint.
    expect(c).toEqual({ time: 100, open: 42, high: 44, low: 41, close: 43, volume: 0 })
  })

  it('drops a period with neither a price nor any quote', () => {
    expect(mapKalshiCandles([{ end_period_ts: 100, price: null, volume: 0 }])).toEqual([])
    expect(mapKalshiCandles(undefined)).toEqual([])
  })

  // Kalshi's 2026 candlesticks payload dropped the integer-cent OHLC keys for
  // dollar STRINGS and moved volume to volume_fp. Reading only the old keys made
  // every row drop, so history came back empty against the live API.
  it('reads the dollar-string fields and scales them to cents', () => {
    const [c] = mapKalshiCandles([
      {
        end_period_ts: 100,
        price: { open_dollars: '0.4400', high_dollars: '0.5000', low_dollars: '0.4300', close_dollars: '0.4800' },
        volume_fp: '14455.58'
      }
    ])
    expect(c).toEqual({ time: 100, open: 44, high: 50, low: 43, close: 48, volume: 14455.58 })
  })

  it('takes the bid/ask midpoint from dollar strings when no trade priced', () => {
    const [c] = mapKalshiCandles([
      {
        end_period_ts: 100,
        price: null,
        yes_bid: { open_dollars: '0.40', high_dollars: '0.42', low_dollars: '0.39', close_dollars: '0.41' },
        yes_ask: { open_dollars: '0.44', high_dollars: '0.46', low_dollars: '0.43', close_dollars: '0.45' },
        volume_fp: '0'
      }
    ])
    expect(c).toEqual({ time: 100, open: 42, high: 44, low: 41, close: 43, volume: 0 })
  })
})

describe('kalshiOrderSide + kalshiOrderBody', () => {
  it('routes positive units to YES and negative to NO', () => {
    expect(kalshiOrderSide(5)).toBe('yes')
    expect(kalshiOrderSide(-5)).toBe('no')
  })

  it('builds a market buy body with the absolute count', () => {
    const body = kalshiOrderBody({ symbol: 'kxbtcd-x', units: 3 }, 'coid-1')
    expect(body).toEqual({
      ticker: 'KXBTCD-X',
      action: 'buy',
      side: 'yes',
      count: 3,
      type: 'market',
      client_order_id: 'coid-1'
    })
  })

  it('puts a limit price on yes_price for a YES order and no_price for a NO order', () => {
    expect(kalshiOrderBody({ symbol: 'M', units: 2, type: 'limit', price: 63 }, 'c').yes_price).toBe(63)
    expect(kalshiOrderBody({ symbol: 'M', units: -2, type: 'limit', price: 37 }, 'c')).toMatchObject({
      side: 'no',
      no_price: 37
    })
  })

  it('throws on a zero count or a limit order without a price', () => {
    expect(() => kalshiOrderBody({ symbol: 'M', units: 0 }, 'c')).toThrow(/non-zero/)
    expect(() => kalshiOrderBody({ symbol: 'M', units: 1, type: 'limit' }, 'c')).toThrow(/price/)
  })
})

describe('mapKalshiOrderResult', () => {
  it('maps Kalshi statuses to the normalized set, keeping signed units', () => {
    expect(mapKalshiOrderResult({ order: { order_id: 'o1', status: 'executed' } }, { symbol: 'm', units: 4 })).toEqual({
      provider: 'kalshi',
      status: 'filled',
      orderId: 'o1',
      instrument: 'M',
      units: 4
    })
    expect(mapKalshiOrderResult({ order: { status: 'resting' } }, { symbol: 'm', units: -2 }).status).toBe('pending')
    expect(mapKalshiOrderResult({ order: { status: 'canceled' } }, { symbol: 'm', units: 1 }).status).toBe('cancelled')
    expect(mapKalshiOrderResult({ order: { status: 'weird' } }, { symbol: 'm', units: 1 }).status).toBe('rejected')
    expect(mapKalshiOrderResult({}, { symbol: 'm', units: 1 }).status).toBe('unknown')
  })
})

describe('mapKalshiPositions', () => {
  it('signs units by side and prices in cents, dropping flat lines', () => {
    const positions = mapKalshiPositions([
      { ticker: 'yes-mkt', position: 10, market_exposure: 600, realized_pnl: 150 },
      { ticker: 'no-mkt', position: -4, market_exposure: 160, realized_pnl: -40 },
      { ticker: 'flat', position: 0, market_exposure: 0 }
    ])
    expect(positions).toEqual([
      {
        provider: 'kalshi',
        symbol: 'YES-MKT',
        units: 10,
        side: 'long',
        averagePrice: 60,
        unrealizedPL: 0,
        realizedPL: 1.5,
        marginUsed: 6
      },
      {
        provider: 'kalshi',
        symbol: 'NO-MKT',
        units: -4,
        side: 'short',
        averagePrice: 40,
        unrealizedPL: 0,
        realizedPL: -0.4,
        marginUsed: 1.6
      }
    ])
  })
})

describe('mapKalshiAccount', () => {
  it('converts cents to dollars and rolls exposure into NAV / margin', () => {
    const acct = mapKalshiAccount(
      { balance: 12345 },
      { market_positions: [{ ticker: 'm', position: 5, market_exposure: 300, realized_pnl: 100 }] }
    )
    expect(acct).toMatchObject({
      provider: 'kalshi',
      accountId: 'kalshi',
      currency: 'USD',
      balance: 123.45,
      marginUsed: 3,
      nav: 126.45,
      marginAvailable: 123.45,
      realizedPL: 1,
      openPositionCount: 1
    })
  })
})

describe('kalshi RSA-PSS signing (server/utils/kalshi)', () => {
  it('builds the auth message as timestamp + METHOD + path', () => {
    expect(kalshiAuthMessage('1700000000000', 'get', '/trade-api/v2/portfolio/balance')).toBe(
      '1700000000000GET/trade-api/v2/portfolio/balance'
    )
  })

  it('picks the host by environment', () => {
    expect(kalshiBaseUrl('live')).toBe(`https://${KALSHI_LIVE_HOST}`)
    expect(kalshiBaseUrl('demo')).toBe(`https://${KALSHI_DEMO_HOST}`)
    expect(kalshiBaseUrl('practice')).toBe(`https://${KALSHI_DEMO_HOST}`)
    expect(kalshiBaseUrl(undefined)).toBe(`https://${KALSHI_LIVE_HOST}`)
  })

  it('produces a signature that verifies against the public key', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }) as string
    const message = kalshiAuthMessage('1700000000000', 'GET', '/trade-api/v2/portfolio/balance')
    const sig = kalshiSign(pem, message)

    const verifier = createVerify('sha256')
    verifier.update(message)
    verifier.end()
    const ok = verifier.verify(
      { key: publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST },
      sig,
      'base64'
    )
    expect(ok).toBe(true)
  })

  it('throws on an unparseable private key', () => {
    expect(() => kalshiSign('not-a-pem', 'msg')).toThrow()
  })
})

describe('kalshi wiring (registry + catalog + direct)', () => {
  it('is registered in the provider registry', () => {
    expect(PROVIDERS.kalshi).toBe(kalshi)
    expect(kalshi.scopes).toContain('both')
    expect(kalshi.requiresKey).toBe(false)
  })

  it('is available in the catalog with the doc brief attached', () => {
    const venue = getVenue('kalshi')
    expect(venue?.available).toBe(true)
    expect(venue?.capabilities).toContain('trading')
    expect(venue?.docs).toContain('kalshi/KALSHI.md')
  })

  it('is proxy-only: blocked from browser-direct, never in the direct flag keys', () => {
    expect(DIRECT_BLOCKED_VENUES.kalshi).toBe('connections.detail.directBlockedKalshi')
    expect(Object.keys(DIRECT_FLAG_KEYS)).not.toContain('kalshi')
  })
})
