// @vitest-environment node
//
// Pure-logic tests for the LMAX Public Data API helpers shared by the two LMAX
// venues (app/connectors/providers/lib/lmaxApi.ts) and the thin adapters built on
// them. No Nuxt environment needed — the `~` alias still resolves (vitest.config).

import { describe, it, expect } from 'vitest'
import {
  foldTickIntoCandle,
  lmaxBucketStart,
  lmaxInstrumentId,
  lmaxIntervalSeconds,
  lmaxTickerPrice,
  seedCandlesFromTicker,
  wsTickerPrice
} from '~/connectors/providers/lib/lmaxApi'
import { lmax } from '~/connectors/providers/lmax'
import { lmaxDigital } from '~/connectors/providers/lmax-digital'
import { PROVIDERS } from '~/connectors'

describe('lmaxInstrumentId', () => {
  it('normalizes separators to a lowercase hyphen slug', () => {
    expect(lmaxInstrumentId('EUR/USD', 'eur-usd')).toBe('eur-usd')
    expect(lmaxInstrumentId('btc_usd', 'btc-usd')).toBe('btc-usd')
    expect(lmaxInstrumentId('ETH-BTC', 'btc-usd')).toBe('eth-btc')
    expect(lmaxInstrumentId('USD JPY', 'eur-usd')).toBe('usd-jpy')
  })

  it('splits a bare 6-letter FX token 3/3', () => {
    expect(lmaxInstrumentId('eurusd', 'eur-usd')).toBe('eur-usd')
    expect(lmaxInstrumentId('BTCUSD', 'btc-usd')).toBe('btc-usd')
  })

  it('falls back to the venue default for empty input', () => {
    expect(lmaxInstrumentId('', 'btc-usd')).toBe('btc-usd')
  })
})

describe('lmaxIntervalSeconds', () => {
  it('maps intervals to bucket seconds, defaulting to 1h', () => {
    expect(lmaxIntervalSeconds('1m')).toBe(60)
    expect(lmaxIntervalSeconds('1h')).toBe(3600)
    expect(lmaxIntervalSeconds('1d')).toBe(86400)
    expect(lmaxIntervalSeconds('nope')).toBe(3600)
    expect(lmaxIntervalSeconds(undefined)).toBe(3600)
  })
})

describe('lmaxBucketStart + foldTickIntoCandle', () => {
  it('buckets a timestamp to the start of its interval', () => {
    expect(lmaxBucketStart(3600 * 13 + 37 * 60 + 20, 3600)).toBe(3600 * 13)
    expect(lmaxBucketStart(125, 60)).toBe(120)
  })

  it('synthesizes a live candle from ticks, rolling at the bucket boundary', () => {
    const iv = 60
    let c = foldTickIntoCandle(null, 100, 70, iv)
    expect(c).toEqual({ time: 60, open: 100, high: 100, low: 100, close: 100, volume: 0 })
    c = foldTickIntoCandle(c, 105, 80, iv)
    c = foldTickIntoCandle(c, 95, 90, iv)
    expect(c).toEqual({ time: 60, open: 100, high: 105, low: 95, close: 95, volume: 0 })
    // A tick in the next bucket (t=130 → start 120) opens a fresh candle.
    c = foldTickIntoCandle(c, 98, 130, iv)
    expect(c).toEqual({ time: 120, open: 98, high: 98, low: 98, close: 98, volume: 0 })
  })
})

describe('lmaxTickerPrice', () => {
  it('prefers last_price, falls back to the bid/ask mid', () => {
    expect(lmaxTickerPrice({ last_price: '58709.87', best_bid: '1', best_ask: '2' })).toBe(58709.87)
    expect(lmaxTickerPrice({ best_bid: '10', best_ask: '12' })).toBe(11)
    expect(lmaxTickerPrice({ best_bid: '10' })).toBe(10)
    expect(lmaxTickerPrice({})).toBeUndefined()
  })
})

describe('seedCandlesFromTicker', () => {
  const ticker = { session_open: '100', session_high: '110', session_low: '90', last_price: '105' }

  it('builds a real session OHLC bar for day+ intervals', () => {
    const [c] = seedCandlesFromTicker(ticker, 86400, 86400 * 5 + 10)
    expect(c).toMatchObject({ time: 86400 * 5, open: 100, high: 110, low: 90, close: 105 })
  })

  it('seeds a flat bar at the last price for intraday intervals', () => {
    const [c] = seedCandlesFromTicker(ticker, 3600, 3600 * 4 + 10)
    expect(c).toEqual({ time: 3600 * 4, open: 105, high: 105, low: 105, close: 105, volume: 0 })
  })

  it('returns no candle when the ticker carries no usable price', () => {
    expect(seedCandlesFromTicker({}, 3600, 1000)).toEqual([])
  })
})

describe('wsTickerPrice', () => {
  it('extracts the matching instrument price from assorted frame shapes', () => {
    expect(wsTickerPrice({ type: 'TICKER', instrument_id: 'btc-usd', last_price: '58709.87' }, 'btc-usd')).toBe(58709.87)
    // Nested wrapper objects.
    expect(wsTickerPrice({ body: { instrument_id: 'btc-usd', last_price: '100' } }, 'btc-usd')).toBe(100)
    // Array of tickers — pick the matching instrument.
    expect(
      wsTickerPrice([{ instrument_id: 'eth-usd', last_price: '1' }, { instrument_id: 'btc-usd', last_price: '2' }], 'btc-usd')
    ).toBe(2)
    // Bid/ask mid fallback inside a channel wrapper.
    expect(wsTickerPrice({ channels: [{ instrument_id: 'btc-usd', best_bid: '10', best_ask: '12' }] }, 'btc-usd')).toBe(11)
  })

  it('ignores non-matching instruments and control frames', () => {
    expect(wsTickerPrice({ instrument_id: 'eth-usd', last_price: '1' }, 'btc-usd')).toBeUndefined()
    expect(wsTickerPrice({ type: 'SUBSCRIPTIONS', channels: [] }, 'btc-usd')).toBeUndefined()
    expect(wsTickerPrice('not-json', 'btc-usd')).toBeUndefined()
  })
})

describe('LMAX provider adapters', () => {
  it('LMAX Exchange is a keyless, data-only FX provider', () => {
    expect(lmax.id).toBe('lmax')
    expect(lmax.name).toBe('LMAX Exchange')
    expect(lmax.requiresKey).toBe(false)
    expect(lmax.scopes).toEqual(['data'])
    expect(lmax.spec?.symbolExamples).toContain('eur-usd')
    expect(typeof lmax.fetchHistory).toBe('function')
    expect(typeof lmax.subscribe).toBe('function')
    // Data-only: no trading surface.
    expect(lmax.placeOrder).toBeUndefined()
  })

  it('LMAX Digital is a keyless, data-only crypto provider', () => {
    expect(lmaxDigital.id).toBe('lmax_digital')
    expect(lmaxDigital.name).toBe('LMAX Digital')
    expect(lmaxDigital.requiresKey).toBe(false)
    expect(lmaxDigital.scopes).toEqual(['data'])
    expect(lmaxDigital.spec?.symbolExamples).toContain('btc-usd')
    expect(lmaxDigital.placeOrder).toBeUndefined()
  })

  it('both are registered in the provider registry', () => {
    expect(PROVIDERS.lmax).toBe(lmax)
    expect(PROVIDERS.lmax_digital).toBe(lmaxDigital)
  })
})
