// @vitest-environment node
//
// app/perf/errors.ts and app/perf/errorScrub.ts — the browser half of the anonymous error report.
// The properties that matter: nothing is sent unless EVERY gate allows it (the performance
// sample's, plus a non-private AI mode), secrets and personal data are really gone from the
// message, only the app's own frames survive, a session cannot flood, and whatever the client
// builds is accepted by the server's allow-list (so the two halves cannot drift apart unnoticed).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  FLUSH_AFTER_MS, MAX_BEACON_BYTES, MAX_COUNT, MAX_REPORTS_PER_SESSION, buildPayload, captureFrom, captureWindowError,
  createErrorReporter, mayReportErrors, type ErrorGate, type ErrorPayload
} from '~/perf/errors'
import { MAX_MESSAGE_CHARS, cleanFrames, errorFingerprint, scrubMessage, stackFrames } from '~/perf/errorScrub'
import { parseErrorReport } from '~~/server/utils/errorSample'

const ORIGIN = 'https://x.nexow.ai'

/** A V8 stack with app frames, a widget sandbox frame, a blob: module, an extension and a CDN. */
const V8_STACK = [
  "TypeError: Cannot read properties of undefined (reading 'map')",
  `    at render (${ORIGIN}/_nuxt/Ab12Cd34.js:1:2345)`,
  '    at about:srcdoc:12:5',
  `    at blob:${ORIGIN}/7d0c9f3e-1111-4222-8333-444455556666:3:9`,
  '    at chrome-extension://abcdefghijklmnop/content.js:1:1',
  '    at https://cdn.example.com/lib.js:9:9',
  `    at async setup (${ORIGIN}/_nuxt/Ef56Gh78.js?v=1a2b:10:20)`
].join('\n')

describe('mayReportErrors', () => {
  const open: ErrorGate = { consent: true, privacyMode: false, enabled: true, doNotTrack: false, globalPrivacyControl: false, aiPrivate: false }

  it('allows a report only when every condition holds', () => {
    expect(mayReportErrors(open)).toBe(true)
  })

  it.each([
    ['the cookie notice was not accepted', { consent: false }],
    ['the account is in privacy mode', { privacyMode: true }],
    ['the Performance data setting is off', { enabled: false }],
    ['Do Not Track is set', { doNotTrack: true }],
    ['Global Privacy Control is set', { globalPrivacyControl: true }],
    ['the AI mode is private (bring-your-own-key)', { aiPrivate: true }]
  ])('refuses when %s', (_why, over) => {
    expect(mayReportErrors({ ...open, ...over })).toBe(false)
  })
})

