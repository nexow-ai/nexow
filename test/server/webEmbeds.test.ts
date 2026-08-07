// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildServerEmbedHtml,
  checkWebEmbed,
  detectFrameBlock,
  fetchServerEmbed,
  normalizeWebEmbedUrl,
  remoteBrowserViewerUrl,
  SERVER_EMBED_MAX_BYTES,
  startRemoteBrowserEmbed
} from '~~/server/utils/webEmbeds'

describe('web embed policy detection', () => {
  it('detects frame-ancestors self as blocked for a third-party embed', () => {
    expect(
      detectFrameBlock({
        targetUrl: 'https://www.forexfactory.com/',
        ancestorOrigin: 'https://app.nexow.ai',
        contentSecurityPolicy: "frame-ancestors 'self'",
        xFrameOptions: null
      })
    ).toMatchObject({
      reason: 'frame-ancestors',
      header: 'content-security-policy',
      headerValue: "frame-ancestors 'self'"
    })
  })

  it('allows frame-ancestors sources that include the app origin', () => {
    expect(
      detectFrameBlock({
        targetUrl: 'https://example.com/',
        ancestorOrigin: 'https://app.nexow.ai',
        contentSecurityPolicy: 'default-src https:; frame-ancestors https://app.nexow.ai',
        xFrameOptions: null
      })
    ).toBeNull()
  })

  it('detects x-frame-options sameorigin as blocked across origins', () => {
    expect(
      detectFrameBlock({
        targetUrl: 'https://example.com/',
        ancestorOrigin: 'https://app.nexow.ai',
        contentSecurityPolicy: null,
        xFrameOptions: 'SAMEORIGIN'
      })
    ).toMatchObject({
      reason: 'x-frame-options',
      headerValue: 'SAMEORIGIN'
    })
  })

  it('falls back to a lightweight GET when HEAD exposes no frame policy', async () => {
    const originalFetch = globalThis.fetch
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'HEAD') {
        return new Response('', { status: 200 })
      }
      return new Response('', {
        status: 206,
        headers: { 'x-frame-options': 'DENY' }
      })
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    try {
      await expect(checkWebEmbed('https://blocked.example/', 'https://app.nexow.ai')).resolves.toMatchObject({
        url: 'https://blocked.example/',
        finalUrl: 'https://blocked.example/',
        embeddable: false,
        block: {
          reason: 'x-frame-options',
          headerValue: 'DENY'
        }
      })
      expect(fetchMock).toHaveBeenNthCalledWith(1, 'https://blocked.example/', expect.objectContaining({
        method: 'HEAD'
      }))
      expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://blocked.example/', expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Range: 'bytes=0-0' })
      }))
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('web embed URL guard', () => {
  it('accepts public HTTPS URLs', () => {
    expect(normalizeWebEmbedUrl('https://www.forexfactory.com/').toString()).toBe('https://www.forexfactory.com/')
  })

  it('rejects non-HTTPS and local/private URLs', () => {
    expect(() => normalizeWebEmbedUrl('http://example.com')).toThrow('HTTPS')
    expect(() => normalizeWebEmbedUrl('https://localhost')).toThrow('Local or private')
    expect(() => normalizeWebEmbedUrl('https://127.0.0.1')).toThrow('Local or private')
    expect(() => normalizeWebEmbedUrl('https://192.168.1.10')).toThrow('Local or private')
  })

  // REGRESSION. `URL.hostname` keeps the brackets on an IPv6 literal, so the
  // prefix tests this guard used to run (`startsWith('fd')`, `'fc'`, `'fe80:'`)
  // could never match — the string they saw was "[fd00::1]". Every address below
  // passed the guard unchanged and was fetched, and `assertPublicViewerUrl`
  // shares the helper, so a remote-browser provider could hand back a
  // loopback-over-IPv6 viewer URL for the client to iframe.
  describe('IPv6 private ranges', () => {
    it.each([
      ['unique local', 'https://[fd00::1]/'],
      ['unique local, fc half', 'https://[fc00::1]/'],
      ['link local', 'https://[fe80::1]/'],
      ['link local, upper half', 'https://[febf::1]/'],
      ['loopback', 'https://[::1]/'],
      ['unspecified', 'https://[::]/'],
      // The URL parser normalises this to [::ffff:7f00:1] — it looks nothing
      // like 127.0.0.1 and routes straight there.
      ['IPv4-mapped loopback', 'https://[::ffff:127.0.0.1]/'],
      ['IPv4-mapped link-local metadata', 'https://[::ffff:169.254.169.254]/'],
      ['IPv4-mapped RFC1918', 'https://[::ffff:10.0.0.1]/'],
      ['IPv4-compatible loopback', 'https://[::127.0.0.1]/'],
      ['site local (deprecated, still private)', 'https://[fec0::1]/']
    ])('refuses %s', (_label, url) => {
      expect(() => normalizeWebEmbedUrl(url)).toThrow('Local or private')
    })

    // The gate must not swing the other way and start refusing real hosts.
    it.each([
      'https://[2606:4700:4700::1111]/',
      'https://[2001:4860:4860::8888]/',
      'https://[fe00::1]/',
      'https://[2a00:1450:4001:80f::200e]/'
    ])('still allows the public address %s', (url) => {
      expect(() => normalizeWebEmbedUrl(url)).not.toThrow()
    })
  })
})

// REGRESSION. Both embed fetches used `redirect: 'follow'` and nothing re-checked
// where they landed: the gate only ever saw the first URL. A public HTTPS page
// that 302s to the cloud metadata endpoint or to an RFC1918 address was followed,
// and for the server preview that private host's body was handed back as `html`.
describe('web embed redirects', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  /** Answer the first URL with a redirect to `to`, then serve HTML. */
  function redirectOnceTo(to: string) {
    const calls: string[] = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      calls.push(url)
      if (calls.length === 1) {
        return new Response('', { status: 302, headers: { location: to } })
      }
      return new Response('<html><body>SECRET</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' }
      })
    }) as unknown as typeof fetch
    return calls
  }

  it.each([
    ['the cloud metadata endpoint', 'http://169.254.169.254/latest/meta-data/'],
    ['an RFC1918 address', 'https://10.0.0.5/admin'],
    ['loopback', 'https://127.0.0.1/'],
    ['loopback over IPv6', 'https://[::1]/'],
    ['a unique-local IPv6 host', 'https://[fd00::1]/']
  ])('refuses to follow a redirect to %s', async (_label, target) => {
    const calls = redirectOnceTo(target)

    await expect(fetchServerEmbed('https://news.example.test/')).rejects.toThrow(
      /Local or private|Only HTTPS/
    )
    // It stopped AT the redirect: the private host was never contacted, so its
    // body could not have come back as `html`.
    expect(calls).toEqual(['https://news.example.test/'])
  })

  it('follows a redirect that stays public, and reports where it landed', async () => {
    redirectOnceTo('https://news.example.test/markets')

    const result = await fetchServerEmbed('https://news.example.test/')

    expect(result.finalUrl).toBe('https://news.example.test/markets')
    expect(result.html).toContain('SECRET')
  })

  // A relative Location is resolved against the hop it came from, so it cannot be
  // used to change host — but it still has to be re-checked rather than trusted.
  it('resolves a relative redirect against the hop that sent it', async () => {
    const calls = redirectOnceTo('/markets')

    const result = await fetchServerEmbed('https://news.example.test/home')

    expect(calls[1]).toBe('https://news.example.test/markets')
    expect(result.finalUrl).toBe('https://news.example.test/markets')
  })

  it('gives up rather than chasing a redirect loop forever', async () => {
    let n = 0
    globalThis.fetch = vi.fn(async () => {
      n++
      return new Response('', {
        status: 302,
        headers: { location: `https://news.example.test/${n}` }
      })
    }) as unknown as typeof fetch

    await expect(fetchServerEmbed('https://news.example.test/')).rejects.toThrow('redirected too many times')
    expect(n).toBeLessThanOrEqual(6)
  })
})

