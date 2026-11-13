// @vitest-environment node
//
// The marketing-site contact endpoint — `contact.post` / `contact.options` — plus a
// note on `health.get`.
//
// The contact pair is the newsletter pair's twin (see test/server/publicMiscRoutes.test.ts),
// and it is worth pinning for the same reason: it is one of the very few routes reachable
// with NO account, from a DIFFERENT origin, and every decision it makes is invisible until
// it is wrong.
//
//   * CORS is a reflection, not a wildcard. The form lives on nexow.ai and posts to
//     x.nexow.ai, so the route must echo an ALLOW-LISTED Origin and stay completely silent
//     for anything else. `Access-Control-Allow-Origin: *` would work just as well in the
//     browser and would also hand every site on the internet a POST endpoint, so the tests
//     below assert the negative explicitly — including the near-misses an allow-list gets
//     wrong when it degrades into a substring check (`nexow.ai.evil.test`, `http://nexow.ai`,
//     `https://nexow.ai:8443`, a trailing slash). Reflection also means
//     `Access-Control-Allow-Credentials` must NEVER appear: reflect-plus-credentials is
//     the combination that turns a public form into a cookie-authenticated CSRF surface;
//   * the preflight REFUSES a stranger outright (403) while the POST does not. That
//     asymmetry is deliberate — a browser discards a cross-origin response that carries no
//     allow-origin header, so the POST needs no status of its own — but it reads like a
//     bug, so it is written down here rather than rediscovered;
//   * the body checks run in a fixed order: the per-field 413 caps FIRST (they bound what a
//     single field can carry inside the middleware's byte budget), then the shape 400s. A
//     4001-character message must not be reported as "too short" and a 10 MB one must not
//     reach the log line. The caps are measured on the RAW field, before trimming;
//   * `recordContactMessage` is the persistence seam — a `contact_messages` row (0199),
//     or, when storage is unavailable, the `[contact]` log line. Most tests below run with
//     the table NOT migrated yet (PGRST205: deploys ship before migrations), so the log
//     line is the observable payload; the stored-row path has its own describe at the
//     bottom. What the handler HANDS the seam is the contract: normalised name / email /
//     message, the inquiry type folded to a known value, and the origin + user-agent
//     captured for abuse triage. Crucially the caller supplies NONE of it — the id, the
//     timestamp, the destination inbox and the provenance are all server-chosen, and a
//     body field of the same name must not be able to steer any of them;
//   * the routed inbox is mailed through Cloudflare Email when the CONTACT_MAIL binding
//     exists — off the response path (waitUntil), and never at the cost of a 2xx.
//
// `server/api/health.get.ts` is a ZERO-BYTE file. There is no handler and no statement to
// exercise, so the only honest test is the canary at the bottom of this file, which fails
// (with instructions) the day someone gives it a body. Nitro still registers `/api/health`
// (see .nuxt/dev/index.mjs) and both server/middleware/1.ipblock.ts and `guardScope` carve
// it out as an uptime probe, so the one route an external monitor is pointed at answers 500.

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { createEvent, type H3Event } from 'h3'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { FIELD_CAPS } from '~~/server/utils/requestGuards'
import type { ContactMessage } from '~~/server/utils/contact'
import { CONTACT_MAIL_BINDING, type ContactMail } from '~~/server/utils/contactMail'
import { inboundFake, resetInboundFake } from './inboundDbFake'

// The service-role client is an in-memory PostgREST stand-in (see ./inboundDbFake).
vi.mock('~~/server/utils/supabaseService', async () => (await import('./inboundDbFake')).supabaseServiceMock())

// ---- request/response plumbing --------------------------------------------------
//
// A REAL H3Event built over node req/res stubs, not a `{}` with shimmed helpers: the
// preflight reaches for the response (setResponseStatus) and applyMarketingCors writes
// five headers, so the assertions want to read what actually landed on the wire.
//
// Only readBody is replaced — the genuine one would try to drain a request stream that
// was never written.

let bodyToReturn: unknown

vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  readBody: vi.fn(async () => bodyToReturn)
}))

