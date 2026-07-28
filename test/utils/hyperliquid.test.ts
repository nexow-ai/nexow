// @vitest-environment node
//
// Pure-logic tests for the browser-safe Hyperliquid mappers in
// app/connections/providers/hyperliquid.ts: coin/interval normalization, the
// candle-object mapping, wallet-address validation and the clearinghouseState ->
// account/position mapping. No Nuxt environment needed — the `~` alias resolves
// via vitest.config.ts. This venue is fully browser-direct and keyless (no proxy,
// no signing), so the mappers are the whole testable surface.

import { describe, it, expect } from 'vitest'
import {
  hyperliquidCoin,
  hyperliquidInterval,
  hyperliquidIntervalSeconds,
  mapHyperliquidCandles,
  normalizeHyperliquidAddress,
  mapHyperliquidPosition,
  mapHyperliquidAccount
} from '~/connections/providers/hyperliquid'

describe('hyperliquidCoin', () => {
  it('normalizes to the bare uppercase coin, stripping pasted quote/PERP suffixes', () => {
    expect(hyperliquidCoin('btc')).toBe('BTC')
    expect(hyperliquidCoin('BTC-PERP')).toBe('BTC')
    expect(hyperliquidCoin('BTCUSD')).toBe('BTC')
    expect(hyperliquidCoin('ethusdt')).toBe('ETH')
  })

  it('passes spot forms through (pair name uppercased, @index verbatim)', () => {
    expect(hyperliquidCoin('purr/usdc')).toBe('PURR/USDC')
    expect(hyperliquidCoin('@142')).toBe('@142')
  })

  it('defaults empty input to BTC and keeps plain coins intact', () => {
    expect(hyperliquidCoin('')).toBe('BTC')
    expect(hyperliquidCoin('HYPE')).toBe('HYPE')
  })
})

describe('hyperliquidInterval', () => {
  it('accepts the venue tokens verbatim and reports their width', () => {
    expect(hyperliquidInterval('1m')).toBe('1m')
    expect(hyperliquidInterval('4h')).toBe('4h')
    expect(hyperliquidIntervalSeconds('1m')).toBe(60)
    expect(hyperliquidIntervalSeconds('4h')).toBe(14_400)
    expect(hyperliquidIntervalSeconds('1d')).toBe(86_400)
  })

  it('falls back to 1h for unmapped intervals and missing input', () => {
    expect(hyperliquidInterval('7h')).toBe('1h')
    expect(hyperliquidInterval(undefined)).toBe('1h')
    expect(hyperliquidIntervalSeconds('7h')).toBe(3600)
  })
})

describe('mapHyperliquidCandles', () => {
  it('maps candle objects to ascending candles (t ms -> seconds, string OHLCV)', () => {
    const candles = mapHyperliquidCandles([
      { t: 1_700_000_060_000, o: '101', h: '103', l: '100', c: '102', v: '6' },
      { t: 1_700_000_000_000, o: '100', h: '102', l: '99', c: '101', v: '5' }
    ])
    expect(candles).toHaveLength(2)
    expect(candles[0]).toEqual({ time: 1_700_000_000, open: 100, high: 102, low: 99, close: 101, volume: 5 })
    expect(candles[1]!.time).toBe(1_700_000_060)
  })

  it('drops rows with a missing time or non-finite price and tolerates undefined', () => {
    expect(mapHyperliquidCandles([{ o: '1', h: '1', l: '1', c: '1' }])).toEqual([])
    expect(mapHyperliquidCandles([{ t: 1_700_000_000_000, o: 'nope', h: '1', l: '1', c: '1' }])).toEqual([])
    expect(mapHyperliquidCandles(undefined)).toEqual([])
  })
})

describe('normalizeHyperliquidAddress', () => {
  it('lowercases a valid 0x address', () => {
    expect(normalizeHyperliquidAddress('0xABCDEF0123456789abcdef0123456789ABCDEF01')).toBe(
      '0xabcdef0123456789abcdef0123456789abcdef01'
    )
  })

  it('rejects anything that is not a 40-hex-char 0x address', () => {
    expect(() => normalizeHyperliquidAddress('')).toThrow(/wallet address/)
    expect(() => normalizeHyperliquidAddress('0x123')).toThrow(/wallet address/)
    expect(() => normalizeHyperliquidAddress('abcdef0123456789abcdef0123456789abcdef01')).toThrow(/wallet address/)
  })
})

describe('mapHyperliquidPosition', () => {
  it('reads signed units straight from szi', () => {
    const p = mapHyperliquidPosition({ coin: 'BTC', szi: '-0.5', entryPx: '60000', unrealizedPnl: '-25', marginUsed: '600' })
    expect(p).toEqual({
      provider: 'hyperliquid',
      symbol: 'BTC',
      units: -0.5,
      side: 'short',
      averagePrice: 60_000,
      unrealizedPL: -25,
      realizedPL: 0,
      marginUsed: 600
    })
    expect(mapHyperliquidPosition({ coin: 'ETH', szi: '2' }).side).toBe('long')
    expect(mapHyperliquidPosition({ coin: 'ETH', szi: '0' }).side).toBe('flat')
  })
})

describe('mapHyperliquidAccount', () => {
  it('backs cash out of the account value and sums position P&L', () => {
    const summary = mapHyperliquidAccount(
      {
        marginSummary: { accountValue: '1050', totalMarginUsed: '200' },
        withdrawable: '800',
        assetPositions: [
          { position: { coin: 'BTC', szi: '0.1', unrealizedPnl: '40' } },
          { position: { coin: 'ETH', szi: '-1', unrealizedPnl: '10' } },
          { position: { coin: 'SOL', szi: '0' } } // flat legs don't count
        ]
      },
      '0xabc'
    )
    expect(summary).toEqual({
      provider: 'hyperliquid',
      accountId: '0xabc',
      currency: 'USDC',
      balance: 1000,
      nav: 1050,
      unrealizedPL: 50,
      realizedPL: 0,
      marginUsed: 200,
      marginAvailable: 800,
      openPositionCount: 2,
      openTradeCount: 2
    })
  })

  it('maps an unseen wallet to all zeros', () => {
    const summary = mapHyperliquidAccount({}, '0xdef')
    expect(summary.nav).toBe(0)
    expect(summary.balance).toBe(0)
    expect(summary.openPositionCount).toBe(0)
  })
})
