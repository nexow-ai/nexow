// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  PROBE_RESULT_MAX_CHARS,
  buildVerifierRepairPrompt,
  unprobedTreeWarning,
  extractHttpCallUrls,
  formatProbeFailure,
  formatProbeResult,
  looksBinary,
  probeHostLabel,
  probeIssue,
  probeRequestFrom,
  unprobedHttpUrls,
  writeWidgetToolResult
} from '~/codegen/probe'

// The probe_url tool result the model reads mid-build. Three executors (Nitro
// route, widgets:build sweep, BYOK browser loop) all format through these
// helpers, so their behaviour IS the tool's contract: real shape shown, real
// status shown, refusals worded as a verdict on the URL.

describe('probeRequestFrom', () => {
  it('defaults to a plain GET reading JSON', () => {
    expect(probeRequestFrom({ url: 'https://api.example.com/x' }))
      .toEqual({ url: 'https://api.example.com/x', as: 'json' })
    expect(probeRequestFrom({ url: 'https://api.example.com/x', as: 'text' }).as).toBe('text')
    // Anything that is not POST is a GET — no method field reaches the proxy.
    expect(probeRequestFrom({ url: 'https://a.co/x', method: 'DELETE' }).method).toBeUndefined()
  })

  it('passes the model\'s string headers through for the proxy to filter', () => {
    // LiveTrail answers 404 "X-Tenant not provided" without it, so a build that could
    // not send it probed in circles and never wrote a widget.
    expect(probeRequestFrom({
      url: 'https://api.v3.livetrail.net/api/events/runners/273',
      headers: { 'X-Tenant': 'mallorcabyutmb_2026', bogus: 42 }
    })).toEqual({
      url: 'https://api.v3.livetrail.net/api/events/runners/273',
      as: 'json',
      headers: { 'X-Tenant': 'mallorcabyutmb_2026' }
    })
    expect(probeRequestFrom({ url: 'https://a.co/x', headers: ['nope'] }).headers).toBeUndefined()
    // A POST keeps them alongside its content type.
    expect(probeRequestFrom({ url: 'https://a.co/q', method: 'POST', body: '{}', headers: { 'x-tenant': 't' } }).headers)
      .toEqual({ 'x-tenant': 't', 'content-type': 'application/json' })
  })

  it('carries a POST query body verbatim with its content type', () => {
    // The whole point: a SPARQL/Overpass query cannot be GET-probed, and re-encoding
    // it as JSON would make the endpoint reject it.
    const sparql = 'SELECT ?x WHERE { wd:Q42 rdfs:label ?x } LIMIT 1'
    expect(probeRequestFrom({
      url: 'https://query.wikidata.org/sparql',
      method: 'post',
      body: sparql,
      contentType: 'application/sparql-query'
    })).toEqual({
      url: 'https://query.wikidata.org/sparql',
      as: 'json',
      method: 'POST',
      body: sparql,
      headers: { 'content-type': 'application/sparql-query' }
    })
  })

  it('falls back to JSON for a POST that states no content type', () => {
    const req = probeRequestFrom({ url: 'https://api.example.com/graphql', method: 'POST', body: '{"query":"{ a }"}' })
    expect(req.headers).toEqual({ 'content-type': 'application/json' })
  })

  it('JSON-encodes a non-string body rather than sending [object Object]', () => {
    const req = probeRequestFrom({ url: 'https://api.example.com/graphql', method: 'POST', body: { query: '{ a }' } })
    expect(req.body).toBe('{"query":"{ a }"}')
  })
})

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

describe('unprobedHttpUrls / extractHttpCallUrls (the write_widget probe check)', () => {
  const code = `
    export async function render(ctx) {
      const { createChart } = await import('https://esm.sh/lightweight-charts@4')
      const geo = await ctx.data.http({ url: 'https://geocoding-api.open-meteo.com/v1/search?name=Madrid&count=1' })
      const wx = await ctx.data.http({ url: \`https://api.open-meteo.com/v1/forecast?latitude=\${lat}&longitude=\${lon}\` })
      const img = ctx.image('https://upload.wikimedia.org/pic.jpg')
    }`

  it('finds only ctx.data.http() endpoints — never CDN imports or image URLs', () => {
    const urls = extractHttpCallUrls(code)
    expect(urls.some((u) => u.startsWith('https://geocoding-api.open-meteo.com/v1/search'))).toBe(true)
    expect(urls.some((u) => u.startsWith('https://api.open-meteo.com/v1/forecast'))).toBe(true)
    expect(urls.some((u) => u.includes('esm.sh'))).toBe(false)
    expect(urls.some((u) => u.includes('wikimedia'))).toBe(false)
  })

  it('a probe covers the same endpoint even when query params (or template tails) differ', () => {
    const unprobed = unprobedHttpUrls(code, [
      'https://geocoding-api.open-meteo.com/v1/search?name=Berlin&count=5',
      'https://api.open-meteo.com/v1/forecast?latitude=52.5&longitude=13.4&current=temperature_2m'
    ])
    expect(unprobed).toEqual([])
  })

  it('flags endpoints no probe touched', () => {
    const unprobed = unprobedHttpUrls(code, ['https://api.frankfurter.dev/v1/latest'])
    expect(unprobed).toHaveLength(2)
  })
})