// `setResponseStatus` is the ONE Nitro helper these routes use that Nuxt ALSO exports as
// an app composable (see .nuxt/imports.d.ts: it comes from '#app/composables/ssr', while
// getRequestHeader/setResponseHeader do not). Vitest transforms this file's graph with
// Nuxt's client flavour — `import.meta.client` is literally `true` in here, verified — so
// the real composable takes its `if (import.meta.client) return` branch and the preflight's
// 204 silently never lands on the node response. Pointing that one import back at h3
// restores the production behaviour instead of hiding it behind an untested comment.
vi.mock('#app/composables/ssr', async () => ({
  setResponseStatus: (await vi.importActual<typeof import('h3')>('h3')).setResponseStatus
}))

let lastRes: ServerResponse

/** A real event, optionally carrying request headers. */
function makeEvent(reqHeaders: Record<string, string> = {}): H3Event {
  const req = new IncomingMessage(new Socket())
  req.method = 'POST'
  req.url = '/'
  for (const [k, v] of Object.entries(reqHeaders)) req.headers[k.toLowerCase()] = v
  lastRes = new ServerResponse(req)
  return createEvent(req, lastRes)
}

/** A response header as the route actually set it. */
const header = (name: string) => lastRes.getHeader(name)
/** The status the route actually set. */
const status = () => lastRes.statusCode

beforeAll(async () => {
  // Nitro auto-imports: the same functions, on globalThis, for the route and the shared
  // handler that do not import them. This must run BEFORE the dynamic imports below —
  // `contact.post` calls defineEventHandler at module scope.
  const h3 = await import('h3')
  const g = globalThis as Record<string, unknown>
  for (const name of [
    'defineEventHandler', 'createError', 'readBody',
    'getRequestHeader', 'setResponseHeader', 'setResponseStatus'
  ]) {
    g[name] = (h3 as unknown as Record<string, unknown>)[name]
  }
})

type Handler = (event: unknown) => Promise<any> | any
let contactPost: Handler
let contactOptions: Handler

beforeAll(async () => {
  contactPost = (await import('~~/server/api/contact.post')).default as unknown as Handler
  contactOptions = (await import('~~/server/api/contact.options')).default as unknown as Handler
})

// recordContactMessage IS the persistence seam under test, so it is never mocked — the
// log line is captured and read back instead. That keeps the assertions on the real
// payload while keeping the reporter quiet.
const infoCalls: unknown[][] = []
const warnCalls: unknown[][] = []

beforeAll(() => {
  vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => { infoCalls.push(args) })
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { warnCalls.push(args) })
  vi.spyOn(console, 'debug').mockImplementation(() => {})
})

afterAll(() => { vi.restoreAllMocks() })

/** The record the handler handed to recordContactMessage on the most recent accepted POST. */
function lastRecorded(): ContactMessage {
  const call = infoCalls.at(-1)
  expect(call, 'nothing was recorded').toBeDefined()
  expect(call![0]).toBe('[contact]')
  return JSON.parse(String(call![1])) as ContactMessage
}

const event = (h: Record<string, string> = {}) => makeEvent(h)

/** A submission that passes every check, so each test can vary exactly one field. */
const valid = () => ({
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  type: 'sales',
  message: 'We would like a team plan for twelve analysts.'
})

/** Every origin the marketing site is actually served from. */
const ALLOWED_ORIGINS = [
  'https://nexow.ai',
  'https://www.nexow.ai',
  // Astro local dev defaults
  'http://localhost:4321',
  'http://127.0.0.1:4321'
]

/** Origins that must NEVER be reflected — including the near-misses an allow-list gets
 *  wrong the moment it degrades into a `startsWith` / `includes` / hostname check. */
const STRANGER_ORIGINS = [
  'https://evil.test',
  'https://nexow.ai.evil.test', // suffix trick
  'https://evil.test?x=https://nexow.ai', // substring trick
  'http://nexow.ai', // scheme downgrade
  'https://nexow.ai:8443', // port
  'https://nexow.ai/', // trailing slash
  'https://nexow.ai.', // trailing dot — the same host to DNS, a different origin here
  'HTTPS://NEXOW.AI', // case
  'https://sub.nexow.ai', // subdomain
  'null' // sandboxed iframe / redirected form post
]

