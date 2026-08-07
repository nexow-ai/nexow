// @vitest-environment node
//
// Pure-logic tests for the browser-safe Deribit mappers in
// app/connectors/providers/deribit.ts: instrument/resolution normalization,
// currency (account) selection, order param building, order-result mapping and the
// parallel-array candle zip. No Nuxt environment needed — the `~` alias resolves
// via vitest.config.ts. Anything that needs the network / a token lives in the
// proxy and is not exercised here.

import { describe, it, expect } from 'vitest'
import {
  deribitInstrument,
  deribitResolution,
  deribitResolutionSeconds,
  deribitCurrency,
  deribitOrderParams,
  mapDeribitOrder,
  mapDeribitChart,
  DERIBIT_CURRENCIES
} from '~/connections/providers/deribit'

describe('deribitInstrument', () => {
  it('expands a bare currency to its perpetual', () => {
    expect(deribitInstrument('btc')).toBe('BTC-PERPETUAL')
    expect(deribitInstrument('ETH')).toBe('ETH-PERPETUAL')
  })

  it('passes through instruments that carry their own separators', () => {
    expect(deribitInstrument('BTC-PERPETUAL')).toBe('BTC-PERPETUAL')
    expect(deribitInstrument('btc-29mar24-50000-c')).toBe('BTC-29MAR24-50000-C')
    expect(deribitInstrument('btc_usdc')).toBe('BTC_USDC')
  })

  it('defaults empty input to BTC-PERPETUAL and strips whitespace', () => {
    expect(deribitInstrument('')).toBe('BTC-PERPETUAL')
    expect(deribitInstrument('  BTC-PERPETUAL  ')).toBe('BTC-PERPETUAL')
  })
})

describe('deribitResolution', () => {
  it('maps common intervals to Deribit resolutions', () => {
    expect(deribitResolution('1m')).toBe('1')
    expect(deribitResolution('1h')).toBe('60')
    expect(deribitResolution('1d')).toBe('1D')
  })

  it('defaults to 60 (1h) when no interval is given, and throws on an unsupported one', () => {
    expect(deribitResolution(undefined)).toBe('60')
    // '4h' used to silently return 60 — an hourly chart labelled 4h.
    expect(() => deribitResolution('4h')).toThrow(/does not support the '4h' interval/)
  })

  it('reports the resolution span in seconds (incl. daily)', () => {
    expect(deribitResolutionSeconds('1')).toBe(60)
    expect(deribitResolutionSeconds('60')).toBe(3600)
    expect(deribitResolutionSeconds('1D')).toBe(86_400)
  })
})

describe('deribitCurrency', () => {
  it('reads the selected settlement currency from meta.accountId', () => {
    expect(deribitCurrency({ providerId: 'deribit', apiKey: 'k', meta: { accountId: 'ETH' } })).toBe('ETH')
    expect(deribitCurrency({ providerId: 'deribit', apiKey: 'k', meta: { accountId: 'usdc' } })).toBe('USDC')
  })

  it('defaults to BTC for an unknown or missing account', () => {
    expect(deribitCurrency({ providerId: 'deribit', apiKey: 'k', meta: { accountId: 'DOGE' } })).toBe('BTC')
    expect(deribitCurrency({ providerId: 'deribit', apiKey: 'k', meta: {} })).toBe('BTC')
    expect(deribitCurrency(null)).toBe('BTC')
  })

  it('exposes the four settlement currencies as accounts', () => {
    expect(DERIBIT_CURRENCIES).toEqual(['BTC', 'ETH', 'USDC', 'USDT'])
  })
})

describe('deribitOrderParams', () => {
  it('builds a market order with absolute amount and post_only off', () => {
    expect(deribitOrderParams({ symbol: 'BTC-PERPETUAL', units: 100 })).toEqual({
      instrument_name: 'BTC-PERPETUAL',
      amount: 100,
      type: 'market',
      post_only: false
    })
  })

  it('builds a limit order with price + mapped time_in_force (abs amount for a sell)', () => {
    expect(deribitOrderParams({ symbol: 'eth', units: -2, type: 'limit', price: 3000, tif: 'IOC' })).toEqual({
      instrument_name: 'ETH-PERPETUAL',
      amount: 2,
      type: 'limit',
      post_only: false,
      price: 3000,
      time_in_force: 'immediate_or_cancel'
    })
  })

  it('rejects zero units and a priceless limit order', () => {
    expect(() => deribitOrderParams({ symbol: 'BTC-PERPETUAL', units: 0 })).toThrow(/non-zero/)
    expect(() => deribitOrderParams({ symbol: 'BTC-PERPETUAL', units: 1, type: 'limit' })).toThrow(/price/)
  })
})

describe('mapDeribitOrder', () => {
  it('maps a filled buy: signed units, filled qty, average price', () => {
    expect(
      mapDeribitOrder({
        order_id: 'ETH-12345',
        order_state: 'filled',
        instrument_name: 'ETH-PERPETUAL',
        direction: 'buy',
        amount: 10,
        filled_amount: 10,
        average_price: 3000
      })
    ).toEqual({
      provider: 'deribit',
      status: 'filled',
      orderId: 'ETH-12345',
      instrument: 'ETH-PERPETUAL',
      units: 10,
      price: 3000
    })
  })

  it('signs a sell negative and falls back to the limit price before a fill', () => {
    const r = mapDeribitOrder({
      order_id: '99',
      order_state: 'open',
      instrument_name: 'BTC-PERPETUAL',
      direction: 'sell',
      amount: 50,
      filled_amount: 0,
      average_price: 0,
      price: 60000
    })
    expect(r.status).toBe('pending')
    expect(r.units).toBe(-50)
    expect(r.price).toBe(60000)
  })

  it('maps unknown states to unknown and a missing price to undefined', () => {
    const r = mapDeribitOrder({ order_state: 'weird', direction: 'buy', amount: 1 })
    expect(r.status).toBe('unknown')
    expect(r.price).toBeUndefined()
  })
})

describe('mapDeribitChart', () => {
  it('zips the parallel arrays into ascending candles (ticks ms -> seconds)', () => {
    const candles = mapDeribitChart({
      status: 'ok',
      ticks: [1_700_000_000_000, 1_700_000_060_000],
      open: [100, 101],
      high: [102, 103],
      low: [99, 100],
      close: [101, 102],
      volume: [5, 6]
    })
    expect(candles).toHaveLength(2)
    expect(candles[0]).toEqual({ time: 1_700_000_000, open: 100, high: 102, low: 99, close: 101, volume: 5 })
    expect(candles[1]!.time).toBe(1_700_000_060)
  })

  it('drops rows with a non-finite value and returns [] for no_data', () => {
    const candles = mapDeribitChart({
      status: 'ok',
      ticks: [1_700_000_000_000, 1_700_000_060_000],
      open: [100, Number.NaN],
      high: [102, 103],
      low: [99, 100],
      close: [101, 102],
      volume: [5, 6]
    })
    expect(candles).toHaveLength(1)
    expect(mapDeribitChart({ status: 'no_data', ticks: [] })).toEqual([])
    expect(mapDeribitChart(undefined)).toEqual([])
  })
})
