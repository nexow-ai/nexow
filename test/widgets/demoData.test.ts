// Demo market data that rides a published widget.
//
// The promise this suite guards is a PRIVACY one first and a UX one second: what
// travels must be public OHLCV candles and nothing else, and what a reader
// replays must be bounded numbers rather than whatever a hand-crafted artifact
// claims. The UX half — a widget that still animates for a reader without the
// author's connectors — is only worth having if the first half holds.

import { describe, it, expect, beforeEach } from 'vitest'
import {
  demoDataForCode,
  demoHistoryFor,
  demoKey,
  parseWidgetDemoData,
  recordDemoHistory,
  __resetDemoRecordings
} from '~/widgets/demoData'

const CODE = 'export function render(ctx){}'
const OTHER_CODE = 'export function render(ctx){ /* different */ }'

function candles(n: number, from = 0) {
  return Array.from({ length: n }, (_, i) => ({
    time: 1_700_000_000 + (from + i) * 60,
    open: 1.08 + i * 0.0001,
    high: 1.081 + i * 0.0001,
    low: 1.079 + i * 0.0001,
    close: 1.0805 + i * 0.0001,
    volume: 100 + i
  }))
}

const OANDA = { provider: 'oanda', symbol: 'EUR_USD', interval: '5m' }

beforeEach(() => {
  __resetDemoRecordings()
})

describe('recording', () => {
  it('records a history response against the code that asked for it', () => {
    recordDemoHistory(CODE, OANDA, candles(3))
    const demo = demoDataForCode(CODE)
    expect(demo?.history[demoKey(OANDA)]).toHaveLength(3)
  })

  it('keys by code, not by widget: a different widget gets nothing', () => {
    recordDemoHistory(CODE, OANDA, candles(3))
    expect(demoDataForCode(OTHER_CODE)).toBeNull()
  })

  it('publishes nothing when the widget never ran', () => {
    expect(demoDataForCode(CODE)).toBeNull()
    expect(demoDataForCode(null)).toBeNull()
  })

  it('keeps the RECENT past when a widget fetches more than the cap', () => {
    recordDemoHistory(CODE, OANDA, candles(500))
    const kept = demoDataForCode(CODE)!.history[demoKey(OANDA)]!
    expect(kept).toHaveLength(60)
    // The last candle of the source survives — a chart shows the recent end.
    expect(kept[kept.length - 1]!.time).toBe(candles(500)[499]!.time)
  })

  it('bounds the number of series so a symbol-cycling widget cannot grow forever', () => {
    for (let i = 0; i < 12; i++) {
      recordDemoHistory(CODE, { provider: 'oanda', symbol: `SYM_${i}`, interval: '1m' }, candles(2))
    }
    const history = demoDataForCode(CODE)!.history
    expect(Object.keys(history).length).toBeLessThanOrEqual(4)
    // Newest wins: the last symbol fetched is the one a reader replays.
    expect(history[demoKey({ provider: 'oanda', symbol: 'SYM_11', interval: '1m' })]).toBeDefined()
  })

  it('drops non-numeric rows rather than coercing them', () => {
    recordDemoHistory(CODE, OANDA, [
      { time: 1, open: 1, high: 2, low: 0.5, close: 1.5 },
      { time: 2, open: 'oops', high: 2, low: 0.5, close: 1.5 },
      { time: 3, open: 1, high: 2, low: 0.5 }, // no close
      null,
      'not a candle'
    ])
    const kept = demoDataForCode(CODE)!.history[demoKey(OANDA)]!
    expect(kept).toHaveLength(1)
    expect(kept[0]).toEqual({ time: 1, open: 1, high: 2, low: 0.5, close: 1.5 })
  })

  it('records only the numeric candle fields — a payload cannot smuggle extras', () => {
    recordDemoHistory(CODE, OANDA, [
      { time: 1, open: 1, high: 2, low: 0.5, close: 1.5, volume: 9, accountId: 'acct-123', note: 'secret' }
    ])
    const kept = demoDataForCode(CODE)!.history[demoKey(OANDA)]![0]!
    expect(Object.keys(kept).sort()).toEqual(['close', 'high', 'low', 'open', 'time', 'volume'])
  })

  it('ignores an empty or non-array response', () => {
    recordDemoHistory(CODE, OANDA, [])
    recordDemoHistory(CODE, OANDA, null)
    recordDemoHistory(CODE, OANDA, { rows: [] })
    expect(demoDataForCode(CODE)).toBeNull()
  })
})

describe('reading a published payload', () => {
  it('rejects anything that is not a history object', () => {
    expect(parseWidgetDemoData(null)).toBeNull()
    expect(parseWidgetDemoData('nope')).toBeNull()
    expect(parseWidgetDemoData([])).toBeNull()
    expect(parseWidgetDemoData({})).toBeNull()
    expect(parseWidgetDemoData({ history: [] })).toBeNull()
    expect(parseWidgetDemoData({ history: {} })).toBeNull()
  })

  it('bounds a hand-crafted payload to what we would ever have recorded', () => {
    const history: Record<string, unknown> = {}
    for (let i = 0; i < 40; i++) history[`oanda|SYM_${i}|1m`] = candles(1000)
    const parsed = parseWidgetDemoData({ history })!
    expect(Object.keys(parsed.history).length).toBeLessThanOrEqual(6)
    for (const series of Object.values(parsed.history)) {
      expect(series.length).toBeLessThanOrEqual(200)
    }
  })

  it('strips non-numeric fields on the way in, not just on the way out', () => {
    const parsed = parseWidgetDemoData({
      history: { 'oanda|EUR_USD|5m': [{ time: 1, open: 1, high: 2, low: 0.5, close: 1.5, evil: '<script>' }] }
    })!
    expect(Object.keys(parsed.history['oanda|EUR_USD|5m']![0]!)).not.toContain('evil')
  })
})

describe('replay lookup', () => {
  const demo = parseWidgetDemoData({
    history: {
      'oanda|EUR_USD|5m': candles(3),
      'oanda|EUR_USD|1h': candles(4, 100)
    }
  })

  it('prefers the exact provider+symbol+interval', () => {
    expect(demoHistoryFor(demo, OANDA)).toHaveLength(3)
  })

  it('falls back to the same symbol at another interval', () => {
    // A reader's widget may default to a timeframe the author never opened; a
    // 4h chart of 1h candles beats "Connect OANDA".
    expect(demoHistoryFor(demo, { provider: 'oanda', symbol: 'EUR_USD', interval: '4h' })).toHaveLength(3)
  })

  it('falls back to any recorded series as a last resort', () => {
    const found = demoHistoryFor(demo, { provider: 'binance', symbol: 'BTCUSDT', interval: '1m' })
    expect(found?.length).toBeGreaterThan(0)
  })

  it('resolves to nothing when there is no demo at all', () => {
    expect(demoHistoryFor(null, OANDA)).toBeNull()
    expect(demoHistoryFor(undefined, OANDA)).toBeNull()
  })
})