beforeEach(() => {
  bodyToReturn = undefined
  infoCalls.length = 0
  warnCalls.length = 0
  resetInboundFake()
  // The deploy-before-migration state: every insert answers PGRST205 and the message
  // falls back to the log line these tests read. The migrated state is tested below.
  inboundFake.migrated = false
})

describe('OPTIONS /api/contact (CORS preflight)', () => {
  it('reflects an allow-listed origin and answers 204 with an empty body', async () => {
    const res = contactOptions(event({ origin: 'https://nexow.ai' }))
    expect(res).toBeNull()
    expect(status()).toBe(204)

    expect(header('access-control-allow-origin')).toBe('https://nexow.ai')
    // Exactly these two verbs: the form POSTs and the browser preflights. Anything
    // wider (a GET, a DELETE) is a capability nobody asked for.
    expect(header('access-control-allow-methods')).toBe('POST, OPTIONS')
    // The form sends Content-Type: application/json, which is not a CORS-simple header —
    // without this the browser never sends the POST at all. And nothing more: allowing
    // Authorization here would let a third-party page forward a bearer token.
    expect(header('access-control-allow-headers')).toBe('Content-Type')
    expect(header('access-control-max-age')).toBe(86400)
    // Reflecting one origin makes the response origin-dependent; without Vary a shared
    // cache can serve one site's headers to another.
    expect(header('vary')).toBe('Origin')
    // Reflection + credentials is the pairing that makes a public endpoint a
    // cookie-authenticated CSRF surface. It must stay absent.
    expect(header('access-control-allow-credentials')).toBeUndefined()
  })

  it('reflects every allow-listed origin — production and the Astro dev defaults', () => {
    for (const origin of ALLOWED_ORIGINS) {
      expect(contactOptions(event({ origin })), origin).toBeNull()
      expect(header('access-control-allow-origin'), origin).toBe(origin)
      expect(status(), origin).toBe(204)
    }
  })

  it('never answers with a wildcard origin — for a friend or a stranger', () => {
    for (const origin of ALLOWED_ORIGINS) {
      contactOptions(event({ origin }))
      // Asserted as an EQUALITY, not as `not.toBe('*')`: a missing header would satisfy
      // the negative on its own, so the negative alone is a test that passes when the
      // CORS call is deleted outright.
      expect(header('access-control-allow-origin'), origin).toBe(origin)
    }
    for (const origin of STRANGER_ORIGINS) {
      expect(() => contactOptions(event({ origin })), origin).toThrow()
      expect(header('access-control-allow-origin'), origin).toBeUndefined()
    }
  })

  it('refuses a preflight from an origin that is not allow-listed', () => {
    // …including the same-origin / non-browser case, which sends no Origin at all.
    for (const origin of [...STRANGER_ORIGINS, undefined]) {
      const ev = event(origin ? { origin } : {})
      // The preflight handler is synchronous, so it THROWS rather than returning a
      // rejected promise — `.rejects` would never see this.
      expect(() => contactOptions(ev), String(origin))
        .toThrowError(expect.objectContaining({ statusCode: 403 }))
      expect(header('access-control-allow-origin'), String(origin)).toBeUndefined()
      // Not one of the five CORS headers leaks on the refusal path either.
      expect(header('access-control-allow-methods'), String(origin)).toBeUndefined()
      expect(header('access-control-allow-headers'), String(origin)).toBeUndefined()
      expect(header('access-control-max-age'), String(origin)).toBeUndefined()
      expect(header('vary'), String(origin)).toBeUndefined()
      // The refusal never reaches the 204 either.
      expect(status(), String(origin)).not.toBe(204)
    }
  })

  it('is not a write path — a preflight records nothing', () => {
    contactOptions(event({ origin: 'https://nexow.ai' }))
    expect(() => contactOptions(event({ origin: 'https://evil.test' }))).toThrow()
    expect(infoCalls).toHaveLength(0)
  })
})

