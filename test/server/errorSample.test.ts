// @vitest-environment node
//
// server/utils/errorSample.ts is the allow-list between a browser (or the server's own error hook)
// and the error_events table. As with the performance sample, the properties that matter are
// negative ones: nothing identifying can be smuggled in, a client that skipped the scrubber still
// cannot store a raw message, counts cannot be inflated, and a browser cannot claim to be the server.

import { describe, it, expect } from 'vitest'
import {
  ERROR_REPORT_VERSION, MAX_ERROR_COUNT, MAX_EVENTS_PER_REPORT, createServerErrorThrottle, errorRows, errorTableMissing,
  isServerFault, parseErrorReport, routeShape, serverErrorRow
} from '~~/server/utils/errorSample'
import { errorFingerprint } from '~/perf/errorScrub'

const event = { kind: 'window', message: "TypeError: Cannot read properties of undefined (reading 'map')", frames: 'Ab12Cd34.js:1:2345\nEf56Gh78.js:3:99', count: 2 }
const good = { v: ERROR_REPORT_VERSION, build: '0.35.1-dev.11', device: 'desktop', events: [event] }

const parse = (over: Record<string, unknown> = {}) => parseErrorReport({ ...good, ...over })
const parseEvent = (over: Record<string, unknown>) => parseErrorReport({ ...good, events: [{ ...event, ...over }] })

describe('parseErrorReport — accepting', () => {
  it('accepts a well-formed report and keeps its fields', () => {
    const r = parse()
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value).toMatchObject({ build: '0.35.1-dev.11', device: 'desktop' })
    expect(r.value.events[0]).toMatchObject({ kind: 'window', count: 2, frames: 'Ab12Cd34.js:1:2345\nEf56Gh78.js:3:99' })
    expect(r.value.events[0]!.message).toBe("TypeError: Cannot read properties of undefined (reading 'map')")
  })

  it('recomputes the fingerprint itself — a client-sent one is ignored', () => {
    const r = parseEvent({ fingerprint: 'deadbeefdeadbeef' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const e = r.value.events[0]!
    expect(e.fingerprint).toMatch(/^[0-9a-f]{16}$/)
    expect(e.fingerprint).not.toBe('deadbeefdeadbeef')
    expect(e.fingerprint).toBe(errorFingerprint(e.kind, e.message, e.frames))
  })

  it.each(['vue', 'window', 'rejection'])('accepts kind %s', (kind) => {
    expect(parseEvent({ kind }).ok).toBe(true)
  })

  it('treats missing frames as none', () => {
    const r = parseEvent({ frames: undefined })
    expect(r.ok && r.value.events[0]!.frames).toBe('')
  })
})

describe('parseErrorReport — clamping', () => {
  it.each([
    [0, 1], [-5, 1], [1e9, MAX_ERROR_COUNT], [3.6, 4], [Number.NaN, 1], ['7', 1], [undefined, 1]
  ])('count %s -> %s', (count, want) => {
    const r = parseEvent({ count })
    expect(r.ok && r.value.events[0]!.count).toBe(want)
  })

  it('caps the message at 300 characters', () => {
    const r = parseEvent({ message: 'boom '.repeat(200) })
    expect(r.ok && r.value.events[0]!.message.length).toBeLessThanOrEqual(300)
  })

  it(`stores at most ${MAX_EVENTS_PER_REPORT} reports from one request`, () => {
    const r = parse({ events: Array.from({ length: 9 }, (_, i) => ({ ...event, message: `boom ${'x'.repeat(i)}` })) })
    expect(r.ok && r.value.events.length).toBe(MAX_EVENTS_PER_REPORT)
  })

  it('drops frames that are not `file:line:col` instead of storing them', () => {
    const r = parseEvent({ frames: 'Ab12Cd34.js:1:2\nhttps://x.nexow.ai/_nuxt/Ab12Cd34.js:1:2\n/home/alice/app.js:3:4\nok.js:5:6\n<script>:1:1' })
    expect(r.ok && r.value.events[0]!.frames).toBe('Ab12Cd34.js:1:2\nok.js:5:6')
  })

  it('caps frames at 12 lines and 2 KB', () => {
    const r = parseEvent({ frames: Array.from({ length: 40 }, (_, i) => `chunk${i}.js:${i}:${i}`).join('\n') })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.events[0]!.frames.split('\n')).toHaveLength(12)
    expect(r.value.events[0]!.frames.length).toBeLessThanOrEqual(2048)
  })
})

describe('parseErrorReport — rejecting', () => {
  it.each([
    ['not an object', 'hello'],
    ['null', null],
    ['an array', [good]],
    ['a wrong version', { ...good, v: 2 }],
    ['no version', { ...good, v: undefined }],
    ['a build with a path in it', { ...good, build: '../../etc/passwd' }],
    ['an unknown device class', { ...good, device: 'smart-fridge' }],
    ['no events', { ...good, events: [] }],
    ['events that are not a list', { ...good, events: { 0: event } }]
  ])('rejects %s', (_n, body) => {
    expect(parseErrorReport(body).ok).toBe(false)
  })

  it('refuses a browser report that claims to be a server error', () => {
    expect(parseEvent({ kind: 'server' }).ok).toBe(false)
  })

  it('drops a report whose message is not a string or scrubs down to nothing', () => {
    expect(parseEvent({ message: { text: 'secret' } }).ok).toBe(false)
    expect(parseEvent({ message: '   \u0000  ' }).ok).toBe(false)
  })

  it('keeps the valid reports of a mixed batch', () => {
    const r = parse({ events: [{ ...event, kind: 'server' }, event, 'junk', { ...event, kind: 'nope' }] })
    expect(r.ok && r.value.events).toHaveLength(1)
  })
})

