// @vitest-environment node
//
// Pure-logic tests for the browser-safe Saxo Bank mappers in
// app/connections/providers/saxo-bank.ts: symbol normalization, the interval →
// Horizon map, poll cadence, chart-sample mapping (plain OHLC and FX bid/ask
// mid), instrument picking (exact-symbol-first), order-body building and
// position mapping. Bearer transport lives in the proxy and is not exercised
// here.

import { describe, it, expect } from 'vitest'
import {
  saxoSymbol,
  saxoHorizon,
  saxoPollMs,
  mapSaxoCandles,
  pickSaxoInstrument,
  saxoOrderBody,
  mapSaxoOrder,
  mapSaxoPosition
} from '~/connections/providers/saxo-bank'

describe('saxoSymbol', () => {
  it('strips separators and uppercases', () => {
    expect(saxoSymbol('eur/usd')).toBe('EURUSD')
    expect(saxoSymbol('EUR_USD')).toBe('EURUSD')
    expect(saxoSymbol(' gbp-jpy ')).toBe('GBPJPY')
  })

  it('defaults empty input to EURUSD', () => {
    expect(saxoSymbol('')).toBe('EURUSD')
  })
})

describe('saxoHorizon', () => {
  it('maps intervals to minutes', () => {
    expect(saxoHorizon('1m')).toBe(1)
    expect(saxoHorizon('1h')).toBe(60)
    expect(saxoHorizon('1d')).toBe(1440)
    expect(saxoHorizon('1w')).toBe(10080)
  })

  it('falls back to 60 for unmapped or missing input', () => {
    expect(saxoHorizon('3h')).toBe(60)
    expect(saxoHorizon(undefined)).toBe(60)
  })
})

describe('saxoPollMs', () => {
  it('is conservative and slower on higher timeframes (Saxo throttles)', () => {
    expect(saxoPollMs('1m')).toBe(10_000)
    expect(saxoPollMs('1h')).toBe(20_000)
    expect(saxoPollMs('1d')).toBe(30_000)
  })
})

describe('mapSaxoCandles', () => {
  it('maps plain-OHLC samples with volume', () => {
    expect(
      mapSaxoCandles([{ Time: '2024-01-02T10:00:00Z', Open: 10, High: 12, Low: 9, Close: 11, Volume: 5 }])
    ).toEqual([
      { time: Math.floor(Date.parse('2024-01-02T10:00:00Z') / 1000), open: 10, high: 12, low: 9, close: 11, volume: 5 }
    ])
  })

  it('maps FX bid/ask samples to the mid, with 0 volume', () => {
    const [c] = mapSaxoCandles([
      {
        Time: '2024-01-02T10:00:00Z',
        OpenBid: 1.1,
        OpenAsk: 1.2,
        HighBid: 1.3,
        HighAsk: 1.4,
        LowBid: 1.0,
        LowAsk: 1.1,
        CloseBid: 1.2,
        CloseAsk: 1.3
      }
    ])
    expect(c!.open).toBeCloseTo(1.15)
    expect(c!.high).toBeCloseTo(1.35)
    expect(c!.low).toBeCloseTo(1.05)
    expect(c!.close).toBeCloseTo(1.25)
    expect(c!.volume).toBe(0)
  })

  it('drops rows without a parseable Time and tolerates undefined', () => {
    expect(mapSaxoCandles([{ Open: 1, High: 1, Low: 1, Close: 1 }])).toEqual([])
    expect(mapSaxoCandles(undefined)).toEqual([])
  })
})

describe('pickSaxoInstrument', () => {
  const rows = [
    { Identifier: 9, Symbol: 'EURUSD_FWD', AssetType: 'FxForwards' },
    { Identifier: 21, Symbol: 'EURUSD', AssetType: 'FxSpot' }
  ]

  it('prefers the exact symbol match over the first fuzzy hit', () => {
    expect(pickSaxoInstrument(rows, 'EURUSD')?.Identifier).toBe(21)
    expect(pickSaxoInstrument(rows, 'eurusd')?.Identifier).toBe(21)
  })

  it('falls back to the first row, and undefined when empty', () => {
    expect(pickSaxoInstrument(rows, 'GBPUSD')?.Identifier).toBe(9)
    expect(pickSaxoInstrument([], 'EURUSD')).toBeUndefined()
    expect(pickSaxoInstrument(undefined, 'EURUSD')).toBeUndefined()
  })
})

describe('saxoOrderBody', () => {
  it('builds a Buy market order with ManualOrder + AccountKey + DayOrder duration', () => {
    expect(saxoOrderBody({ symbol: 'EURUSD', units: 10_000 }, { uic: 21, accountKey: 'AK' })).toEqual({
      Uic: 21,
      AssetType: 'FxSpot',
      BuySell: 'Buy',
      Amount: 10_000,
      OrderType: 'Market',
      ManualOrder: true,
      AccountKey: 'AK',
      OrderDuration: { DurationType: 'DayOrder' }
    })
  })

  it('builds a Sell limit order with OrderPrice and GoodTillCancel', () => {
    const body = saxoOrderBody({ symbol: 'EURUSD', units: -5000, type: 'limit', price: 1.09 }, { uic: 21, accountKey: 'AK' })
    expect(body.BuySell).toBe('Sell')
    expect(body.OrderPrice).toBe(1.09)
    expect(body.OrderDuration).toEqual({ DurationType: 'GoodTillCancel' })
  })

  it('rejects zero units and a priceless limit order', () => {
    expect(() => saxoOrderBody({ symbol: 'EURUSD', units: 0 }, { uic: 21, accountKey: 'AK' })).toThrow(/non-zero/)
    expect(() => saxoOrderBody({ symbol: 'EURUSD', units: 1, type: 'limit' }, { uic: 21, accountKey: 'AK' })).toThrow(/price/)
  })
})

describe('mapSaxoOrder', () => {
  it('maps an OrderId to pending; nothing to unknown', () => {
    expect(mapSaxoOrder({ OrderId: '5001' }, 'EURUSD', 10_000)).toEqual({
      provider: 'saxo_bank',
      status: 'pending',
      orderId: '5001',
      instrument: 'EURUSD',
      units: 10_000
    })
    expect(mapSaxoOrder({}, 'EURUSD', 1).status).toBe('unknown')
  })
})

describe('mapSaxoPosition', () => {
  it('maps a long FX position with Saxo’s own trade P/L', () => {
    expect(
      mapSaxoPosition({
        PositionBase: { Amount: 10_000, OpenPrice: 1.08, Uic: 21, AssetType: 'FxSpot', AccountKey: 'AK' },
        PositionView: { ProfitLossOnTrade: 42.5 },
        DisplayAndFormat: { Symbol: 'EURUSD', Currency: 'USD' }
      })
    ).toEqual({
      provider: 'saxo_bank',
      symbol: 'EURUSD',
      units: 10_000,
      side: 'long',
      averagePrice: 1.08,
      unrealizedPL: 42.5,
      realizedPL: 0,
      marginUsed: 0
    })
  })

  it('maps a negative Amount to short and falls back to the Uic as symbol', () => {
    const p = mapSaxoPosition({ PositionBase: { Amount: -5000, Uic: 21 } })
    expect(p.side).toBe('short')
    expect(p.symbol).toBe('21')
  })
})