describe('POST /api/contact — acceptance', () => {
  it('accepts a valid submission and returns its id', async () => {
    bodyToReturn = valid()
    const res = await contactPost(event())
    expect(res.ok).toBe(true)
    // A real v4 UUID, not merely 36 hex-ish characters: the id is the only handle a
    // support reply has, and a guessable/sequential one would leak the message volume.
    expect(res.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    // The id the caller gets back is the id the record was stored under, or a support
    // reply can never be traced to the message it answers.
    expect(lastRecorded().id).toBe(res.id)
  })

  it('answers with the id and nothing else — no echo of what was submitted', async () => {
    // The response crosses back to a public page, so it must not restate the sender's
    // address or message (a reflected-input XSS sink for whoever renders it), and must
    // not disclose which internal inbox the message was routed to.
    bodyToReturn = valid()
    const res = await contactPost(event({ origin: 'https://nexow.ai' }))
    expect(Object.keys(res).sort()).toEqual(['id', 'ok'])
    expect(JSON.stringify(res)).not.toContain('ada@example.com')
    expect(JSON.stringify(res)).not.toContain('admin@nexow.ai')
  })

  it('gives every submission its own id', async () => {
    const ids = new Set<string>()
    for (let i = 0; i < 3; i++) {
      bodyToReturn = valid()
      ids.add((await contactPost(event())).id)
    }
    expect(ids.size).toBe(3)
  })

  it('normalises name, email and message before recording them', async () => {
    bodyToReturn = {
      name: '  Ada Lovelace  ',
      email: '  Ada@Example.COM ',
      type: '  SALES  ',
      message: '   We would like a team plan.   '
    }
    await contactPost(event())

    const record = lastRecorded()
    expect(record.name).toBe('Ada Lovelace')
    // Lower-cased so two signups from the same human are one address downstream.
    expect(record.email).toBe('ada@example.com')
    expect(record.message).toBe('We would like a team plan.')
    expect(record.type).toBe('sales')
  })

  it('routes each known inquiry type to the admin inbox', async () => {
    const routes: Array<[string, string]> = [
      ['support', 'admin@nexow.ai'],
      ['sales', 'admin@nexow.ai'],
      ['partnership', 'admin@nexow.ai'],
      ['other', 'admin@nexow.ai'],
      // The fold is case-insensitive, so the routing must survive it.
      ['Support', 'admin@nexow.ai'],
      ['  PARTNERSHIP  ', 'admin@nexow.ai']
    ]
    for (const [type, inbox] of routes) {
      bodyToReturn = { ...valid(), type }
      await contactPost(event())
      expect(lastRecorded().inbox, type).toBe(inbox)
    }
  })

  it('folds an unknown or missing type to "other" instead of rejecting the message', async () => {
    // A message must never be lost because the form grew a new option, or because
    // someone posted the endpoint by hand.
    for (const type of [undefined, '', 'billing', 'OTHER-THING', '__proto__', 'constructor', 'toString']) {
      bodyToReturn = { ...valid(), type }
      await expect(contactPost(event()), String(type)).resolves.toMatchObject({ ok: true })
      const record = lastRecorded()
      // The prototype-chain names matter: `INBOXES[rawType]` would have resolved
      // 'constructor'/'toString' to a function and routed the message to `[object …]`.
      expect(record.type, String(type)).toBe('other')
      expect(record.inbox, String(type)).toBe('admin@nexow.ai')
    }
  })

  it('captures the origin and user-agent for abuse triage', async () => {
    const before = Date.now()
    bodyToReturn = valid()
    await contactPost(event({ origin: 'https://nexow.ai', 'user-agent': 'Mozilla/5.0 (Test)' }))

    const record = lastRecorded()
    expect(record.origin).toBe('https://nexow.ai')
    expect(record.userAgent).toBe('Mozilla/5.0 (Test)')
    expect(record.receivedAt).toBeGreaterThanOrEqual(before)
    expect(record.receivedAt).toBeLessThanOrEqual(Date.now())
  })

  it('records nulls rather than undefined when the request carries no headers', async () => {
    // A non-browser client sends neither; `undefined` would vanish from the JSON the
    // persistence swap will eventually write.
    bodyToReturn = valid()
    await contactPost(event())

    const record = lastRecorded()
    expect(record.origin).toBeNull()
    expect(record.userAgent).toBeNull()
    // …and the key survives the JSON round-trip, which is the part `undefined` breaks.
    expect(Object.keys(record)).toContain('origin')
    expect(Object.keys(record)).toContain('userAgent')
  })

  it('lets the caller supply none of the record — id, time, inbox and provenance are the server\'s', async () => {
    // The route is unauthenticated, so the body is entirely attacker-controlled. Only
    // four fields of it are read; a body field that shares a name with a server-chosen
    // one must not steer the id (traceability), the inbox (where the mail lands), the
    // timestamp, or the provenance the abuse triage relies on.
    const before = Date.now()
    bodyToReturn = {
      ...valid(),
      id: 'forged-id',
      inbox: 'attacker@evil.test',
      receivedAt: 0,
      origin: 'https://spoofed.test',
      userAgent: 'forged-agent',
      ok: false
    }
    const res = await contactPost(event({ origin: 'https://nexow.ai', 'user-agent': 'real-agent' }))
    const record = lastRecorded()

    expect(res.ok).toBe(true)
    expect(record.id).toBe(res.id)
    expect(record.id).not.toBe('forged-id')
    expect(record.inbox).toBe('admin@nexow.ai') // derived from type: 'sales'
    expect(record.receivedAt).toBeGreaterThanOrEqual(before)
    expect(record.origin).toBe('https://nexow.ai') // the header, not the body
    expect(record.userAgent).toBe('real-agent')

    // …and nothing extra rode along into what the persistence swap will write.
    expect(Object.keys(record).sort()).toEqual(
      ['email', 'id', 'inbox', 'message', 'name', 'origin', 'receivedAt', 'type', 'userAgent']
    )
  })

  it('cannot be used to forge a second log line', async () => {
    // The seam is `console.info('[contact]', JSON.stringify(record))` today, so a newline
    // in a user field is a log-injection primitive unless the payload is encoded. JSON
    // escaping is what makes it safe — this pins that, not the log format.
    bodyToReturn = {
      ...valid(),
      name: 'Ada\n[contact] {"id":"forged","email":"attacker@evil.test"}',
      message: 'A "quoted" line\nand a second one, over eight chars.'
    }
    await contactPost(event())

    expect(infoCalls).toHaveLength(1) // one record in, one line out
    const line = String(infoCalls[0]![1])
    expect(line).not.toContain('\n')
    const record = lastRecorded()
    expect(record.name).toContain('\n') // preserved verbatim, just encoded
    expect(record.email).toBe('ada@example.com')
  })
})

describe('POST /api/contact — CORS', () => {
  it('reflects CORS for an allow-listed origin on the POST too', async () => {
    for (const origin of ALLOWED_ORIGINS) {
      bodyToReturn = valid()
      await contactPost(event({ origin }))
      expect(header('access-control-allow-origin'), origin).toBe(origin)
      expect(header('vary'), origin).toBe('Origin')
      expect(header('access-control-allow-credentials'), origin).toBeUndefined()
    }
  })

  it('stays silent about CORS for a stranger — the POST itself is not gated on it', async () => {
    for (const origin of STRANGER_ORIGINS) {
      bodyToReturn = valid()
      await expect(contactPost(event({ origin })), origin).resolves.toMatchObject({ ok: true })
      // No allow-origin header means the browser discards the response, which is the
      // enforcement point — unlike the preflight, the POST does not need to 403.
      expect(header('access-control-allow-origin'), origin).toBeUndefined()
      expect(header('vary'), origin).toBeUndefined()
      // …but the message IS accepted and IS attributed, which is the whole reason the
      // asymmetry is safe: a stranger's submission still lands in the triage record.
      expect(lastRecorded().origin, origin).toBe(origin)
    }
  })

  it('applies the CORS headers even when the body is then rejected', async () => {
    // Otherwise the browser hides the 400 behind a CORS error and the marketing form
    // can never show the user what was wrong. Both failure classes, since the 413 is
    // thrown from a different place than the 400.
    bodyToReturn = { ...valid(), email: 'not-an-email' }
    await expect(contactPost(event({ origin: 'https://nexow.ai' }))).rejects.toMatchObject({ statusCode: 400 })
    expect(header('access-control-allow-origin')).toBe('https://nexow.ai')

    bodyToReturn = { ...valid(), message: 'x'.repeat(FIELD_CAPS.contactMessage + 1) }
    await expect(contactPost(event({ origin: 'https://nexow.ai' }))).rejects.toMatchObject({ statusCode: 413 })
    expect(header('access-control-allow-origin')).toBe('https://nexow.ai')
  })
})

describe('POST /api/contact — rejection', () => {
  it('requires a name', async () => {
    for (const name of [undefined, null, '', '   ', '\n\t ']) {
      bodyToReturn = { ...valid(), name }
      await expect(contactPost(event()), String(name)).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'Missing name'
      })
    }
    expect(infoCalls).toHaveLength(0)
  })

  it('rejects anything that is not an email', async () => {
    const bad = [undefined, null, '', '   ', 'not-an-email', 'a@b', 'a b@c.com', 'a@b c.com', '@example.com', 'ada@', 'ada@@example.com']
    for (const email of bad) {
      bodyToReturn = { ...valid(), email }
      await expect(contactPost(event()), String(email)).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'Invalid email'
      })
    }
    expect(infoCalls).toHaveLength(0)
  })

  it('rejects a message shorter than the form\'s own minimum', async () => {
    // The marketing form refuses these client-side; the server refuses them too, so a
    // hand-rolled POST cannot fill the inbox with "hi".
    for (const message of [undefined, null, '', 'hi', '       x       ', 'seven!!']) {
      bodyToReturn = { ...valid(), message }
      await expect(contactPost(event()), String(message)).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'Message is too short'
      })
    }

    // …and accepts the shortest message that clears it — measured AFTER the trim, so the
    // padding neither rescues a short message (above) nor sinks a long-enough one.
    bodyToReturn = { ...valid(), message: '   12345678   ' }
    await expect(contactPost(event())).resolves.toMatchObject({ ok: true })
    expect(lastRecorded().message).toBe('12345678')
  })

  it('survives a missing body entirely', async () => {
    for (const body of [undefined, null, {}, 'not-an-object', 42, []]) {
      bodyToReturn = body
      await expect(contactPost(event()), String(body)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(infoCalls).toHaveLength(0)
  })

  it('never records a submission whose fields are not strings', async () => {
    // The caps only look at `typeof value === 'string'` (see capString), so a non-string
    // field sails past them and reaches `.trim()`. Today that is an uncaught TypeError —
    // a 500 where a 400 belongs — so this asserts only the invariant that survives the
    // fix: whatever the status, such a body is REFUSED and never persisted.
    const cases: Array<[string, string, unknown]> = [
      ['name is a number', 'name', 123],
      ['name is a boolean', 'name', true],
      ['name has a non-callable toString', 'name', { toString: 1 }],
      ['email is a number', 'email', 123],
      ['email is an array', 'email', ['a@b.com']],
      ['message is a number', 'message', 123],
      ['message is an object', 'message', { text: 'hello there' }],
      ['type is a number', 'type', 123]
    ]
    for (const [label, field, value] of cases) {
      bodyToReturn = { ...valid(), [field]: value }
      await expect(contactPost(event()), label).rejects.toBeDefined()
    }
    expect(infoCalls).toHaveLength(0)
  })

  it('enforces the per-field caps with a 413, BEFORE the shape checks', async () => {
    const cases: Array<[string, number, Record<string, unknown>]> = [
      ['name', FIELD_CAPS.contactName, { ...valid(), name: 'x'.repeat(FIELD_CAPS.contactName + 1) }],
      ['email', FIELD_CAPS.contactEmail, { ...valid(), email: `${'x'.repeat(FIELD_CAPS.contactEmail)}@example.com` }],
      ['message', FIELD_CAPS.contactMessage, { ...valid(), message: 'x'.repeat(FIELD_CAPS.contactMessage + 1) }]
    ]
    for (const [label, cap, body] of cases) {
      bodyToReturn = body
      await expect(contactPost(event()), label).rejects.toMatchObject({
        statusCode: 413,
        // The message names the field AND its limit, so the form can point at the
        // offending input instead of showing a generic failure.
        statusMessage: `${label} exceeds the ${cap}-character limit`
      })
    }
    // An over-long field is never persisted, whatever else was wrong with it.
    expect(infoCalls).toHaveLength(0)
  })

  it('measures the caps on the raw field, before the trim', async () => {
    // Cap first, trim second — so surrounding whitespace counts. Reversing the order
    // would let a padded 4 MB field through the size gate on its trimmed length.
    bodyToReturn = { ...valid(), message: `${' '.repeat(10)}${'x'.repeat(FIELD_CAPS.contactMessage - 5)}` }
    await expect(contactPost(event())).rejects.toMatchObject({ statusCode: 413 })
    expect(infoCalls).toHaveLength(0)
  })

  it('accepts a field sitting exactly on its cap', async () => {
    // Off-by-one in the other direction: the caps mirror the form's own maxlength, so a
    // submission the UI allowed must not be refused by the server.
    bodyToReturn = { ...valid(), message: 'x'.repeat(FIELD_CAPS.contactMessage) }
    await expect(contactPost(event())).resolves.toMatchObject({ ok: true })
    expect(lastRecorded().message).toHaveLength(FIELD_CAPS.contactMessage)

    bodyToReturn = { ...valid(), name: 'x'.repeat(FIELD_CAPS.contactName) }
    await expect(contactPost(event())).resolves.toMatchObject({ ok: true })
    expect(lastRecorded().name).toHaveLength(FIELD_CAPS.contactName)
  })

  it('calls an over-long email a size problem (413), not a shape problem (400)', async () => {
    // It is both — 262 characters is over the 254 cap AND over the handler's own RFC
    // ceiling — and the answer must be the 413, because the cap runs first. Getting this
    // backwards would mean a caller who tripped the cap is told to fix their address.
    // (It also means the handler's own `email.length > 254` re-check is unreachable
    // belt-and-braces: trimming can only shorten a string the cap already passed.)
    bodyToReturn = { ...valid(), email: `${'x'.repeat(250)}@example.com` }
    await expect(contactPost(event())).rejects.toMatchObject({
      statusCode: 413,
      statusMessage: expect.stringContaining('254')
    })
    expect(infoCalls).toHaveLength(0)

    // An email that is exactly ON the cap and still shaped wrong gets the 400 instead,
    // which is what proves the 413 above came from the cap and not from the shape check.
    bodyToReturn = { ...valid(), email: 'x'.repeat(FIELD_CAPS.contactEmail) }
    await expect(contactPost(event())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid email'
    })
  })
})