describe('what can reach the table', () => {
  const SMUGGLED = {
    ip: '203.0.113.9', userId: 'user-1', user_id: 'user-1', email: 'a@b.c', url: 'https://x.nexow.ai/?token=secret',
    path: '/workspace/finance', userAgent: 'Mozilla/5.0', referrer: 'https://example.com', sessionId: 'sess-42'
  }

  it('drops every unknown field — only the allow-listed columns come out', () => {
    const r = parseErrorReport({ ...good, ...SMUGGLED, events: [{ ...event, ...SMUGGLED }] })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const rows = errorRows(r.value)
    expect(Object.keys(rows[0]!).sort()).toEqual(['build', 'count', 'device', 'fingerprint', 'frames', 'kind', 'message'])
    expect(JSON.stringify(rows)).not.toMatch(/203\.0\.113|user-1|a@b\.c|secret|Mozilla|example\.com|sess-42|\/workspace/)
  })

  it('re-scrubs a raw message from a client that skipped the browser scrubber', () => {
    const raw = 'Failed for alice@example.com at https://api.binance.com/api/v3/order?signature=abc123&apiKey=xyz with sk-ant-api03-AbCdEf1234567890 and Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl wallet 0x52908400098527886E0F7030069857D2E4169EE7 order 1234567890'
    const r = parseEvent({ message: raw })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const m = r.value.events[0]!.message
    expect(m).not.toMatch(/alice|example\.com|binance|signature=|abc123|xyz|sk-ant|AbCdEf|eyJ|52908400|1234567890/)
  })
})

describe('server errors', () => {
  const boom = () => {
    const err = new Error('relation "foo" exploded for bob@example.com') as Error & { statusCode?: number }
    err.stack = [
      'Error: relation exploded',
      '    at handler (/home/deploy/nexow/.output/server/chunks/routes/api/widgets.mjs:120:15)',
      '    at async Object.handler (/home/deploy/nexow/node_modules/h3/dist/index.mjs:1975:19)',
      '    at node:internal/process/task_queues:95:5',
      '    at fetch (index.js:4242:7)'
    ].join('\n')
    return err
  }

  it('records a raw exception (h3 answers 500) with the route shape, never the query or ids', () => {
    const row = serverErrorRow(boom(), { method: 'POST', path: '/api/widgets/apps/3f2a9c1e-0000-4000-8000-000000000000/call?token=abc', build: '0.36.0' })
    expect(row).not.toBeNull()
    expect(row).toMatchObject({ kind: 'server', device: null, build: '0.36.0', count: 1 })
    expect(row!.message.startsWith('500 POST /api/widgets/apps/:id/call: ')).toBe(true)
    expect(row!.message).not.toMatch(/bob@|token|abc|3f2a9c1e/)
    expect(row!.frames).toBe('widgets.mjs:120:15\nindex.js:4242:7')
    expect(row!.fingerprint).toBe(errorFingerprint('server', row!.message, row!.frames))
  })

  it('skips 4xx errors: validation, auth and rate limits are the server doing its job', () => {
    for (const statusCode of [400, 401, 403, 404, 413, 429]) {
      expect(serverErrorRow(Object.assign(new Error('nope'), { statusCode }), { path: '/api/x', build: '1' })).toBeNull()
      expect(isServerFault({ statusCode })).toBe(false)
    }
    expect(isServerFault({ statusCode: 502 })).toBe(true)
    expect(isServerFault(new Error('raw'))).toBe(true)
  })

  it('falls back to an "unknown" build rather than storing a malformed one', () => {
    expect(serverErrorRow(boom(), { path: '/api/x', build: 'not a build!' })!.build).toBe('unknown')
  })

  it.each([
    ['/api/devices/heartbeat', '/api/devices/heartbeat'],
    ['/api/widgets/w_8a7b6c/files?x=1', '/api/widgets/:id/files'],
    ['/api/public-profile/some-very-long-handle-name-here', '/api/public-profile/:id'],
    ['no-slash', ''],
    [undefined, '']
  ])('route shape of %s is %s', (path, want) => {
    expect(routeShape(path)).toBe(want)
  })

  it('throttles per isolate: one row per fingerprint per minute, and a ceiling overall', () => {
    const t = createServerErrorThrottle({ windowMs: 60_000, perWindow: 3 })
    expect(t.admit('a', 0)).toBe(true)
    expect(t.admit('a', 1000)).toBe(false)
    expect(t.admit('b', 1000)).toBe(true)
    expect(t.admit('c', 1000)).toBe(true)
    expect(t.admit('d', 1000)).toBe(false) // ceiling
    expect(t.admit('a', 61_000)).toBe(true) // next window
  })
})

describe('errorTableMissing', () => {
  it('recognises PostgREST\'s missing-table answer, and nothing else', () => {
    expect(errorTableMissing({ code: 'PGRST205', message: "Could not find the table 'public.error_events' in the schema cache" })).toBe(true)
    expect(errorTableMissing({ code: '42P01' })).toBe(true)
    expect(errorTableMissing({ code: '42501', message: 'permission denied' })).toBe(false)
    expect(errorTableMissing(null)).toBe(false)
  })
})