describe('server embed HTML preview', () => {
  it('injects a base URL and strips active content', () => {
    const html = buildServerEmbedHtml(
      '<html><head><title>x</title></head><body><a href="javascript:alert(1)" onclick="x()">bad</a><script>alert(1)</script><img src="/logo.png"></body></html>',
      'https://example.com/path/page'
    )

    expect(html).toContain('<base href="https://example.com/path/page">')
    expect(html).toContain("script-src 'none'")
    expect(html.toLowerCase()).not.toContain('<script')
    expect(html.toLowerCase()).not.toContain('onclick')
    expect(html.toLowerCase()).not.toContain('javascript:')
    expect(html).toContain('<img src="/logo.png">')
  })

  it('strips dangling script tags from truncated or malformed HTML', () => {
    const html = buildServerEmbedHtml(
      '<html><head><script src="/app.js"></head><body><p>Preview</p><script src="/late.js">',
      'https://example.com/path/page'
    )

    expect(html.toLowerCase()).not.toContain('<script')
    expect(html).toContain('<p>Preview</p>')
  })

  it('rejects streamed HTML that exceeds the static preview limit', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async () => new Response(
      `<html><body>${'x'.repeat(SERVER_EMBED_MAX_BYTES + 1)}</body></html>`,
      { status: 200, headers: { 'content-type': 'text/html' } }
    )) as unknown as typeof fetch

    try {
      await expect(fetchServerEmbed('https://example.com/')).rejects.toThrow('too large for static mode')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('remote browser embeds', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('extracts common viewer URL response shapes', () => {
    expect(remoteBrowserViewerUrl({ viewerUrl: 'https://viewer.example.com/s/1' })).toBe('https://viewer.example.com/s/1')
    expect(remoteBrowserViewerUrl({ session: { live_url: 'https://viewer.example.com/s/2' } })).toBe('https://viewer.example.com/s/2')
    expect(remoteBrowserViewerUrl({ url: 'https://viewer.example.com/s/3' })).toBe('https://viewer.example.com/s/3')
  })

  it('starts a configured remote browser session and returns the viewer URL', async () => {
    const fetchMock = vi.fn(async (..._args: any[]) => ({
      ok: true,
      json: async () => ({ viewerUrl: 'https://viewer.example.com/session/abc', expiresAt: '2026-07-08T22:00:00Z' })
    } as Response))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    await expect(startRemoteBrowserEmbed('https://www.forexfactory.com/', {
      endpoint: 'https://agent.example.com/sessions',
      apiKey: 'key-123',
      provider: 'test-agent',
      viewport: { width: 512, height: 380 }
    })).resolves.toEqual({
      url: 'https://www.forexfactory.com/',
      viewerUrl: 'https://viewer.example.com/session/abc',
      provider: 'test-agent',
      expiresAt: '2026-07-08T22:00:00Z'
    })

    expect(fetchMock).toHaveBeenCalledWith('https://agent.example.com/sessions', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({
        authorization: 'Bearer key-123',
        'content-type': 'application/json'
      }),
      body: expect.stringContaining('"url":"https://www.forexfactory.com/"')
    }))
    expect(JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string)).toMatchObject({
      viewport: { width: 512, height: 380 }
    })
  })

  it('starts a Browserbase session, navigates it, and returns the live view URL', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = input.toString()
      if (url === 'https://api.browserbase.com/v1/sessions') {
        return {
          ok: true,
          json: async () => ({
            id: 'bb-session-1',
            seleniumRemoteUrl: 'https://selenium.browserbase.com/wd',
            signingKey: 'signing-key',
            expiresAt: '2026-07-08T22:00:00Z'
          })
        } as Response
      }
      if (url === 'https://selenium.browserbase.com/wd/session') {
        return {
          ok: true,
          json: async () => ({ value: { sessionId: 'webdriver-session-1' } })
        } as Response
      }
      if (url === 'https://selenium.browserbase.com/wd/session/webdriver-session-1/url') {
        return {
          ok: true,
          json: async () => ({ value: null })
        } as Response
      }
      if (url === 'https://api.browserbase.com/v1/sessions/bb-session-1/debug') {
        return {
          ok: true,
          json: async () => ({ debuggerFullscreenUrl: 'https://www.browserbase.com/sessions/bb-session-1/live' })
        } as Response
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    await expect(startRemoteBrowserEmbed('https://www.forexfactory.com/', {
      browserbaseApiKey: 'bb-key',
      browserbaseProjectId: 'project-1',
      viewport: { width: 512, height: 380 }
    })).resolves.toEqual({
      url: 'https://www.forexfactory.com/',
      viewerUrl: 'https://www.browserbase.com/sessions/bb-session-1/live?navbar=false',
      provider: 'browserbase',
      expiresAt: '2026-07-08T22:00:00Z',
      sessionId: 'bb-session-1'
    })

    expect(fetchMock).toHaveBeenNthCalledWith(1, 'https://api.browserbase.com/v1/sessions', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({
        'x-bb-api-key': 'bb-key'
      }),
      body: expect.stringContaining('"projectId":"project-1"')
    }))
    const createBody = JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string)
    expect(createBody).not.toHaveProperty('userMetadata')
    expect(createBody).toMatchObject({
      browserSettings: {
        viewport: { width: 512, height: 380 }
      }
    })
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://selenium.browserbase.com/wd/session', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({
        'x-bb-signing-key': 'signing-key'
      })
    }))
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      'https://selenium.browserbase.com/wd/session/webdriver-session-1/url',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"url":"https://www.forexfactory.com/"')
      })
    )
  })

  it('rejects an agent response that only contains a websocket transport', async () => {
    globalThis.fetch = vi.fn(async (..._args: any[]) => ({
      ok: true,
      json: async () => ({ websocketUrl: 'wss://agent.example.com/session/abc' })
    } as Response)) as unknown as typeof fetch

    await expect(startRemoteBrowserEmbed('https://www.forexfactory.com/', {
      endpoint: 'https://agent.example.com/sessions',
      apiKey: 'key-123'
    })).rejects.toThrow('WebSocket URL but no embeddable viewer URL')
  })
})