describe('POST /api/contact — storage', () => {
  it('stores one contact_messages row under the id it answers with, and logs nothing', async () => {
    inboundFake.migrated = true
    bodyToReturn = valid()
    const res = await contactPost(event({ origin: 'https://nexow.ai', 'user-agent': 'Mozilla/5.0 (Test)' }))

    expect(res).toEqual({ ok: true, id: res.id })
    expect(inboundFake.tables.contact_messages).toHaveLength(1)
    const row = inboundFake.tables.contact_messages![0]!
    expect(row).toEqual({
      id: res.id,
      received_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      inbox: 'admin@nexow.ai',
      type: 'sales',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      message: 'We would like a team plan for twelve analysts.',
      user_agent: 'Mozilla/5.0 (Test)',
      origin: 'https://nexow.ai'
    })
    expect(infoCalls).toHaveLength(0)
    expect(warnCalls).toHaveLength(0)
  })

  it('still answers 2xx when the table is missing (PGRST205), and the message is in the log', async () => {
    bodyToReturn = valid()
    const res = await contactPost(event())
    expect(res.ok).toBe(true)
    expect(lastRecorded().id).toBe(res.id)
    // One warning, carrying the code — not the message a second time.
    expect(warnCalls).toHaveLength(1)
    expect(warnCalls[0]![1]).toEqual({ code: 'PGRST205' })
    expect(JSON.stringify(warnCalls)).not.toContain('ada@example.com')
  })

  it('still answers 2xx when the deploy has no service key', async () => {
    inboundFake.noServiceKey = true
    bodyToReturn = valid()
    await expect(contactPost(event())).resolves.toMatchObject({ ok: true })
    expect(lastRecorded().email).toBe('ada@example.com')
  })

  it('stores nothing for a rejected submission', async () => {
    inboundFake.migrated = true
    bodyToReturn = { ...valid(), email: 'not-an-email' }
    await expect(contactPost(event())).rejects.toMatchObject({ statusCode: 400 })
    expect(inboundFake.writes).toHaveLength(0)
  })
})

