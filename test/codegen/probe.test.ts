// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  PROBE_RESULT_MAX_CHARS,
  formatProbeFailure,
  formatProbeResult,
  probeHostLabel
} from '~/codegen/probe'

// The probe_url tool result the model reads mid-build. Three executors (Nitro
// route, widgets:build sweep, BYOK browser loop) all format through these
// helpers, so their behaviour IS the tool's contract: real shape shown, real
// status shown, refusals worded as a verdict on the URL.

describe('formatProbeResult', () => {
  it('renders parsed JSON with the status, pretty-printed for shape reading', () => {
    const out = formatProbeResult({ status: 200, data: { rows: [{ a: 1 }] }, text: '{"rows":[{"a":1}]}' })
    expect(out).toContain('HTTP 200 (JSON)')
    expect(out).toContain('"rows"')
    expect(out).toContain('"a": 1')
  })

  it('falls back to the raw text when the body was not JSON', () => {
    const out = formatProbeResult({ status: 200, data: null, text: 'plain,csv,here' })
    expect(out).toContain('HTTP 200 (non-JSON)')
    expect(out).toContain('plain,csv,here')
  })

  it('returns a non-2xx status as an answer, not an error', () => {
    const out = formatProbeResult({ status: 404, data: { message: 'no such page' }, text: '' })
    expect(out).toContain('HTTP 404')
    expect(out).toContain('no such page')
  })

  it('calls out an empty body instead of showing nothing', () => {
    const out = formatProbeResult({ status: 204, data: null, text: '' })
    expect(out).toContain('empty body')
  })

  it('truncates a huge body and says so', () => {
    const big = 'x'.repeat(PROBE_RESULT_MAX_CHARS * 3)
    const out = formatProbeResult({ status: 200, data: null, text: big })
    expect(out.length).toBeLessThan(PROBE_RESULT_MAX_CHARS + 300)
    expect(out).toContain('truncated')
  })
})

describe('formatProbeFailure', () => {
  it('surfaces a plain Error message as a verdict on the URL', () => {
    const out = formatProbeFailure(new Error('The upstream API did not respond in time'))
    expect(out).toContain('Probe failed')
    expect(out).toContain('did not respond in time')
    expect(out).toContain('ctx.data.http()')
  })

  it('unwraps an H3/$fetch error body (data.statusMessage) — the BYOK path', () => {
    const out = formatProbeFailure({ data: { statusMessage: 'That host is not reachable from widgets' } })
    expect(out).toContain('That host is not reachable from widgets')
  })
})

describe('probeHostLabel', () => {
  it('labels by hostname, dropping www', () => {
    expect(probeHostLabel('https://www.api.example.com/v1/x?y=1')).toBe('api.example.com')
    expect(probeHostLabel('https://api.open-meteo.com/v1/forecast')).toBe('api.open-meteo.com')
  })

  it('falls back to a bounded prefix for an unparseable string', () => {
    const label = probeHostLabel('not a url '.repeat(20))
    expect(label.length).toBeLessThanOrEqual(40)
  })
})
