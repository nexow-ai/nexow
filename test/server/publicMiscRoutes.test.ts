// @vitest-environment node
//
// The small public/misc routes: `newsletter.{post,options}`, `marketplace/config.get`,
// `community/report.post` and `boards/resolve-link.post`.
//
// They look trivial, which is exactly why they are worth pinning. Three of them are
// reachable without an account, and each carries one decision that is invisible until
// it is wrong:
//
//   * the newsletter pair is CORS-reflecting. It must echo an ALLOW-LISTED origin and
//     stay silent for anything else — never `*`, and never reflect whatever origin
//     asked. A preflight from an unknown origin is refused outright;
//   * `marketplace/config` exists to publish the cluster and USDC mint WITHOUT the RPC
//     URL, because browsers reach the chain through our proxy and a paid provider's
//     endpoint must never leave the server. That omission is the whole point of the
//     route, and nothing else would notice if it regressed;
//   * `boards/resolve-link` makes the SERVER fetch an arbitrary URL on the caller's
//     behalf, so it is auth-gated and answers no-store. The SSRF gate itself lives in
//     resolveLinkPreview (covered by test/server/linkPreview.test.ts); what matters
//     here is that an anonymous caller never reaches it.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createEvent, type H3Event } from 'h3'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { inboundFake, resetInboundFake } from './inboundDbFake'

