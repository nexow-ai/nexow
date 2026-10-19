// @vitest-environment node
//
// The Workers for Platforms outbound Worker (workers/widget-apps-outbound) is the
// wall a widget backend's bare `fetch()` hits. It is pure, so it is imported and
// driven directly: the allow/refuse matrix, the refusal body the prelude surfaces,
// and that an allowed request is forwarded as-is to the platform fetch.

import { describe, it, expect, vi, afterEach } from 'vitest'
import worker, { checkOutbound, parseAllowedHosts } from '~~/workers/widget-apps-outbound/src/index.mjs'

const ALLOWED = parseAllowedHosts('api.exchange.com, Feeds.Example.org,,')

describe('outbound worker: checkOutbound', () => {
  it('allows only https to a declared hostname (case-insensitive, exact)', () => {
    expect(checkOutbound('https://api.exchange.com/v1/ticker?x=1', ALLOWED)).toEqual({ ok: true, host: 'api.exchange.com' })
    expect(checkOutbound('https://API.Exchange.COM/', ALLOWED).ok).toBe(true)
    expect(checkOutbound('https://feeds.example.org/rss', ALLOWED).ok).toBe(true)
    expect(checkOutbound('https://sub.api.exchange.com/', ALLOWED)).toMatchObject({ ok: false, reason: 'egress to sub.api.exchange.com is not declared in app.json permissions.egress' })
    expect(checkOutbound('https://other.example.com/', ALLOWED)).toMatchObject({ ok: false, reason: 'egress to other.example.com is not declared in app.json permissions.egress' })
    expect(checkOutbound('https://api.exchange.com/', new Set()).ok).toBe(false)
  })

  it('refuses http, IP literals, localhost and private-suffix names regardless of the allow-list', () => {
    const permissive = parseAllowedHosts('127.0.0.1,10.0.0.1,localhost,metadata.google.internal,printer.local,[::1],intranet,api.exchange.com')
    const refused = [
      'http://api.exchange.com/',
      'ftp://api.exchange.com/',
      'https://127.0.0.1/',
      'https://10.0.0.1/',
      'https://0x7f000001/',
      'https://2130706433/',
      'https://[::1]/',
      'https://[fd00::1]/',
      'https://localhost/',
      'https://app.localhost/',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://printer.local/',
      'https://intranet/',
      'https://router.lan/',
      'https://box.home.arpa/'
    ]
    for (const url of refused) {
      const verdict = checkOutbound(url, permissive)
      expect(verdict.ok, url).toBe(false)
    }
    expect(checkOutbound('https://127.0.0.1/', permissive)).toMatchObject({ reason: expect.stringContaining('IP literals') })
    expect(checkOutbound('http://api.exchange.com/', permissive)).toMatchObject({ reason: expect.stringContaining('only https') })
  })

  it('refuses our own surfaces and the Supabase host even when declared', () => {
    const sneaky = parseAllowedHosts('x.nexow.ai,nexow.ai,nexow.workers.dev,abc.supabase.co,abc.supabase.in')
    for (const url of ['https://x.nexow.ai/_wa/db', 'https://nexow.ai/', 'https://nexow.workers.dev/', 'https://abc.supabase.co/rest/v1/x', 'https://abc.supabase.in/']) {
      expect(checkOutbound(url, sneaky).ok, url).toBe(false)
    }
  })

  it('never throws on garbage', () => {
    expect(checkOutbound('not a url', ALLOWED).ok).toBe(false)
    expect(checkOutbound('', ALLOWED).ok).toBe(false)
    expect(parseAllowedHosts(undefined).size).toBe(0)
    expect(parseAllowedHosts(42 as unknown as string).size).toBe(0)
  })
})

describe('outbound worker: fetch handler', () => {
  const realFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = realFetch })

  it('forwards an allowed request untouched and answers 403 JSON for a refused one', async () => {
    const forwarded: Request[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      forwarded.push(input as Request)
      return new Response('upstream', { status: 200 })
    }) as typeof globalThis.fetch

    const env = { allowedHosts: 'api.exchange.com', deploymentId: 'dep-1' }
    const req = new Request('https://api.exchange.com/v1/x', { method: 'POST', body: 'q', headers: { 'x-custom': '1' } })
    const ok = await worker.fetch(req, env)
    expect(ok.status).toBe(200)
    expect(await ok.text()).toBe('upstream')
    expect(forwarded).toHaveLength(1)
    expect(forwarded[0]).toBe(req)

    const refused = await worker.fetch(new Request('https://evil.example.com/'), env)
    expect(refused.status).toBe(403)
    expect(refused.headers.get('content-type')).toBe('application/json')
    expect(await refused.json()).toEqual({ error: 'egress to evil.example.com is not declared in app.json permissions.egress', deploymentId: 'dep-1' })
    expect(forwarded).toHaveLength(1)

    // No parameters at all (misconfigured binding) → nothing is allowed.
    const bare = await worker.fetch(new Request('https://api.exchange.com/'), {})
    expect(bare.status).toBe(403)
    vi.restoreAllMocks()
  })
})
