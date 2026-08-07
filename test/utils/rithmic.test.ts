// @vitest-environment node
//
// Pure-logic tests for the browser-safe Rithmic mappers in
// app/connectors/providers/rithmic.ts: symbol/exchange parsing, front-month
// detection, interval -> bar type, the replay-window sizing, bar -> Candle, and
// order arg building. Anything that touches the protobuf WebSocket lives in the
// proxy (server/utils/rithmic.ts) and is not exercised here.

import { describe, it, expect } from 'vitest'
import {
  isDatedContract,
  parseRithmicSymbol,
  rithmicBar,
  replayWindowSeconds,
  mapRithmicBars,
  rithmicOrderArgs
} from '~/connections/providers/rithmic'

describe('isDatedContract', () => {
  it('recognizes month+year contract codes', () => {
    expect(isDatedContract('ESM5')).toBe(true)
    expect(isDatedContract('ESM25')).toBe(true)
    expect(isDatedContract('CLZ5')).toBe(true)
    expect(isDatedContract('ZNH6')).toBe(true)
  })
  it('treats roots and lookalikes as NOT dated', () => {
    expect(isDatedContract('ES')).toBe(false)
    expect(isDatedContract('MES')).toBe(false) // ends in a month letter but no year
    expect(isDatedContract('ZN')).toBe(false)
    expect(isDatedContract('6E')).toBe(false)
    expect(isDatedContract('M2K')).toBe(false) // ends in a letter
  })
})

describe('parseRithmicSymbol', () => {
  it('splits SYMBOL.EXCH and EXCH:SYMBOL', () => {
    expect(parseRithmicSymbol('ESM5.CME')).toEqual({ symbol: 'ESM5', exchange: 'CME' })
    expect(parseRithmicSymbol('CME:ESM5')).toEqual({ symbol: 'ESM5', exchange: 'CME' })
    expect(parseRithmicSymbol('cl.nymex')).toEqual({ symbol: 'CL', exchange: 'NYMEX' })
  })
  it('infers the exchange from the root for a bare symbol', () => {
    expect(parseRithmicSymbol('ES')).toEqual({ symbol: 'ES', exchange: 'CME' })
    expect(parseRithmicSymbol('cl')).toEqual({ symbol: 'CL', exchange: 'NYMEX' })
    expect(parseRithmicSymbol('zn')).toEqual({ symbol: 'ZN', exchange: 'CBOT' })
    expect(parseRithmicSymbol('GC')).toEqual({ symbol: 'GC', exchange: 'COMEX' })
    // dated bare symbol keeps the dated code, infers exchange from its root
    expect(parseRithmicSymbol('ESM5')).toEqual({ symbol: 'ESM5', exchange: 'CME' })
  })
  it('defaults an unknown root to CME and rejects empty input', () => {
    expect(parseRithmicSymbol('XYZ')).toEqual({ symbol: 'XYZ', exchange: 'CME' })
    expect(() => parseRithmicSymbol('')).toThrow()
  })
})

describe('rithmicBar', () => {
  it('maps intraday intervals to MINUTE_BAR with the right period', () => {
    expect(rithmicBar('1m')).toEqual({ barType: 2, period: 1, seconds: 60 })
    expect(rithmicBar('1h')).toEqual({ barType: 2, period: 60, seconds: 3600 })
    expect(rithmicBar('4h')).toEqual({ barType: 2, period: 240, seconds: 14400 })
  })
  it('maps daily and weekly to their own bar types', () => {
    expect(rithmicBar('1d')).toEqual({ barType: 3, period: 1, seconds: 86400 })
    expect(rithmicBar('1w')).toEqual({ barType: 4, period: 1, seconds: 604800 })
  })
  it('defaults to 1h with no interval, and throws on an unsupported one', () => {
    expect(rithmicBar(undefined)).toEqual(rithmicBar('1h'))
    expect(() => rithmicBar('7m')).toThrow(/does not support the '7m' interval/)
  })
})

describe('replayWindowSeconds', () => {
  it('over-requests intraday windows by 2.5x to survive session gaps', () => {
    expect(replayWindowSeconds('1m', 300)).toBe(60 * 300 * 2.5)
  })
  it('uses a tighter 1.6x pad for daily/weekly', () => {
    expect(replayWindowSeconds('1d', 100)).toBe(86_400 * 100 * 1.6)
    expect(replayWindowSeconds('1w', 10)).toBe(604_800 * 10 * 1.6)
  })
})

describe('mapRithmicBars', () => {
  it('maps numeric bars, sorts ascending and drops non-finite rows', () => {
    const candles = mapRithmicBars([
      { time: 300, open: 3, high: 4, low: 2, close: 3.5, volume: 9 },
      { time: 100, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
      { time: 200, open: NaN, high: 2, low: 1, close: 1.5, volume: 1 }
    ])
    expect(candles.map((c) => c.time)).toEqual([100, 300])
    expect(candles[0]).toEqual({ time: 100, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 })
  })
})

describe('rithmicOrderArgs', () => {
  it('maps a signed market buy', () => {
    expect(rithmicOrderArgs({ symbol: 'ES', units: 2, type: 'market' })).toEqual({
      quantity: 2,
      transactionType: 1, // BUY
      priceType: 2, // MARKET
      duration: 1, // DAY
      price: undefined
    })
  })
  it('maps a signed limit sell with a TIF', () => {
    expect(rithmicOrderArgs({ symbol: 'ES', units: -3, type: 'limit', price: 5000, tif: 'GTC' })).toEqual({
      quantity: 3,
      transactionType: 2, // SELL
      priceType: 1, // LIMIT
      duration: 2, // GTC
      price: 5000
    })
  })
  it('maps IOC/FOK time-in-force', () => {
    expect(rithmicOrderArgs({ symbol: 'ES', units: 1, type: 'market', tif: 'IOC' }).duration).toBe(3)
    expect(rithmicOrderArgs({ symbol: 'ES', units: 1, type: 'market', tif: 'FOK' }).duration).toBe(4)
  })
  it('rejects zero units and a limit order without a price', () => {
    expect(() => rithmicOrderArgs({ symbol: 'ES', units: 0 })).toThrow()
    expect(() => rithmicOrderArgs({ symbol: 'ES', units: 1, type: 'limit' })).toThrow()
  })
})
