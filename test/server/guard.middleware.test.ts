// @vitest-environment node
//
// Unit tests for the server-boundary guard middleware
// `server/middleware/0.guard.ts`. Like the route tests, the handler reads Nitro
// auto-imports (defineEventHandler, createError, getRequestIP, getRequestHeader,
// setResponseHeader) off `globalThis` in this bare node env, so we install them
// before importing the module: defineEventHandler/createError come from `h3` for
// authentic H3Error shapes; the request/response helpers are controllable stubs.

import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { MAX_BODY_BYTES } from '~~/server/utils/requestGuards'

let reqIp = '0.0.0.0'
let reqXff: string | undefined
let reqHeaders: Record<string, string> = {}
const responseHeaders: Record<string, string> = {}

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  // Mirror h3: return the X-Forwarded-For client only when the caller opts in.
  g.getRequestIP = (_e: unknown, opts?: { xForwardedFor?: boolean }) =>
    opts?.xForwardedFor && reqXff ? reqXff : reqIp
  g.getRequestHeader = (_e: unknown, name: string) => reqHeaders[name.toLowerCase()]
  g.setResponseHeader = (_e: unknown, name: string, value: string) => {
    responseHeaders[name.toLowerCase()] = String(value)
  }
})

type Handler = (event: unknown) => unknown
let guard: Handler
beforeAll(async () => {
  const mod = await import('~~/server/middleware/0.guard')
  guard = mod.default as unknown as Handler
})

function event(
  path: string,
  opts: { method?: string; headers?: Record<string, string>; ip?: string; xff?: string } = {}
): unknown {
  reqIp = opts.ip ?? '0.0.0.0'
  reqXff = opts.xff
  // Guarded POSTs must declare a Content-Length; default one so tests that don't
  // care about the size cap aren't rejected with 411. Explicit headers override.
  const method = opts.method ?? 'POST'
  const headers = method === 'POST' ? { 'content-length': '512', ...opts.headers } : { ...opts.headers }
  reqHeaders = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return { path, method }
}

// Run the guard and return the HTTP status it threw (or undefined if it passed).
function statusOf(run: () => unknown): number | undefined {
  try {
    run()
    return undefined
  } catch (e) {
    return (e as { statusCode?: number }).statusCode
  }
}

beforeEach(() => {
  for (const k of Object.keys(responseHeaders)) delete responseHeaders[k]
  reqXff = undefined
  delete process.env.NUXT_CODEGEN_SECRET
  delete process.env.NEXOW_CODEGEN_RPM
  delete process.env.NEXOW_TITLE_RPM
  delete process.env.NEXOW_CONNECTION_RPM
  delete process.env.NEXOW_TRUST_PROXY
  // Platform codegen is ON by default; set it explicitly so the rate-limit / secret /
  // size tests below run past step 0. The kill-switch test sets it to '0' to assert
  // the explicit-disable 503.
  process.env.NEXOW_PLATFORM_CODEGEN = '1'
})