describe('writeWidgetToolResult', () => {
  it('keeps the exact historical acknowledgement when everything was verified', () => {
    expect(writeWidgetToolResult([], false)).toBe(
      'Widget saved. It is now rendering in the panel. Now tell the user briefly what you built or changed.'
    )
  })

  it('directs the model to probe unverified endpoints, once', () => {
    const first = writeWidgetToolResult(['https://x.example/api'], false)
    expect(first).toContain('never probed')
    expect(first).toContain('https://x.example/api')
    expect(first).toContain('probe_url')
    // Second write with the same gap: plain acknowledgement, no nag loop.
    expect(writeWidgetToolResult(['https://x.example/api'], true)).not.toContain('never probed')
  })
})

// The verifier's pure pieces: reading a formatted probe result back into a
// verdict, and phrasing the automatic in-turn repair message. String-level on
// purpose — the verifier judges exactly what the model was shown.

describe('probeIssue', () => {
  it('passes a 2xx probe (null verdict)', () => {
    expect(probeIssue('https://api.x.com/v1', 'HTTP 200 (JSON)\n{"ok":true}')).toBeNull()
  })

  it('flags a 4xx/5xx with the status and a slice of the probe output', () => {
    const issue = probeIssue('https://api.x.com/v1', 'HTTP 404 (JSON)\n{"error":"no such route"}')
    expect(issue).toContain('https://api.x.com/v1')
    expect(issue).toContain('HTTP 404')
    expect(issue).toContain('no such route')
    expect(probeIssue('https://api.x.com/v1', 'HTTP 500 (non-JSON)\noops')).toContain('HTTP 500')
  })

  it('flags the empty-body wording (formatProbeResult has no body to show)', () => {
    const empty = 'HTTP 404 — empty body. If you expected data, the URL or its parameters are wrong; fix them or choose another source.'
    expect(probeIssue('https://api.x.com/v1', empty)).toContain('HTTP 404')
  })

  it('flags a proxy refusal (formatProbeFailure output) as unreachable', () => {
    const failure = formatProbeFailure(new Error('Blocked host'))
    const issue = probeIssue('https://10.0.0.1/x', failure)
    expect(issue).toContain('unreachable')
    expect(issue).toContain('Blocked host')
  })

  it('treats unrecognizable text as no verdict rather than inventing a failure', () => {
    expect(probeIssue('https://api.x.com/v1', 'some doc text')).toBeNull()
    expect(probeIssue('https://api.x.com/v1', '')).toBeNull()
  })
})

describe('buildVerifierRepairPrompt', () => {
  it('lists every issue and points the fix at the file tools, not a whole-module rewrite', () => {
    const prompt = buildVerifierRepairPrompt(['endpoint A is dead', 'no render export'])
    expect(prompt).toContain('- endpoint A is dead')
    expect(prompt).toContain('- no render export')
    // The alias re-sends the whole program and, on the live route, used to drop every
    // other file of the tree — so the repair round must not be steered to it.
    expect(prompt).not.toContain('write_widget')
    expect(prompt).toContain('edit_file')
    expect(prompt).toContain('write_file')
  })
})

describe('unprobedTreeWarning (file-tool writes)', () => {
  it('is empty when there is nothing unprobed or the turn was already warned', () => {
    expect(unprobedTreeWarning([], false)).toBe('')
    expect(unprobedTreeWarning(['https://api.example.com/v1'], true)).toBe('')
  })

  it('names the endpoints and never claims the widget was saved or re-rendered', () => {
    const warn = unprobedTreeWarning(['https://api.example.com/v1', 'https://api.example.com/v2'], false)
    expect(warn).toContain('2 endpoint(s)')
    expect(warn).toContain('https://api.example.com/v1')
    expect(warn).toContain('probe_url')
    expect(warn).toContain('edit_file')
    // The whole-module acknowledgement is wrong after an edit_file: nothing was saved
    // yet, and "write_widget again" is the costliest possible fix.
    expect(warn).not.toContain('Widget saved')
    expect(warn).not.toContain('write_widget')
  })
})

// A probed .glb / HDR / font decodes into NUL characters and replacement marks. Pasted into the
// tool result it was useless to the model and poison downstream: Postgres jsonb refuses a NUL,
// so every checkpoint of the build after it failed (and each slice redid the work). It is
// reported as what it is instead — reachable, binary, load it with ctx.data.asset.
describe('formatProbeResult — binary bodies', () => {
  const glb = 'glTF\u0002\u0000\u0000\u0000\u00a8\u0012\u0000\u0000JSON{"asset":{"version":"2.0"}}\u0000BIN\u0000'

  it('says the URL serves a binary file, with none of its bytes', () => {
    const out = formatProbeResult({ status: 200, data: null, text: glb })
    expect(out).toMatch(/^HTTP 200 \(binary body/)
    expect(out).toContain('ctx.data.asset')
    expect(out).not.toContain('\u0000')
    expect(out).not.toContain('glTF')
  })

  it('tells bytes from text', () => {
    expect(looksBinary(glb)).toBe(true)
    // A UTF-8 decode of random bytes: replacement marks and control characters, no NUL.
    expect(looksBinary('\ufffd\u0003\ufffd\u0001'.repeat(40))).toBe(true)
    expect(looksBinary('')).toBe(false)
    expect(looksBinary('plain text\twith tabs\nand lines — and “quotes” é ü 日本')).toBe(false)
    expect(looksBinary('<html>' + 'x'.repeat(5000) + '\ufffd</html>')).toBe(false)
  })

  it('leaves text and JSON bodies as they were', () => {
    expect(formatProbeResult({ status: 200, data: { a: 1 }, text: '{"a":1}' })).toContain('"a": 1')
    expect(formatProbeResult({ status: 200, data: null, text: 'hello' })).toBe('HTTP 200 (non-JSON)\nhello')
  })
})