describe('scrubMessage — what never survives', () => {
  it.each([
    ['an email', 'Login failed for alice.smith+test@example.co.uk', /alice|example/],
    ['a URL with its path and query', 'GET https://api.binance.com/api/v3/order?symbol=BTCUSDT&signature=abc123 failed', /binance|symbol|signature|abc123/],
    ['a bare query string', 'Bad request /api/x?token=s3cr3t&user=bob', /s3cr3t|bob/],
    ['a host and path without a scheme', 'Fetch to api.example.com/v1/users/42 failed', /example\.com|users/],
    ['an Anthropic key', 'Invalid x-api-key sk-ant-api03-AbCdEf1234567890_-xyz', /sk-ant|AbCdEf/],
    ['a Stripe key', 'No such customer for sk_live_51HxYzAbCdEf and pk_test_51HxYzAbCdEf', /sk_live|pk_test|51HxYz/],
    ['a GitHub token', 'Bad credentials ghp_AbCdEf1234567890AbCdEf1234567890abcd', /ghp_|AbCdEf/],
    ['an AWS access key', 'Signature mismatch AKIAIOSFODNN7EXAMPLE', /AKIA/],
    ['a JWT', 'Session eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlX2hlcmU expired', /eyJ|c2lnbmF0/],
    ['a bearer token', 'Authorization: Bearer abc.DEF-123_xyz~ rejected', /abc\.DEF|123_xyz/],
    ['a key=value secret', 'config {"apiKey": "hunter2-value", password=letmein}', /hunter2|letmein/],
    ['a long hex run', 'Hash 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08 mismatch', /9f86d0/],
    ['a long base64 run', 'Payload QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0NTY3ODk= rejected', /QUJDREVG/],
    ['a UUID', 'Widget 3f2a9c1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b not found', /3f2a9c1e/],
    ['an Ethereum address', 'Transfer to 0x52908400098527886E0F7030069857D2E4169EE7 reverted', /52908400/],
    ['a Solana address', 'Account 7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV not found', /7EcDhSYG/],
    ['a long number', 'Order 1234567890 for account 99887 failed', /1234567890|99887/],
    ['an IP address', 'Connect to 203.0.113.9 refused', /203\.0\.113/],
    ['a home directory', 'ENOENT /home/alice/secrets.txt', /alice/],
    ['quoted content (JSON.parse quotes the body it choked on)', 'Unexpected token \'o\', "hello my secret plan" is not valid JSON', /secret plan/],
    ['a blob: URL', 'Failed to load blob:https://x.nexow.ai/7d0c9f3e-1111-4222-8333-444455556666', /7d0c9f3e|nexow/]
  ])('removes %s', (_what, raw, leak) => {
    const out = scrubMessage(raw)
    expect(out).not.toMatch(leak)
    expect(out.length).toBeGreaterThan(0)
  })

  it('keeps what makes an error recognisable', () => {
    expect(scrubMessage("TypeError: Cannot read properties of undefined (reading 'map')")).toBe("TypeError: Cannot read properties of undefined (reading 'map')")
    expect(scrubMessage('can\'t access property "map", data is undefined')).toBe('can\'t access property "map", data is undefined')
    expect(scrubMessage('Failed at index 42 of 7')).toBe('Failed at index 42 of 7')
  })

  it('keeps only the basename of a script URL', () => {
    expect(scrubMessage(`Error in ${ORIGIN}/_nuxt/Ab12Cd34.js?v=123`)).toBe('Error in Ab12Cd34.js')
  })

  it('removes control characters (NUL cannot be stored) and caps the length', () => {
    expect(scrubMessage('a\u0000b\nc\u0085d')).toBe('a b c d')
    expect(scrubMessage('x'.repeat(5000)).length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS)
  })

  it('does not split a surrogate pair at the cap', () => {
    const out = scrubMessage(`${'a'.repeat(MAX_MESSAGE_CHARS - 1)}😀tail`)
    expect(out.length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS)
    expect(/[\ud800-\udbff]$/.test(out)).toBe(false)
  })

  it('elides a long quote and a quote left open, but not a quoted property name', () => {
    expect(scrubMessage(`Bad body "${'my secret '.repeat(40)}" here`)).toBe('Bad body "…" here')
    expect(scrubMessage('Unexpected end, "hello my secret plan')).toBe('Unexpected end, "…')
    expect(scrubMessage('reading "map" of undefined')).toBe('reading "map" of undefined')
  })

  it('is idempotent, so the server re-scrubbing a scrubbed message changes nothing', () => {
    const raw = 'GET https://api.x.com/v1?k=1 for bob@example.com "secret stuff here" order 123456 "map'
    const once = scrubMessage(raw)
    expect(scrubMessage(once)).toBe(once)
  })

  it('is empty for anything that is not a string', () => {
    expect(scrubMessage({ message: 'x' })).toBe('')
    expect(scrubMessage(undefined)).toBe('')
  })
})