describe('server guard middleware', () => {
  it('passes unguarded paths through untouched', () => {
    expect(statusOf(() => guard(event('/api/health', { ip: 'u1' })))).toBeUndefined()
    expect(responseHeaders['x-ratelimit-limit']).toBeUndefined()
  })

  it('allows a codegen request and sets rate-limit headers', () => {
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'ok1' })))).toBeUndefined()
    expect(responseHeaders['x-ratelimit-limit']).toBe('20')
    expect(Number(responseHeaders['x-ratelimit-remaining'])).toBe(19)
  })

  it('serves the key-spending routes by default (platform codegen on)', () => {
    // Unset flag → platform codegen ON. The routes pass the guard; auth + credits are
    // enforced downstream by openCreditGate (401 anonymous, 402 no credits).
    delete process.env.NEXOW_PLATFORM_CODEGEN
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'def1' })))).toBeUndefined()
    expect(statusOf(() => guard(event('/api/widgets/title', { ip: 'def2' })))).toBeUndefined()
    // The Copilot platform stream shares the codegen scope, so it's on by default too.
    expect(statusOf(() => guard(event('/api/copilot/stream', { ip: 'def3' })))).toBeUndefined()
  })

  it('503s the key-spending routes when explicitly disabled (NEXOW_PLATFORM_CODEGEN=0)', () => {
    process.env.NEXOW_PLATFORM_CODEGEN = '0'
    // Every route that spends the operator's Anthropic key is unavailable…
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'off1' })))).toBe(503)
    expect(statusOf(() => guard(event('/api/links/generate', { ip: 'off2' })))).toBe(503)
    expect(statusOf(() => guard(event('/api/widgets/title', { ip: 'off3' })))).toBe(503)
    expect(statusOf(() => guard(event('/api/copilot/stream', { ip: 'off6' })))).toBe(503)
    // …refused before any rate-limit work (no headers set).
    expect(responseHeaders['x-ratelimit-limit']).toBeUndefined()
    // The 503 fires even with a valid shared secret — the kill-switch wins.
    process.env.NUXT_CODEGEN_SECRET = 's3cret'
    expect(
      statusOf(() =>
        guard(event('/api/widgets/generate', { ip: 'off4', headers: { 'x-nexow-codegen-secret': 's3cret' } }))
      )
    ).toBe(503)
    // BYOK connector proxies stay available (no operator spend) so a fully-local
    // user can still reach CORS-blocked venues.
    expect(statusOf(() => guard(event('/api/connections/binance', { ip: 'off5' })))).toBeUndefined()
    // Widget app deploys / backend calls spend no operator key either — they live
    // under /api/widgets/ but carry their own scope, so the kill-switch skips them.
    expect(statusOf(() => guard(event('/api/widgets/apps/deploy', { ip: 'off7' })))).toBeUndefined()
  })

  it('gates the key-spending routes behind the shared secret when configured', () => {
    process.env.NUXT_CODEGEN_SECRET = 's3cret'
    // No header → 401.
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'sec1' })))).toBe(401)
    // Correct header → allowed.
    expect(
      statusOf(() =>
        guard(event('/api/widgets/generate', { ip: 'sec2', headers: { 'x-nexow-codegen-secret': 's3cret' } }))
      )
    ).toBeUndefined()
    // The title route spends the key too, so it is gated as well.
    expect(statusOf(() => guard(event('/api/widgets/title', { ip: 'sec4' })))).toBe(401)
    // The connector routes are BYOK, so they are not gated by the codegen secret.
    expect(statusOf(() => guard(event('/api/connections/binance', { ip: 'sec3' })))).toBeUndefined()
  })

  it('does not guard non-POST methods (so a CORS preflight is not 401d)', () => {
    process.env.NUXT_CODEGEN_SECRET = 's3cret'
    // OPTIONS preflight can't carry the secret header — must pass through.
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'opt1', method: 'OPTIONS' })))).toBeUndefined()
    expect(responseHeaders['x-ratelimit-limit']).toBeUndefined() // not rate-limited either
  })

  it('gives the title route its own (separate) rate budget', () => {
    expect(statusOf(() => guard(event('/api/widgets/title', { ip: 't1' })))).toBeUndefined()
    expect(responseHeaders['x-ratelimit-limit']).toBe('40') // looser than codegen's 20
    // Exhausting codegen does not touch the title bucket for the same IP.
    process.env.NEXOW_CODEGEN_RPM = '1'
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'mix' })))).toBeUndefined()
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'mix' })))).toBe(429)
    expect(statusOf(() => guard(event('/api/widgets/title', { ip: 'mix' })))).toBeUndefined()
  })

  it('requires a Content-Length on a guarded POST (411 when missing)', () => {
    // Pass headers explicitly with no content-length to override the helper default.
    reqIp = 'len1'
    reqHeaders = { 'x-other': '1' }
    expect(statusOf(() => guard({ path: '/api/widgets/generate', method: 'POST' }))).toBe(411)
  })

  it('returns 429 once the per-IP budget is exhausted', () => {
    process.env.NEXOW_CODEGEN_RPM = '2'
    const hit = () => guard(event('/api/widgets/generate', { ip: 'rl1' }))
    expect(statusOf(hit)).toBeUndefined() // 1
    expect(statusOf(hit)).toBeUndefined() // 2
    expect(statusOf(hit)).toBe(429) // 3 — over budget
    expect(responseHeaders['retry-after']).toBeDefined()
  })

  it('rate-limits each IP independently', () => {
    process.env.NEXOW_CODEGEN_RPM = '1'
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'iA' })))).toBeUndefined()
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'iA' })))).toBe(429)
    // A different IP still has its own budget.
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'iB' })))).toBeUndefined()
  })

  it('ignores a spoofed X-Forwarded-For by default (keys on the socket IP)', () => {
    process.env.NEXOW_CODEGEN_RPM = '1'
    // Same socket IP, different (spoofable) XFF each time → still one shared bucket.
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'sock', xff: '1.1.1.1' })))).toBeUndefined()
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'sock', xff: '2.2.2.2' })))).toBe(429)
  })

  it('honors X-Forwarded-For only when NEXOW_TRUST_PROXY is set', () => {
    process.env.NEXOW_TRUST_PROXY = '1'
    process.env.NEXOW_CODEGEN_RPM = '1'
    // Behind a trusted proxy, the forwarded client IP is the bucket key.
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'proxy', xff: '9.9.9.9' })))).toBeUndefined()
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'proxy', xff: '9.9.9.9' })))).toBe(429)
    // A genuinely different forwarded client still gets its own budget.
    expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'proxy', xff: '8.8.8.8' })))).toBeUndefined()
  })

  it('rejects an over-cap codegen body (413) and allows one within the cap', () => {
    // Read the cap from the source of truth rather than restating it: it is sized to
    // the payload of the day (it grew to megabytes when widget-chat attachments
    // started riding a build turn), and a hard-coded copy here only ever goes stale.
    const over = String(MAX_BODY_BYTES.codegen + 1)
    expect(
      statusOf(() => guard(event('/api/widgets/generate', { ip: 'sz1', headers: { 'content-length': over } })))
    ).toBe(413)
    expect(
      statusOf(() =>
        guard(event('/api/widgets/generate', {
          ip: 'sz2',
          headers: { 'content-length': String(MAX_BODY_BYTES.codegen) }
        }))
      )
    ).toBeUndefined()
  })

  it('applies the smaller connector body cap', () => {
    // The relationship that matters: a body a build turn may legitimately send must
    // still be refused on a connector route.
    expect(MAX_BODY_BYTES.connection).toBeLessThan(MAX_BODY_BYTES.codegen)
    const overConnection = String(MAX_BODY_BYTES.connection + 1)
    expect(
      statusOf(() =>
        guard(event('/api/connections/binance', { ip: 'cz1', headers: { 'content-length': overConnection } }))
      )
    ).toBe(413)
  })

  // POST /api/rum — anonymous performance samples. No account behind them, so the guard is the
  // whole perimeter: a rate limit per address, a tiny body cap, and a declared length (which
  // navigator.sendBeacon always supplies).
  describe('the anonymous performance beacon (/api/rum)', () => {
    beforeEach(() => { delete process.env.NEXOW_RUM_RPM })

    it('lets an anonymous sample through: no secret, no session, a normal-sized body', () => {
      process.env.NUXT_CODEGEN_SECRET = 'fence-everything-else'
      expect(statusOf(() => guard(event('/api/rum', { ip: 'rum-ok', headers: { 'content-length': '420' } })))).toBeUndefined()
      expect(responseHeaders['x-ratelimit-limit']).toBe('20')
    })

    it('refuses a body over 2 KB (413) and one with no declared length (411)', () => {
      expect(MAX_BODY_BYTES.rum).toBe(2048)
      expect(statusOf(() => guard(event('/api/rum', { ip: 'rum-big', headers: { 'content-length': '2049' } })))).toBe(413)
      expect(statusOf(() => guard(event('/api/rum', { ip: 'rum-edge', headers: { 'content-length': '2048' } })))).toBeUndefined()
      // no Content-Length at all (set the request state directly, as the 411 test above does)
      reqIp = 'rum-nolen'
      reqHeaders = { 'x-other': '1' }
      expect(statusOf(() => guard({ path: '/api/rum', method: 'POST' }))).toBe(411)
    })

    it('429s after 20 samples a minute from one address, and not another address', () => {
      const hit = (ip: string) => statusOf(() => guard(event('/api/rum', { ip })))
      for (let i = 0; i < 20; i++) expect(hit('rum-flood')).toBeUndefined()
      expect(hit('rum-flood')).toBe(429)
      expect(hit('rum-other')).toBeUndefined()
    })

    it('does not share a budget with the codegen routes', () => {
      for (let i = 0; i < 20; i++) guard(event('/api/rum', { ip: 'rum-shared' }))
      expect(statusOf(() => guard(event('/api/widgets/generate', { ip: 'rum-shared' })))).toBeUndefined()
    })

    it('honours the operator override NEXOW_RUM_RPM', () => {
      process.env.NEXOW_RUM_RPM = '2'
      const hit = () => statusOf(() => guard(event('/api/rum', { ip: 'rum-rpm' })))
      expect([hit(), hit(), hit()]).toEqual([undefined, undefined, 429])
    })
  })

  describe('marketing forms (/api/newsletter, /api/contact)', () => {
    const allowOrigin = (path: string, origin: string, ip: string) => {
      for (const k of Object.keys(responseHeaders)) delete responseHeaders[k]
      const status = statusOf(() => guard(event(path, { ip, headers: { origin } })))
      return { status, allow: responseHeaders['access-control-allow-origin'] }
    }

    it('puts CORS headers on a guard 429, so the browser can read it', () => {
      for (let i = 0; i < 10; i++) allowOrigin('/api/newsletter', 'https://nexow.ai', 'mkt-flood')
      expect(allowOrigin('/api/newsletter', 'https://nexow.ai', 'mkt-flood')).toEqual({ status: 429, allow: 'https://nexow.ai' })
    })

    it('allows the nexow-web Pages previews and nothing that merely looks like them', () => {
      expect(allowOrigin('/api/contact', 'https://dev.nexow-web.pages.dev', 'mkt-a').allow).toBe('https://dev.nexow-web.pages.dev')
      expect(allowOrigin('/api/contact', 'https://nexow-web.pages.dev', 'mkt-b').allow).toBe('https://nexow-web.pages.dev')
      for (const bad of ['https://evil-nexow-web.pages.dev', 'https://nexow-web.pages.dev.evil.com', 'http://dev.nexow-web.pages.dev', 'https://a.b.nexow-web.pages.dev']) {
        expect(allowOrigin('/api/contact', bad, `mkt-${bad}`).allow).toBeUndefined()
      }
    })

    it('leaves other guarded routes without marketing CORS', () => {
      expect(allowOrigin('/api/community/report', 'https://nexow.ai', 'mkt-c').allow).toBeUndefined()
    })
  })
})