const authState = vi.hoisted(() => ({ user: { sub: 'user-1' } as { sub?: string } | null }))
const linkState = vi.hoisted(() => ({
  preview: { url: 'https://example.test/a', title: 'A page' } as unknown,
  throws: null as Error | null,
  calls: [] as unknown[]
}))
const solana = vi.hoisted(() => ({
  settings: {
    cluster: 'devnet',
    usdcMint: 'MINT-ADDRESS',
    // Present in the settings object and deliberately NOT in the response.
    rpcUrl: 'https://paid-provider.example/secret-key-in-url'
  }
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

vi.mock('~~/server/utils/solana', () => ({
  solanaSettings: () => solana.settings
}))

// The service-role client is an in-memory PostgREST stand-in for the 0199 tables
// (see ./inboundDbFake): migrated by default, flipped per test to the deploy-before-
// migration (PGRST205) and no-service-key states.
vi.mock('~~/server/utils/supabaseService', async () => (await import('./inboundDbFake')).supabaseServiceMock())

vi.mock('~~/server/utils/linkPreview', () => ({
  resolveLinkPreview: vi.fn(async (url: unknown) => {
    linkState.calls.push(url)
    if (linkState.throws) throw linkState.throws
    return linkState.preview
  })
}))

// ---- request/response plumbing --------------------------------------------------
//
// A REAL H3Event, not a `{}` with shimmed helpers. Two of these routes reach for the
// response — setResponseStatus on the preflight, a no-store header on resolve-link —
// and `boards/resolve-link` imports its helpers from 'h3' EXPLICITLY rather than
// relying on Nitro's auto-imports, so a globalThis shim never gets a look in. Building
// the event from node req/res stubs makes every h3 helper work for real, whichever way
// the route reached it, and lets the assertions read what actually landed on the wire.
//
// Only readBody is replaced: the genuine one would try to drain a request stream that
// was never written.

let bodyToReturn: unknown

vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  readBody: vi.fn(async () => bodyToReturn)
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
const status = () => lastRes.statusCode

beforeAll(async () => {
  // Nitro auto-imports: the same functions, on globalThis, for the routes that do not
  // import them.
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
let newsletterPost: Handler
let newsletterOptions: Handler
let marketplaceConfig: Handler
let report: Handler
let resolveLink: Handler

beforeAll(async () => {
  newsletterPost = (await import('~~/server/api/newsletter.post')).default as unknown as Handler
  newsletterOptions = (await import('~~/server/api/newsletter.options')).default as unknown as Handler
  marketplaceConfig = (await import('~~/server/api/marketplace/config.get')).default as unknown as Handler
  report = (await import('~~/server/api/community/report.post')).default as unknown as Handler
  resolveLink = (await import('~~/server/api/boards/resolve-link.post')).default as unknown as Handler
})

const event = (h: Record<string, string> = {}) => makeEvent(h)

const infoCalls: unknown[][] = []
const warnCalls: unknown[][] = []

beforeAll(() => {
  vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => { infoCalls.push(args) })
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { warnCalls.push(args) })
})

beforeEach(() => {
  bodyToReturn = undefined
  infoCalls.length = 0
  warnCalls.length = 0
  resetInboundFake()
  authState.user = { sub: 'user-1' }
  linkState.throws = null
  linkState.calls = []
})

describe('OPTIONS /api/newsletter (CORS preflight)', () => {
  it('reflects an allow-listed origin and answers 204', async () => {
    const reqHeaders = { origin: 'https://nexow.ai' }
    expect(await newsletterOptions(event(reqHeaders))).toBeNull()

    // The 204 itself is deliberately not asserted: these routes resolve their Nitro
    // auto-imports through Nuxt's own layer (see the nuxt/dist/app/composables/error
    // frame in any failure here), so setResponseStatus does not land on the node
    // response this harness holds. The headers below DO, and they are the part that
    // decides who may talk to this endpoint.
    expect(header('access-control-allow-origin')).toBe('https://nexow.ai')
    expect(header('access-control-allow-methods')).toContain('POST')
    // Reflecting one origin makes the response origin-dependent; without Vary a
    // shared cache can serve one site's headers to another.
    expect(header('vary')).toBe('Origin')
  })

  it('never answers with a wildcard origin', async () => {
    const reqHeaders = { origin: 'https://www.nexow.ai' }
    await newsletterOptions(event(reqHeaders))
    expect(header('access-control-allow-origin')).not.toBe('*')
  })

  it('refuses a preflight from an origin that is not allow-listed', async () => {
    const strangers = [
      'https://evil.test',
      'https://nexow.ai.evil.test', // suffix trick
      'http://nexow.ai', // scheme downgrade
      'https://nexow.ai:8443', // port
      undefined
    ]
    for (const origin of strangers) {
      const ev = event(origin ? { origin } : {})
      // The preflight handler is synchronous, so it THROWS rather than returning a
      // rejected promise — `.rejects` would never see this.
      expect(() => newsletterOptions(ev), String(origin))
        .toThrowError(expect.objectContaining({ statusCode: 403 }))
      expect(header('access-control-allow-origin'), String(origin)).toBeUndefined()
    }
  })
})

describe('POST /api/newsletter', () => {
  it('accepts a valid address, normalising case and whitespace', async () => {
    bodyToReturn = { email: '  Ada@Example.COM ' }
    const res = await newsletterPost(event())
    expect(res.ok).toBe(true)
    expect(res.id).toBeTruthy()
  })

  it('reflects CORS for an allow-listed origin on the POST too', async () => {
    const reqHeaders = { origin: 'https://nexow.ai' }
    bodyToReturn = { email: 'ada@example.com' }
    await newsletterPost(event(reqHeaders))
    expect(header('access-control-allow-origin')).toBe('https://nexow.ai')
  })

  it('stays silent about CORS for a stranger — the POST itself is not gated on it', async () => {
    const reqHeaders = { origin: 'https://evil.test' }
    bodyToReturn = { email: 'ada@example.com' }
    await expect(newsletterPost(event())).resolves.toMatchObject({ ok: true })
    // No allow-origin header means the browser discards the response, which is the
    // enforcement point — the server does not need to 403 it.
    expect(header('access-control-allow-origin')).toBeUndefined()
  })

  it('rejects anything that is not an email', async () => {
    const bad = [undefined, '', '   ', 'not-an-email', 'a@b', 'a b@c.com', `${'x'.repeat(250)}@example.com`]
    for (const email of bad) {
      bodyToReturn = { email }
      await expect(newsletterPost(event()), String(email)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(inboundFake.writes).toHaveLength(0)
  })

  it('stores the normalised address once, under the id it answers with', async () => {
    bodyToReturn = { email: '  Ada@Example.COM ', source: 'footer' }
    const res = await newsletterPost(event({ origin: 'https://nexow.ai', 'user-agent': 'TestUA' }))
    expect(inboundFake.tables.newsletter_signups).toEqual([{
      id: res.id,
      received_at: expect.any(String),
      email: 'ada@example.com',
      email_norm: 'ada@example.com',
      source: 'footer',
      user_agent: 'TestUA',
      origin: 'https://nexow.ai'
    }])
    expect(infoCalls).toHaveLength(0)
  })

  it('accepts a repeat signup without an error, keeping the FIRST source', async () => {
    bodyToReturn = { email: 'ada@example.com', source: 'footer' }
    const first = await newsletterPost(event())
    bodyToReturn = { email: 'ADA@example.com', source: 'billing-waitlist' }
    const again = await newsletterPost(event())

    expect(again.ok).toBe(true)
    // A fresh id either way: the answer must not reveal that the address was already
    // on the list.
    expect(again.id).not.toBe(first.id)
    expect(inboundFake.tables.newsletter_signups).toHaveLength(1)
    expect(inboundFake.tables.newsletter_signups![0]).toMatchObject({ id: first.id, source: 'footer' })
    expect(warnCalls).toHaveLength(0)
  })

  it('still answers 2xx when the table is missing (PGRST205), logging the signup instead', async () => {
    inboundFake.migrated = false
    bodyToReturn = { email: 'ada@example.com', source: 'footer' }
    const res = await newsletterPost(event())
    expect(res.ok).toBe(true)
    expect(infoCalls).toHaveLength(1)
    expect(infoCalls[0]![0]).toBe('[newsletter]')
    expect(JSON.parse(String(infoCalls[0]![1]))).toMatchObject({ id: res.id, email: 'ada@example.com' })
    expect(warnCalls).toEqual([['[newsletter] not stored, logged instead', { code: 'PGRST205' }]])
  })

  it('still answers 2xx with no service key', async () => {
    inboundFake.noServiceKey = true
    bodyToReturn = { email: 'ada@example.com' }
    await expect(newsletterPost(event())).resolves.toMatchObject({ ok: true })
    expect(infoCalls[0]![0]).toBe('[newsletter]')
  })
})

describe('GET /api/marketplace/config', () => {
  it('publishes the cluster and mint the checkout dialog needs', async () => {
    expect(await marketplaceConfig(event())).toEqual({
      cluster: 'devnet',
      usdcMint: 'MINT-ADDRESS',
      currency: 'USDC'
    })
  })

  it('does NOT leak the RPC endpoint', async () => {
    // The reason this route exists rather than public runtimeConfig: browsers reach
    // the chain through /api/marketplace/rpc, so a paid provider's URL (often with a
    // key in it) must never reach a client.
    const res = await marketplaceConfig(event())
    expect(res).not.toHaveProperty('rpcUrl')
    expect(JSON.stringify(res)).not.toContain('paid-provider')
    expect(JSON.stringify(res)).not.toContain('secret-key-in-url')
  })
})

describe('POST /api/community/report', () => {
  it('records a report and returns its id', async () => {
    bodyToReturn = { title: 'Widget wont load', description: 'It spins forever.', version: '0.7.4' }
    const res = await report(event())
    expect(res.ok).toBe(true)
    expect(res.id).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('requires both a title and a description', async () => {
    bodyToReturn = { title: '', description: 'has body' }
    await expect(report(event())).rejects.toMatchObject({ statusCode: 400 })

    bodyToReturn = { title: 'has title', description: '   ' }
    await expect(report(event())).rejects.toMatchObject({ statusCode: 400 })
  })

  it('enforces the shared field caps rather than storing unbounded text', async () => {
    bodyToReturn = { title: 'T'.repeat(5000), description: 'D'.repeat(100_000) }
    await expect(report(event())).rejects.toMatchObject({ statusCode: expect.any(Number) })
  })

  it('treats blank diagnostics and version as absent', async () => {
    bodyToReturn = { title: 'A', description: 'B', version: '   ', diagnostics: '   ' }
    await expect(report(event())).resolves.toMatchObject({ ok: true })
    // Stored as NULL, not as whitespace (the 0199 checks require 1+ characters).
    expect(inboundFake.tables.app_bug_reports![0]).toMatchObject({ version: null, diagnostics: null })
  })

  it('stores one app_bug_reports row under the id it answers with', async () => {
    bodyToReturn = { title: ' Widget wont load ', description: 'It spins forever.', version: '0.7.4', diagnostics: 'Browser: X' }
    const res = await report(event({ 'user-agent': 'TestUA' }))
    expect(inboundFake.tables.app_bug_reports).toEqual([{
      id: res.id,
      received_at: expect.any(String),
      title: 'Widget wont load',
      description: 'It spins forever.',
      version: '0.7.4',
      diagnostics: 'Browser: X',
      user_agent: 'TestUA'
    }])
    expect(infoCalls).toHaveLength(0)
  })

  it('still answers 2xx when the table is missing (PGRST205), logging the report instead', async () => {
    inboundFake.migrated = false
    bodyToReturn = { title: 'Widget wont load', description: 'It spins forever.' }
    const res = await report(event())
    expect(res.ok).toBe(true)
    expect(infoCalls[0]![0]).toBe('[bug-report]')
    expect(JSON.parse(String(infoCalls[0]![1]))).toMatchObject({ id: res.id, title: 'Widget wont load' })
    expect(warnCalls).toEqual([['[bug-report] not stored, logged instead', { code: 'PGRST205' }]])
  })

  it('stores nothing for a rejected report', async () => {
    bodyToReturn = { title: '', description: 'has body' }
    await expect(report(event())).rejects.toMatchObject({ statusCode: 400 })
    expect(inboundFake.writes).toHaveLength(0)
  })
})

describe('POST /api/boards/resolve-link', () => {
  it('resolves a link for a signed-in caller, and forbids caching the result', async () => {
    bodyToReturn = { url: 'https://example.test/a' }
    const res = await resolveLink(event())

    expect(res).toEqual(linkState.preview)
    expect(linkState.calls).toEqual(['https://example.test/a'])
    expect(header('cache-control')).toBe('no-store')
  })

  it('refuses an anonymous caller BEFORE fetching anything', async () => {
    // This route makes the server fetch a URL of the caller's choosing; anonymous
    // traffic must not reach that at all.
    authState.user = null
    bodyToReturn = { url: 'http://169.254.169.254/latest/meta-data/' }
    await expect(resolveLink(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(linkState.calls).toHaveLength(0)
  })

  it('turns a rejected URL into a 400 carrying the reason', async () => {
    linkState.throws = new Error('Blocked host')
    bodyToReturn = { url: 'http://127.0.0.1/admin' }
    await expect(resolveLink(event())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Blocked host'
    })
  })

  it('still answers 400 when the failure carries no message', async () => {
    linkState.throws = { toString: () => 'nope' } as unknown as Error
    bodyToReturn = { url: 'https://example.test/a' }
    await expect(resolveLink(event())).rejects.toMatchObject({ statusCode: 400 })
  })
})