describe('stackFrames', () => {
  it('keeps only app-origin frames, as basename:line:col with the query dropped', () => {
    expect(stackFrames(V8_STACK, ORIGIN)).toEqual(['Ab12Cd34.js:1:2345', 'Ef56Gh78.js:10:20'])
  })

  it('reads SpiderMonkey / JavaScriptCore frames too', () => {
    const ff = [`render@${ORIGIN}/_nuxt/Ab12Cd34.js:1:2345`, '@about:srcdoc:3:4', `setup@${ORIGIN}/_nuxt/Ef56Gh78.js:10:20`].join('\n')
    expect(stackFrames(ff, ORIGIN)).toEqual(['Ab12Cd34.js:1:2345', 'Ef56Gh78.js:10:20'])
  })

  it('never takes a blob: module for an app frame, although its URL embeds the app origin', () => {
    expect(stackFrames(`Error\n    at blob:${ORIGIN}/abc:1:1`, ORIGIN)).toEqual([])
  })

  it('caps the number of frames', () => {
    const deep = Array.from({ length: 50 }, (_, i) => `    at f${i} (${ORIGIN}/_nuxt/c${i}.js:1:1)`).join('\n')
    expect(stackFrames(deep, ORIGIN)).toHaveLength(12)
  })

  it('agrees with the server: whatever it produces survives cleanFrames unchanged', () => {
    const frames = stackFrames(V8_STACK, ORIGIN).join('\n')
    expect(cleanFrames(frames)).toBe(frames)
  })
})

