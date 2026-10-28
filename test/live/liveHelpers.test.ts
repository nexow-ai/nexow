// @vitest-environment node
// The one HERMETIC file in test/live — no network, no NEXOW_LIVE gate.
//
// It covers the egress-refusal branch, which is the only logic in liveHelpers that
// decides whether a red run is REPORTED or SKIPPED. Getting it wrong in either
// direction costs the suite its meaning: too eager and a dead connector goes
// unnoticed, too narrow and the daily run cries wolf about a runner's region. And it
// cannot be covered by the live tests themselves — they only take that branch on a
// runner the venue happens to block, which is never the machine you are editing on.

import { describe, it, expect } from 'vitest'
import {
  egressRefusedStatus,
  isConnectFailure,
  isEgressRefused,
  isTransientServerError,
  skipIfConnectFailure,
  skipIfEgressRefused,
  skipIfTransientServerError
} from './liveHelpers'

describe('isEgressRefused', () => {
  it('claims only the two statuses that mean "not from this IP"', () => {
    expect(isEgressRefused(403)).toBe(true) // Bybit, from a US cloud IP
    expect(isEgressRefused(451)).toBe(true) // Binance, Unavailable For Legal Reasons
    // Everything else is the venue's problem and must still fail the suite.
    for (const status of [200, 404, 410, 429, 500, 502, 503, 504]) {
      expect(isEgressRefused(status), `${status} must not read as a region block`).toBe(false)
    }
  })
})

describe('egressRefusedStatus', () => {
  it('reads the status out of a thrown error, for library transports', () => {
    // ccxt has no response object — the status only ever exists in the message.
    expect(egressRefusedStatus(new Error('binance GET https://fapi.binance.com/fapi/v1/exchangeInfo 451 Unavailable For Legal Reasons'))).toBe(451)
    expect(egressRefusedStatus(new Error('Bybit market data error 403 for BTCUSDT'))).toBe(403)
    expect(egressRefusedStatus('403 Forbidden')).toBe(403)
  })

  it('does not mistake a neighbouring number for a status', () => {
    expect(egressRefusedStatus(new Error('Market data error 500 for XBT_USDT'))).toBe(0)
    expect(egressRefusedStatus(new Error('no candles since 1451606400'))).toBe(0)
    expect(egressRefusedStatus(null)).toBe(0)
  })
})

describe('skipIfEgressRefused', () => {
  it('skips on a refusal and is a no-op otherwise', (ctx) => {
    const calls: [boolean, string | undefined][] = []
    const fake = { skip: ((c: boolean, note?: string) => { calls.push([c, note]) }) as never }

    skipIfEgressRefused(fake, 'Bybit', 403)
    expect(calls[0]![0]).toBe(true)
    expect(calls[0]![1]).toContain('Bybit')
    expect(calls[0]![1]).toContain('403')

    // 0 is what egressRefusedStatus returns for "not a refusal" — it must not skip.
    skipIfEgressRefused(fake, 'Bybit', 0)
    skipIfEgressRefused(fake, 'Bybit', 503)
    expect(calls.map((c) => c[0])).toEqual([true, false, false])

    // And against the real context: this test reaches its end, so a 0 did nothing.
    skipIfEgressRefused(ctx, 'Bybit', 0)
  })
})

describe('isConnectFailure', () => {
  it('recognises the connect errors GitHub runners see on firewalled hosts', () => {
    const timedOut = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' })
    })
    expect(isConnectFailure(timedOut)).toBe(true)
    expect(isConnectFailure(new Error('ENOENT no such file'))).toBe(false)
    expect(isConnectFailure(null)).toBe(false)
  })
})

describe('isTransientServerError', () => {
  it('covers the 5xx band only', () => {
    expect(isTransientServerError(500)).toBe(true)
    expect(isTransientServerError(503)).toBe(true)
    expect(isTransientServerError(404)).toBe(false)
    expect(isTransientServerError(429)).toBe(false)
  })
})

describe('skipIfConnectFailure / skipIfTransientServerError', () => {
  it('skips only on their own conditions', () => {
    const calls: [boolean, string | undefined][] = []
    const fake = { skip: ((c: boolean, note?: string) => { calls.push([c, note]) }) as never }

    skipIfConnectFailure(fake, 'Jikan', new TypeError('fetch failed'))
    skipIfConnectFailure(fake, 'Jikan', new Error('mapper blew up'))
    skipIfTransientServerError(fake, 'NASA', 500)
    skipIfTransientServerError(fake, 'NASA', 404)
    expect(calls.map((c) => c[0])).toEqual([true, false, true, false])
  })
})
