// @vitest-environment node
//
// Unit tests for the custom-API proxy `server/api/connections/custom-api.post.ts`
// — the first connector proxy in this codebase where the UPSTREAM HOST is
// caller-influenced (a connection's own configured base URL) rather than fixed in
// an adapter. Focus: the SSRF boundary (reused from openHttp), the own-origin
// block this route specifically needs that no other connector proxy does, auth
// attachment per authType, and that a redirect hop drops the credential.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { createError, defineEventHandler, getRequestURL } from 'h3'

const cfgState = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, unknown> }))
vi.mock('#app/nuxt', () => ({
  useRuntimeConfig: () => cfgState.runtimeConfig
}))

let bodyToReturn: unknown
const requestUrlMock = vi.fn(() => new URL('https://widgets.nexow.ai/api/connections/custom-api'))

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.getRequestURL = requestUrlMock
})

type Handler = (event: unknown) => Promise<unknown>
let handler: Handler

beforeAll(async () => {
  const mod = await import('~~/server/api/connections/custom-api.post')
  handler = mod.default as unknown as Handler
})

const realFetch = globalThis.fetch

function mockFetch(impl: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const spy = vi.fn(async (input: unknown, init?: RequestInit) => impl(String(input), init))
  globalThis.fetch = spy as unknown as typeof fetch
  return spy
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

const fakeEvent = () => ({}) as unknown

beforeEach(() => {
  bodyToReturn = undefined
  cfgState.runtimeConfig = {}
  requestUrlMock.mockReturnValue(new URL('https://widgets.nexow.ai/api/connections/custom-api'))
})

afterEach(() => {
  globalThis.fetch = realFetch
  vi.restoreAllMocks()
})

describe('POST /api/connections/custom-api', () => {
  it('GETs baseUrl+path+params and returns {status,data,text}', async () => {
    const spy = mockFetch(() => json({ ok: true }))
    bodyToReturn = { baseUrl: 'https://api.example.com', path: '/v1/items', params: { limit: '10' } }

    const res = await handler(fakeEvent())
    expect(res).toEqual({ status: 200, data: { ok: true }, text: '{"ok":true}' })
    expect(spy).toHaveBeenCalledTimes(1)
    const [url] = spy.mock.calls[0] as [URL]
    expect(String(url)).toBe('https://api.example.com/v1/items?limit=10')
  })

  it('returns a non-2xx upstream status rather than throwing', async () => {
    mockFetch(() => json({ error: 'nope' }, 404))
    bodyToReturn = { baseUrl: 'https://api.example.com', path: '/missing' }
    const res = await handler(fakeEvent())
    expect(res).toEqual({ status: 404, data: { error: 'nope' }, text: '{"error":"nope"}' })
  })

  it('rejects a missing base URL with 400 and never calls upstream', async () => {
    const spy = mockFetch(() => json({}))
    bodyToReturn = { path: '/x' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Missing base URL' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('rejects a path that does not start with /, or that traverses or embeds a scheme', async () => {
    const spy = mockFetch(() => json({}))
    for (const path of ['x', '//evil.com/x', '/../secrets', '/x/../../y', 'https://evil.com/x']) {
      bodyToReturn = { baseUrl: 'https://api.example.com', path }
      await expect(handler(fakeEvent()), path).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(spy).not.toHaveBeenCalled()
  })

  it('reuses the SSRF boundary: refuses a base URL pointing at a private/loopback/metadata host', async () => {
    const spy = mockFetch(() => json({}))
    for (const baseUrl of ['https://127.0.0.1', 'https://169.254.169.254', 'https://localhost', 'http://api.example.com']) {
      bodyToReturn = { baseUrl, path: '/x' }
      await expect(handler(fakeEvent()), baseUrl).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(spy).not.toHaveBeenCalled()
  })

  it('blocks the app\'s own origin as a base URL — this route must not become a pivot into first-party endpoints', async () => {
    const spy = mockFetch(() => json({}))
    requestUrlMock.mockReturnValue(new URL('https://widgets.nexow.ai/api/connections/custom-api'))
    bodyToReturn = { baseUrl: 'https://widgets.nexow.ai', path: '/api/internal/secret' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'That host is not reachable from a custom API connection'
    })
    expect(spy).not.toHaveBeenCalled()
  })

  it('blocks the Supabase project origin as a base URL', async () => {
    const spy = mockFetch(() => json({}))
    cfgState.runtimeConfig = { public: { supabase: { url: 'https://xyzcompany.supabase.co' } } }
    bodyToReturn = { baseUrl: 'https://xyzcompany.supabase.co', path: '/rest/v1/secrets' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(spy).not.toHaveBeenCalled()
  })

  it('attaches a header-type auth as the configured header name', async () => {
    const spy = mockFetch(() => json({}))
    bodyToReturn = {
      baseUrl: 'https://api.example.com',
      authType: 'header',
      authHeaderName: 'X-API-Key',
      apiKey: 'secret',
      path: '/x'
    }
    await handler(fakeEvent())
    const [, init] = spy.mock.calls[0] as [string, RequestInit]
    expect((init.headers as Record<string, string>)['X-API-Key']).toBe('secret')
  })

  it('attaches a bearer-type auth as an Authorization header', async () => {
    const spy = mockFetch(() => json({}))
    bodyToReturn = { baseUrl: 'https://api.example.com', authType: 'bearer', apiKey: 'secret', path: '/x' }
    await handler(fakeEvent())
    const [, init] = spy.mock.calls[0] as [string, RequestInit]
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer secret')
  })

  it('attaches a query-type auth as a query param, overriding a same-named widget param', async () => {
    const spy = mockFetch(() => json({}))
    bodyToReturn = {
      baseUrl: 'https://api.example.com',
      authType: 'query',
      authQueryParam: 'api_key',
      apiKey: 'real-key',
      path: '/x',
      params: { api_key: 'attacker-supplied', q: 'test' }
    }
    await handler(fakeEvent())
    const [url] = spy.mock.calls[0] as [string]
    const qs = new URL(url).searchParams
    expect(qs.get('api_key')).toBe('real-key')
    expect(qs.get('q')).toBe('test')
  })

  it('defaults an unknown authType to none rather than attaching anything', async () => {
    const spy = mockFetch(() => json({}))
    bodyToReturn = { baseUrl: 'https://api.example.com', authType: 'sudo', apiKey: 'secret', path: '/x' }
    await handler(fakeEvent())
    const [, init] = spy.mock.calls[0] as [string, RequestInit]
    const headers = init.headers as Record<string, string>
    expect(headers.authorization).toBeUndefined()
    expect(Object.values(headers)).not.toContain('secret')
  })

  it('re-validates a redirect against the same SSRF rules before following it', async () => {
    mockFetch(() => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }))
    bodyToReturn = { baseUrl: 'https://api.example.com', path: '/redir' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
  })

  it('drops the auth header on a redirect hop, even to another allowed host', async () => {
    const spy = mockFetch((url) =>
      url.includes('/redir')
        ? new Response(null, { status: 302, headers: { location: 'https://other.example.com/final' } })
        : json({ ok: true })
    )
    bodyToReturn = {
      baseUrl: 'https://api.example.com',
      authType: 'bearer',
      apiKey: 'secret',
      path: '/redir'
    }
    const res = await handler(fakeEvent())
    expect(res).toEqual({ status: 200, data: { ok: true }, text: '{"ok":true}' })
    expect(spy).toHaveBeenCalledTimes(2)
    const [, hopInit] = spy.mock.calls[1] as [string, RequestInit]
    expect((hopInit.headers as Record<string, string>).authorization).toBeUndefined()
  })

  it('refuses a response that declares itself too large', async () => {
    mockFetch(() => new Response('x', { status: 200, headers: { 'content-length': String(10 * 1024 * 1024) } }))
    bodyToReturn = { baseUrl: 'https://api.example.com', path: '/big' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 413 })
  })
})