describe('captureFrom', () => {
  const err = (message: string, stack = `Error: ${message}\n    at x (${ORIGIN}/_nuxt/Ab12Cd34.js:1:2)`, name = 'Error') =>
    Object.assign(new Error(message), { stack, name })

  it('builds a scrubbed report with app frames and a stable fingerprint', () => {
    const e = Object.assign(new TypeError("Cannot read properties of undefined (reading 'map')"), { stack: V8_STACK })
    const c = captureFrom('vue', e, ORIGIN)
    expect(c).toMatchObject({ kind: 'vue', message: "TypeError: Cannot read properties of undefined (reading 'map')", frames: 'Ab12Cd34.js:1:2345\nEf56Gh78.js:10:20' })
    expect(c!.fingerprint).toBe(errorFingerprint('vue', c!.message, c!.frames))
  })

  it.each([
    ['a chunk-load failure (handled by PanelStack / stale-build-reload)', err('Failed to fetch dynamically imported module: https://x.nexow.ai/_nuxt/Ab12.js')],
    ['a Safari chunk-load failure', err('Importing a module script failed.')],
    ['ResizeObserver noise', err('ResizeObserver loop completed with undelivered notifications.')],
    ['a cross-origin "Script error."', 'Script error.'],
    ['an abort', Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' })],
    ['a 404 (not a fault)', Object.assign(err('Page not found: /x'), { statusCode: 404 })],
    ['an error from a widget sandbox (frames, none of them ours)', err('widget blew up', 'Error: widget blew up\n    at run (about:srcdoc:3:4)')],
    ['an error from an extension', err('ext', 'Error: ext\n    at chrome-extension://abc/content.js:1:1')],
    ['nothing at all', undefined]
  ])('ignores %s', (_why, raw) => {
    expect(captureFrom('window', raw, ORIGIN)).toBeNull()
  })

  it('keeps a 5xx error', () => {
    expect(captureFrom('rejection', Object.assign(err('Server Error'), { statusCode: 502 }), ORIGIN)).not.toBeNull()
  })

  it('reports a non-Error rejection by its message only — an object reason is never serialised', () => {
    expect(captureFrom('rejection', 'plain string reason', ORIGIN)!.message).toBe('plain string reason')
    const c = captureFrom('rejection', { code: 'X', secretField: 'hunter2', message: 'db said no' }, ORIGIN)
    expect(c!.message).toBe('db said no')
    expect(JSON.stringify(c)).not.toMatch(/hunter2|secretField/)
    expect(captureFrom('rejection', { secretField: 'hunter2' }, ORIGIN)!.message).toBe('Non-Error object thrown')
  })

  it('keeps an app error whose message happens to end like a location', () => {
    expect(captureFrom('vue', err('took 12:30:45', `Error: took 12:30:45\n    at x (${ORIGIN}/_nuxt/a.js:1:2)`), ORIGIN)).not.toBeNull()
  })
})

describe('captureWindowError', () => {
  it('ignores an event that names a script outside the app', () => {
    expect(captureWindowError({ message: 'boom', filename: 'https://cdn.example.com/lib.js', lineno: 1, colno: 1 }, ORIGIN)).toBeNull()
    expect(captureWindowError({ message: 'Script error.', filename: '', lineno: 0, colno: 0 }, ORIGIN)).toBeNull()
  })

  it('uses the event location when the thrown value has no stack', () => {
    const c = captureWindowError({ message: 'Uncaught boom', filename: `${ORIGIN}/_nuxt/Ab12Cd34.js`, lineno: 3, colno: 7, error: 'boom' }, ORIGIN)
    expect(c).toMatchObject({ kind: 'window', message: 'boom', frames: 'Ab12Cd34.js:3:7' })
  })

  it('uses the thrown error when there is one', () => {
    const error = Object.assign(new Error('x'), { stack: V8_STACK, name: 'TypeError', message: "Cannot read properties of undefined (reading 'map')" })
    expect(captureWindowError({ message: 'Uncaught TypeError', filename: `${ORIGIN}/_nuxt/Ab12Cd34.js`, error }, ORIGIN)!.frames).toBe('Ab12Cd34.js:1:2345\nEf56Gh78.js:10:20')
  })
})

describe('buildPayload', () => {
  const ev = (i: number) => ({ kind: 'window' as const, message: `boom ${'x'.repeat(i)}`, frames: 'Ab12Cd34.js:1:2', count: 1 })

  it('carries nothing identifying: the keys are exactly the allow-listed ones', () => {
    const p = buildPayload('0.36.0', 'desktop', [ev(1)])
    expect(Object.keys(p).sort()).toEqual(['build', 'device', 'events', 'v'])
    expect(Object.keys(p.events[0]!).sort()).toEqual(['count', 'frames', 'kind', 'message'])
  })

  it('stays under the beacon budget, and always carries at least one report', () => {
    const big = (i: number) => ({ kind: 'vue' as const, message: '€'.repeat(300), frames: Array.from({ length: 12 }, (_, j) => `${'c'.repeat(70)}${i}${j}.js:1234567:1234567`).join('\n').slice(0, 2048), count: 1 })
    const p = buildPayload('0.36.0', 'phone', [big(1), big(2), big(3), big(4), big(5)])
    expect(p.events.length).toBeGreaterThanOrEqual(1)
    expect(p.events.length).toBeLessThan(5)
    expect(new TextEncoder().encode(JSON.stringify(p)).length).toBeLessThanOrEqual(MAX_BEACON_BYTES)
  })

  it('is ACCEPTED by the server allow-list (the two halves agree)', () => {
    const c = captureFrom('vue', Object.assign(new TypeError('Cannot read properties of null'), { stack: V8_STACK }), ORIGIN)!
    const p = buildPayload('0.36.0', 'tablet', [{ kind: c.kind, message: c.message, frames: c.frames, count: 4 }])
    const parsed = parseErrorReport(JSON.parse(JSON.stringify(p)))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    // The server recomputes the fingerprint from what it stores, and gets the client's answer.
    expect(parsed.value.events[0]).toMatchObject({ kind: 'vue', message: c.message, frames: c.frames, fingerprint: c.fingerprint, count: 4 })
  })
})

describe('createErrorReporter', () => {
  let posts: ErrorPayload[]
  let allowed: boolean

  beforeEach(() => { vi.useFakeTimers(); posts = []; allowed = true })
  afterEach(() => { vi.useRealTimers() })

  const make = (post: (p: ErrorPayload) => void = (p) => { posts.push(p) }) =>
    createErrorReporter({ allowed: () => allowed, origin: ORIGIN, build: '0.36.0', device: () => 'desktop', post })
  const boom = (msg = 'boom') => Object.assign(new Error(msg), { stack: `Error: ${msg}\n    at x (${ORIGIN}/_nuxt/Ab12Cd34.js:1:2)` })

  it('sends nothing until there is something to send', () => {
    make().flush()
    expect(posts).toHaveLength(0)
  })

  it('batches a burst into one beacon after a short delay', () => {
    const r = make()
    r.capture('vue', boom('one'))
    r.capture('rejection', boom('two'))
    vi.advanceTimersByTime(FLUSH_AFTER_MS - 1)
    expect(posts).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(posts).toHaveLength(1)
    expect(posts[0]!.events.map((e) => e.message)).toEqual(['one', 'two'])
    expect(posts[0]).toMatchObject({ v: 1, build: '0.36.0', device: 'desktop' })
  })

  it('sends at once on flush (tab hidden / pagehide)', () => {
    const r = make()
    r.capture('vue', boom())
    r.flush()
    expect(posts).toHaveLength(1)
  })

  it('counts repeats of one fault instead of reporting it again, up to the cap', () => {
    const r = make()
    for (let i = 0; i < 150; i++) r.capture('window', boom('loop'))
    r.flush()
    expect(posts[0]!.events).toHaveLength(1)
    expect(posts[0]!.events[0]!.count).toBe(MAX_COUNT)
    // already reported this session: later repeats are not sent again
    r.capture('window', boom('loop'))
    r.flush()
    expect(posts).toHaveLength(1)
  })

  it('counts the same error object once, however many hooks see it', () => {
    const r = make()
    const e = boom('twice')
    r.capture('vue', e) // vue:error
    r.capture('vue', e) // then the app errorHandler
    r.captureEvent({ message: 'Uncaught Error: twice', filename: `${ORIGIN}/_nuxt/Ab12Cd34.js`, lineno: 1, colno: 2, error: e }) // then a dev rethrow
    r.flush()
    expect(posts[0]!.events[0]!.count).toBe(1)
  })

  it(`sends at most ${MAX_REPORTS_PER_SESSION} distinct reports per session`, () => {
    const r = make()
    for (let i = 0; i < 25; i++) { r.capture('vue', boom(`fault ${'x'.repeat(i)}`)); r.flush() }
    const total = posts.reduce((n, p) => n + p.events.length, 0)
    expect(total).toBe(MAX_REPORTS_PER_SESSION)
  })

  it('does not send while a gate refuses, re-asks on every send, and sends once it opens', () => {
    const r = make()
    r.capture('vue', boom())
    allowed = false // e.g. privacy mode, BYOK private, or no consent yet
    r.flush()
    vi.advanceTimersByTime(FLUSH_AFTER_MS * 3)
    expect(posts).toHaveLength(0)
    allowed = true
    r.flush()
    expect(posts).toHaveLength(1)
  })

  it('never throws into the app — not when posting fails, not on garbage input', () => {
    const r = make(() => { throw new Error('beacon queue full') })
    r.capture('vue', boom())
    expect(() => r.flush()).not.toThrow()
    const hostile = { get message(): string { throw new Error('getter bomb') } }
    expect(() => r.capture('rejection', hostile)).not.toThrow()
    expect(() => r.captureEvent({ error: null, message: undefined })).not.toThrow()
  })

  it('ignores what captureFrom ignores', () => {
    const r = make()
    r.capture('window', boom('Failed to fetch dynamically imported module: x'))
    r.captureEvent({ message: 'Script error.', filename: '', lineno: 0, colno: 0, error: null })
    r.flush()
    expect(posts).toHaveLength(0)
  })
})
