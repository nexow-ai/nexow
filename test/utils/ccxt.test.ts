// @vitest-environment node
//
// Pure-logic tests for the CCXT connector's helpers in
// app/connections/providers/ccxt.ts: the browser-safe exchange allow-list, the
// timeframe/symbol normalizers, and the OHLCV -> Candle mapping. Deliberately
// does NOT touch the ccxt library itself — the whole point of the lazy
// `await import('ccxt')` is that nothing loads it until a connection is used,
// and these tests prove the pure layer stands alone.

import { describe, it, expect } from 'vitest'
import {
  CCXT_BROWSER_EXCHANGES,
  CCXT_INTERVALS,
  ccxtExchangeOptions,
  ccxtTimeframe,
  ccxtSymbol,
  ccxtPollMs,
  resolveCcxtExchangeId,
  mapCcxtOhlcv
} from '~/connections/providers/ccxt'

describe('resolveCcxtExchangeId', () => {
  it('accepts the CORS-proven exchanges, case-insensitively', () => {
    expect(resolveCcxtExchangeId('binance')).toBe('binance')
    expect(resolveCcxtExchangeId(' OKX ')).toBe('okx')
    expect(resolveCcxtExchangeId('CryptoCom')).toBe('cryptocom')
  })

  it('rejects a missing id with the supported list', () => {
    expect(() => resolveCcxtExchangeId(undefined)).toThrow(new RegExp(CCXT_BROWSER_EXCHANGES.join(', ')))
    expect(() => resolveCcxtExchangeId('')).toThrow(/Exchange ID/i)
  })

  it('rejects CORS-blocked exchanges with the reason and the supported list', () => {
    expect(() => resolveCcxtExchangeId('kucoin')).toThrow(/CORS/i)
    expect(() => resolveCcxtExchangeId('kraken')).toThrow(/dedicated kraken connector/i)
  })
})

describe('ccxtExchangeOptions', () => {
  it('always enables the library rate limiter', () => {
    expect(ccxtExchangeOptions('okx')).toEqual({ enableRateLimit: true })
  })

  it('points binance public REST at the market-data-only host (api.binance.com is 451 from restricted locations)', () => {
    expect(ccxtExchangeOptions('binance')).toEqual({
      enableRateLimit: true,
      urls: { api: { public: 'https://data-api.binance.vision/api/v3' } }
    })
  })
})

describe('ccxtTimeframe', () => {
  it('passes the shared ccxt vocabulary through and defaults the rest to 1h', () => {
    for (const tf of CCXT_INTERVALS) expect(ccxtTimeframe(tf)).toBe(tf)
    expect(ccxtTimeframe('3h')).toBe('1h')
    expect(ccxtTimeframe(undefined)).toBe('1h')
  })

  it('is case-sensitive where ccxt is (1M month vs 1m minute)', () => {
    expect(ccxtTimeframe('1m')).toBe('1m')
    expect(ccxtTimeframe('1M')).toBe('1M')
  })
})

describe('ccxtSymbol', () => {
  it('normalizes separators to the unified BASE/QUOTE form', () => {
    expect(ccxtSymbol('btc/usdt')).toBe('BTC/USDT')
    expect(ccxtSymbol('BTC-USDT')).toBe('BTC/USDT')
    expect(ccxtSymbol('eth_usdt')).toBe('ETH/USDT')
  })

  it('defaults to BTC/USDT and leaves concatenated pairs to ccxt', () => {
    expect(ccxtSymbol(undefined)).toBe('BTC/USDT')
    expect(ccxtSymbol('BTCUSDT')).toBe('BTCUSDT')
  })
})

describe('ccxtPollMs', () => {
  it('polls intraday timeframes faster than daily-and-up', () => {
    expect(ccxtPollMs('1m')).toBe(15_000)
    expect(ccxtPollMs('4h')).toBe(15_000)
    expect(ccxtPollMs('1d')).toBe(60_000)
    expect(ccxtPollMs('1M')).toBe(60_000)
  })
})

describe('mapCcxtOhlcv', () => {
  it('maps [ms, o, h, l, c, v] rows to unix-second candles sorted ascending', () => {
    const candles = mapCcxtOhlcv([
      [1_700_000_060_000, 2, 3, 1, 2.5, 20],
      [1_700_000_000_000, 1, 2, 0.5, 1.5, 10]
    ])
    expect(candles).toEqual([
      { time: 1_700_000_000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
      { time: 1_700_000_060, open: 2, high: 3, low: 1, close: 2.5, volume: 20 }
    ])
  })

  it('drops malformed rows, defaults volume to 0, tolerates undefined', () => {
    const candles = mapCcxtOhlcv([
      [1_700_000_000_000, 1, 2, 0.5, 1.5],
      [null, 1, 2, 0.5, 1.5, 10], // no timestamp
      [1_700_000_060_000, undefined, 2, 0.5, 1.5, 10] // no open
    ])
    expect(candles).toHaveLength(1)
    expect(candles[0]?.volume).toBe(0)
    expect(mapCcxtOhlcv(undefined)).toEqual([])
  })
})
