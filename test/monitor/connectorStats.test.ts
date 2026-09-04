// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest'
import {
  recordConnectorCall,
  recordConnectorTick,
  summarizeConnectors,
  resetConnectorStats,
  venueIdFromDataParams,
  listConnectorCalls,
  type ConnectorCall
} from '~/monitor/connectorStats'

afterEach(() => resetConnectorStats())

function call(over: Partial<ConnectorCall> = {}): ConnectorCall {
  return {
    at: 1_000,
    venueId: 'binance',
    widgetId: 'w1',
    method: 'history',
    ok: true,
    latMs: 40,
    inBytes: 1024,
    outBytes: 64,
    ...over
  }
}

describe('venueIdFromDataParams', () => {
  it('prefers an explicit provider', () => {
    expect(venueIdFromDataParams('history', { provider: 'oanda', symbol: 'EURUSD' })).toBe('oanda')
  })

  it('uses the hostname of a ctx.data.http url', () => {
    expect(venueIdFromDataParams('http', { url: 'https://api.frankfurter.app/latest' })).toBe('api.frankfurter.app')
  })

  it('falls back to http / unknown', () => {
    expect(venueIdFromDataParams('http', { url: 'not a url' })).toBe('http')
    expect(venueIdFromDataParams('history', {})).toBe('unknown')
  })
})

describe('recordConnectorCall / summarizeConnectors', () => {
  it('groups by venue and computes latency tails + error rate', () => {
    recordConnectorCall(call({ latMs: 10 }))
    recordConnectorCall(call({ at: 1_100, latMs: 20 }))
    recordConnectorCall(call({ at: 1_200, latMs: 90, ok: false, inBytes: 0 }))

    const rows = summarizeConnectors(1_200, 60_000)
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    expect(row.venueId).toBe('binance')
    expect(row.reqs).toBe(3)
    expect(row.ok).toBe(2)
    expect(row.fail).toBe(1)
    expect(row.errorRatePct).toBeCloseTo(100 / 3)
    expect(row.latAvg).toBeCloseTo(40)
    expect(row.latP50).toBe(20)
    expect(row.inBytes).toBe(2048)
    expect(row.widgetIds).toEqual(['w1'])
    expect(row.methods).toEqual(['history'])
  })

  it('drops samples outside the window', () => {
    recordConnectorCall(call({ at: 1 }))
    recordConnectorCall(call({ at: 50_000, venueId: 'oanda' }))
    const rows = summarizeConnectors(50_000, 10_000)
    expect(rows.map((r) => r.venueId)).toEqual(['oanda'])
  })

  it('caps the ring so a chatty dashboard cannot grow it unbounded', () => {
    for (let i = 0; i < 600; i++) recordConnectorCall(call({ at: i }))
    expect(listConnectorCalls()).toHaveLength(500)
  })

  it('folds live ticks into the same venue row', () => {
    recordConnectorTick({ venueId: 'binance', widgetId: 'w1', bytes: 128, ok: true })
    recordConnectorTick({ venueId: 'binance', widgetId: 'w2', bytes: 64, ok: true })
    recordConnectorTick({ venueId: 'binance', widgetId: 'w1', bytes: 0, ok: false })
    const rows = summarizeConnectors(Date.now(), 60_000)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.ticks).toBe(3)
    expect(rows[0]!.tickBytes).toBe(192)
    expect(rows[0]!.tickFail).toBe(1)
    expect(rows[0]!.widgetIds.sort()).toEqual(['w1', 'w2'])
  })
})
