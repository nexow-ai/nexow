// @vitest-environment node
//
// The mobile frame's connector journal events: named steps with a status, never a
// secret — the app shows them on screen.

import { describe, it, expect } from 'vitest'
import { errorStatus, redactDetail, sanitizeDiagEvent } from '~/connections/mobileDiagnostics'

describe('mobile connector diagnostics', () => {
  it('masks bearer tokens and long opaque runs in free text', () => {
    const text = redactDetail('OANDA said 401 for Bearer abc.def and key 0123456789abcdef0123456789abcdef-xyz')
    expect(text).toBe('OANDA said 401 for Bearer … and key …')
  })

  it('bounds the length of a detail', () => {
    expect(redactDetail('word '.repeat(100)).length).toBeLessThanOrEqual(160)
  })

  it('keeps only known fields, each of the right shape', () => {
    const event = sanitizeDiagEvent({
      step: 'call',
      ok: true,
      venue: 'oanda',
      method: 'history',
      status: 200.4,
      latMs: Number.NaN,
      venues: ['oanda', 'not a venue id!', 'finnhub'],
      // @ts-expect-error — an unexpected field from a careless caller is dropped
      apiKey: 'secret'
    })
    expect(event).toEqual({ step: 'call', ok: true, venue: 'oanda', method: 'history', status: 200, venues: ['oanda', 'finnhub'] })
  })

  it('reads the status from ofetch and h3 errors', () => {
    expect(errorStatus({ statusCode: 403 })).toBe(403)
    expect(errorStatus({ response: { status: 502 } })).toBe(502)
    expect(errorStatus(new Error('x'))).toBeUndefined()
  })
})