describe('POST /api/contact — mail to the routed inbox', () => {
  /** A real event carrying a CONTACT_MAIL binding and a waitUntil that collects. */
  function mailEvent(send: ((m: ContactMail) => Promise<unknown>) | null, h: Record<string, string> = {}) {
    const ev = makeEvent(h)
    const pending: Promise<unknown>[] = []
    if (send) (ev.context as Record<string, unknown>).cloudflare = { env: { [CONTACT_MAIL_BINDING]: { send } } }
    ;(ev as unknown as { waitUntil: (p: Promise<unknown>) => void }).waitUntil = (p) => { pending.push(p) }
    return { ev, pending }
  }

  it('mails the stored message to its inbox, replying to the sender, without waiting for it', async () => {
    inboundFake.migrated = true
    let release!: () => void
    const sent: ContactMail[] = []
    const send = vi.fn((m: ContactMail) => {
      sent.push(m)
      return new Promise<void>((resolve) => { release = resolve })
    })
    const { ev, pending } = mailEvent(send)
    bodyToReturn = valid()

    // The response resolves while the send is still in flight: it rides waitUntil.
    const res = await contactPost(ev)
    expect(res.ok).toBe(true)
    expect(pending).toHaveLength(1)
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))

    expect(sent[0]).toMatchObject({
      to: 'admin@nexow.ai',
      from: { email: 'contact@nexow.studio' },
      replyTo: 'ada@example.com',
      subject: '[Contact: sales] Ada Lovelace'
    })
    expect(sent[0]!.text).toContain(`Reference: ${res.id}`)
    expect(sent[0]!.text).toContain('We would like a team plan for twelve analysts.')
    release()
    await Promise.all(pending)
  })

  it('still mails when storage is unavailable — the notice matters most then', async () => {
    const send = vi.fn(async () => ({ messageId: 'm1' }))
    const { ev, pending } = mailEvent(send)
    bodyToReturn = valid()
    await expect(contactPost(ev)).resolves.toMatchObject({ ok: true })
    await Promise.all(pending)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('answers 2xx when the send fails, logging the code only', async () => {
    inboundFake.migrated = true
    const send = vi.fn(async () => {
      throw Object.assign(new Error('rate limited'), { code: 'E_RATE_LIMIT_EXCEEDED' })
    })
    const { ev, pending } = mailEvent(send)
    bodyToReturn = valid()
    const res = await contactPost(ev)
    expect(res.ok).toBe(true)
    await Promise.all(pending)
    expect(warnCalls).toEqual([['[contact-mail] not sent', { id: res.id, code: 'E_RATE_LIMIT_EXCEEDED' }]])
  })

  it('answers 2xx and sends nothing when the binding is not provisioned', async () => {
    inboundFake.migrated = true
    const { ev, pending } = mailEvent(null)
    bodyToReturn = valid()
    await expect(contactPost(ev)).resolves.toMatchObject({ ok: true })
    expect(pending).toHaveLength(0)
  })

  it('keeps a CR/LF in the name out of the subject header', async () => {
    const sent: ContactMail[] = []
    const { ev, pending } = mailEvent(async (m) => { sent.push(m) })
    bodyToReturn = { ...valid(), name: 'Ada\r\nBcc: victim@evil.test' }
    await contactPost(ev)
    await Promise.all(pending)
    expect(sent[0]!.subject).not.toMatch(/[\r\n]/)
    expect(sent[0]!.replyTo).toBe('ada@example.com')
  })

  it('sends nothing for a rejected submission', async () => {
    const send = vi.fn(async () => undefined)
    const { ev, pending } = mailEvent(send)
    bodyToReturn = { ...valid(), message: 'hi' }
    await expect(contactPost(ev)).rejects.toMatchObject({ statusCode: 400 })
    expect(pending).toHaveLength(0)
    expect(send).not.toHaveBeenCalled()
  })
})

// The canary that used to live here — asserting health.get.ts was zero bytes and
// therefore 500ing every probe — has done its job: the handler landed, so per its
// own instructions it is gone. Real assertions on what the route returns are in
// test/server/health.get.test.ts.
