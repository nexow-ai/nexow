// @vitest-environment node
//
// Pure-logic tests for the browser-safe IQFeed mappers in
// app/connectors/providers/iqfeed.ts: Historical command building, the CSV row ->
// Candle parse (IQFeed's High,Low,Open,Close column order + per-layout volume
// field) and the timestamp parse. Anything that needs the local socket lives in
// the proxy (server/utils/iqfeed.ts) and is not exercised here.

import { describe, it, expect } from 'vitest'
import {
  buildCommand,
  parseRows,
  parseIqTime,
  INTERVAL_SECONDS,
  buildBarWatchCommand,
  parseBarLine,
  type ParsedBar
} from '~/connections/providers/iqfeed'

describe('buildCommand', () => {
  it('builds HIX with a seconds bar size for intraday intervals', () => {
    expect(buildCommand({ symbol: 'aapl', interval: '5m' }, 300, 'REQ')).toEqual({
      command: 'HIX,AAPL,300,300,0,REQ,',
      daily: false
    })
    expect(buildCommand({ symbol: 'MSFT', interval: '1h' }, 100, 'REQ').command).toBe('HIX,MSFT,3600,100,0,REQ,')
  })

  it('falls back to a 1h bar for unmapped intraday intervals', () => {
    expect(buildCommand({ symbol: 'AAPL', interval: '7m' }, 50, 'REQ').command).toBe('HIX,AAPL,3600,50,0,REQ,')
  })

  it('uses HDX/HWX/HMX for daily, weekly and monthly', () => {
    expect(buildCommand({ symbol: 'spy', interval: '1d' }, 250, 'REQ')).toEqual({
      command: 'HDX,SPY,250,0,REQ,',
      daily: true
    })
    expect(buildCommand({ symbol: 'SPY', interval: '1w' }, 60, 'REQ').command).toBe('HWX,SPY,60,0,REQ,')
    expect(buildCommand({ symbol: 'SPY', interval: '1M' }, 24, 'REQ').command).toBe('HMX,SPY,24,0,REQ,')
  })

  it('defaults a missing symbol/interval to AAPL daily and upper-cases the symbol', () => {
    expect(buildCommand({ symbol: '' }, 1, 'V')).toEqual({ command: 'HDX,AAPL,1,0,V,', daily: true })
  })
})

describe('parseRows', () => {
  it('parses interval rows in IQFeed High,Low,Open,Close order using the per-bar volume', () => {
    // [DateTime, High, Low, Open, Close, TotalVolume, PeriodVolume, NumTrades]
    const candles = parseRows(['2024-01-02 09:30:00,102,99,100,101,5000,1200,42'], false)
    expect(candles).toEqual([
      { time: parseIqTime('2024-01-02 09:30:00'), open: 100, high: 102, low: 99, close: 101, volume: 1200 }
    ])
  })

  it('parses daily rows using the period-volume field (open interest ignored)', () => {
    // [Date, High, Low, Open, Close, PeriodVolume, OpenInterest]
    const candles = parseRows(['2024-01-02,210,198,200,205,9000,0'], true)
    expect(candles[0]).toEqual({
      time: parseIqTime('2024-01-02'),
      open: 200,
      high: 210,
      low: 198,
      close: 205,
      volume: 9000
    })
  })

  it('sorts ascending and drops rows with a non-finite field', () => {
    const candles = parseRows(
      ['2024-01-03,2,1,1,2,10,0', '2024-01-02,2,1,1,2,10,0', '2024-01-04,x,1,1,2,10,0'],
      true
    )
    expect(candles.map((c) => c.time)).toEqual([parseIqTime('2024-01-02'), parseIqTime('2024-01-03')])
  })
})

describe('parseIqTime', () => {
  it('reads date-time and date-only stamps as UTC seconds', () => {
    expect(parseIqTime('2024-01-02 00:00:00')).toBe(parseIqTime('2024-01-02'))
    expect(parseIqTime('1970-01-01 00:01:00')).toBe(60)
    expect(parseIqTime('1970-01-02')).toBe(86_400)
  })

  it('returns NaN for empty input', () => {
    expect(Number.isNaN(parseIqTime(''))).toBe(true)
  })
})

describe('INTERVAL_SECONDS', () => {
  it('covers the intraday intervals the adapter advertises', () => {
    expect(INTERVAL_SECONDS).toMatchObject({ '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400 })
  })
})

describe('buildBarWatchCommand', () => {
  it('builds a BW watch with backfill + 1s updates and upper-cases the symbol', () => {
    expect(buildBarWatchCommand('aapl', 60, 'NEXOWBAR')).toBe('BW,AAPL,60,,,1,,,NEXOWBAR,s,,1')
  })
})

describe('parseBarLine', () => {
  // Streaming bars are Open,High,Low,Close (the OPPOSITE of historical HLOC), with
  // period volume at field 9: ReqID,B{H,C,U},Symbol,DateTime,O,H,L,C,TotVol,PrdVol,Trades
  it('parses a forming-bar (BU) update in OHLC order using period volume', () => {
    const parsed = parseBarLine('NEXOWBAR,BU,AAPL,2024-01-02 09:30:00,100,102,99,101,5000,1200,42') as ParsedBar
    expect(parsed.barType).toBe('U')
    expect(parsed.candle).toEqual({
      time: parseIqTime('2024-01-02 09:30:00'),
      open: 100,
      high: 102,
      low: 99,
      close: 101,
      volume: 1200
    })
  })

  it('reads the bar-type tag for completed (BC) and history (BH) bars', () => {
    expect((parseBarLine('R,BC,AAPL,2024-01-02 09:31:00,1,2,1,2,1,1,1') as ParsedBar).barType).toBe('C')
    expect((parseBarLine('R,BH,AAPL,2024-01-02 09:29:00,1,2,1,2,1,1,1') as ParsedBar).barType).toBe('H')
  })

  it('handles a bar line with no request-id prefix', () => {
    const parsed = parseBarLine('BU,AAPL,2024-01-02 09:30:00,100,102,99,101,5000,1200,42') as ParsedBar
    expect(parsed.candle.open).toBe(100)
    expect(parsed.candle.volume).toBe(1200)
  })

  it('flags an invalid-symbol (n) notification', () => {
    expect(parseBarLine('n,BOGUS')).toEqual({ invalid: 'BOGUS' })
  })

  it('returns null for system lines and unparseable input', () => {
    expect(parseBarLine('S,CURRENT PROTOCOL,6.2')).toBeNull()
    expect(parseBarLine('')).toBeNull()
    expect(parseBarLine('NEXOWBAR,BU,AAPL,2024-01-02 09:30:00,x,102,99,101,0,0,0')).toBeNull()
  })
})
