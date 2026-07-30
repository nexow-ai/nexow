// @vitest-environment node
//
// Pure-logic tests for the Dome connector's mappers in
// app/connections/providers/dome.ts: the polymarket/kalshi symbol parse, the
// granularity snap + window caps, outcome-tuple picking, and the dollars-first
// candle mapping. The keyed proxy transport (x-api-key, server-side) is
// integration-only and not exercised here.

import { describe, it, expect } from 'vitest'
import {
  DOME_INTERVALS,
  domeGranularity,
  domePollMs,
  parseDomeSymbol,
  pickDomeTuple,
  mapDomeCandles,
  type DomeCandleTuple
} from '~/connections/providers/dome'

const CID = '0x6876ac2b6174778c973c118aac287c49057c4d5360f896729209fe985a2c07fb'

describe('parseDomeSymbol', () => {
  it('reads a 0x condition id (lower-cased) with an optional outcome', () => {
    expect(parseDomeSymbol(CID.toUpperCase().replace('0X', '0x'))).toEqual({
      platform: 'polymarket',
      conditionId: CID,
      outcome: undefined
    })
    expect(parseDomeSymbol(`${CID}:No`)).toMatchObject({ conditionId: CID, outcome: 'No' })
    expect(parseDomeSymbol(`polymarket:${CID}#1`)).toMatchObject({ conditionId: CID, outcome: '1' })
  })

  it('reads anything non-0x as a polymarket slug needing resolution', () => {
    expect(parseDomeSymbol('presidential-election-winner-2028:Yes')).toEqual({
      platform: 'polymarket',
      slug: 'presidential-election-winner-2028',
      outcome: 'Yes'
    })
  })

  it('reads kalshi:TICKER (upper-cased) and rejects empty forms', () => {
    expect(parseDomeSymbol('kalshi:kxbtcd-25jun3017-t100000')).toEqual({
      platform: 'kalshi',
      ticker: 'KXBTCD-25JUN3017-T100000'
    })
    expect(() => parseDomeSymbol('')).toThrow(/condition id|slug|kalshi/i)
    expect(() => parseDomeSymbol('kalshi:')).toThrow(/ticker/i)
  })
})

describe('domeGranularity', () => {
  it('maps the three native granularities with their upstream window caps', () => {
    expect(domeGranularity('1m')).toEqual({ minutes: 1, maxWindowSec: 7 * 86400 })
    expect(domeGranularity('1h')).toEqual({ minutes: 60, maxWindowSec: 30 * 86400 })
    expect(domeGranularity('1d')).toEqual({ minutes: 1440, maxWindowSec: 365 * 86400 })
  })

  it('snaps unsupported intervals to the nearest bucket (the kalshi model)', () => {
    expect(domeGranularity('5m').minutes).toBe(60)
    expect(domeGranularity('1w').minutes).toBe(1440)
    expect(domeGranularity(undefined).minutes).toBe(60)
  })

  it('advertises exactly the native set and polls minute charts fastest', () => {
    expect(DOME_INTERVALS).toEqual(['1m', '1h', '1d'])
    expect(domePollMs('1m')).toBe(15_000)
    expect(domePollMs('1d')).toBe(60_000)
  })
})

describe('pickDomeTuple', () => {
  const yes: DomeCandleTuple = [[{ end_period_ts: 1 }], { token_id: '111', side: 'Yes' }]
  const no: DomeCandleTuple = [[{ end_period_ts: 2 }], { token_id: '222', side: 'No' }]

  it('defaults to the first outcome and matches side labels case-insensitively', () => {
    expect(pickDomeTuple([yes, no])).toBe(yes[0])
    expect(pickDomeTuple([yes, no], 'no')).toBe(no[0])
  })

  it('selects by index, applies the yes/no positional fallback, and lists sides otherwise', () => {
    expect(pickDomeTuple([yes, no], '1')).toBe(no[0])
    const up: DomeCandleTuple = [[{ end_period_ts: 3 }], { token_id: '333', side: 'Up' }]
    const down: DomeCandleTuple = [[{ end_period_ts: 4 }], { token_id: '444', side: 'Down' }]
    expect(pickDomeTuple([up, down], 'yes')).toBe(up[0])
    expect(() => pickDomeTuple([up, down], 'Sideways')).toThrow(/Up, Down/)
    expect(() => pickDomeTuple([], undefined)).toThrow(/no candlesticks/i)
  })
})

describe('mapDomeCandles', () => {
  it('prefers the *_dollars strings over bare numbers floored to 0', () => {
    const candles = mapDomeCandles([
      {
        end_period_ts: 1_727_827_200,
        volume: 8_456_498,
        price: {
          open: 0,
          high: 0,
          low: 0,
          close: 0,
          open_dollars: '0.0049',
          high_dollars: '0.0049',
          low_dollars: '0.0048',
          close_dollars: '0.0048'
        }
      }
    ])
    expect(candles).toEqual([
      { time: 1_727_827_200, open: 0.0049, high: 0.0049, low: 0.0048, close: 0.0048, volume: 8_456_498 }
    ])
  })

  it('falls back to the yes bid/ask midpoint in untraded periods', () => {
    const candles = mapDomeCandles([
      {
        end_period_ts: 1_727_827_260,
        price: null,
        yes_bid: { open: 0.4, high: 0.4, low: 0.4, close: 0.4 },
        yes_ask: { open: 0.6, high: 0.6, low: 0.6, close: 0.6 }
      }
    ])
    expect(candles[0]).toMatchObject({ open: 0.5, close: 0.5, volume: 0 })
  })

  it('drops periods with nothing traded or quoted, sorts ascending', () => {
    const candles = mapDomeCandles([
      { end_period_ts: 2, price: { open: 0.2, high: 0.2, low: 0.2, close: 0.2 } },
      { end_period_ts: 1, price: { open: 0.1, high: 0.1, low: 0.1, close: 0.1 } },
      { end_period_ts: 3, price: null, yes_bid: null, yes_ask: null },
      { price: { open: 0.1, high: 0.1, low: 0.1, close: 0.1 } } // no time
    ])
    expect(candles.map((c) => c.time)).toEqual([1, 2])
    expect(mapDomeCandles(undefined)).toEqual([])
  })
})
