// @vitest-environment node
//
// The open-API fetch behind ctx.data.http(). This is an SSRF boundary: the URL comes from
// model-written widget code, so the rules here are the only thing standing between generated
// code and our own internal network. They are enforced server-side and are not overridable
// by the caller.
//
// The capability exists because widget code has NO network of its own — the sandbox sets
// `connect-src 'none'`, so fetch/XHR/WebSocket/EventSource/sendBeacon all fail inside the
// iframe. Before this, any request for public data the connector registry didn't cover was
// impossible, the prompt never said so, the linter didn't catch it, and the UI showed a
// reassuring "Custom source" row for code that could never run.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { OpenHttpError, openHttpFetch, parseOpenHttpUrl, __resetOpenHttpCache } from '~/../server/utils/openHttp'

const realFetch = globalThis.fetch

function mockFetch(impl: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const spy = vi.fn(async (input: unknown, init?: RequestInit) => impl(String(input), init))
  globalThis.fetch = spy as unknown as typeof fetch
  return spy
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  })
}

beforeEach(() => {
  __resetOpenHttpCache()
})

afterEach(() => {
  globalThis.fetch = realFetch
  vi.restoreAllMocks()
})

describe('parseOpenHttpUrl — the SSRF boundary', () => {
  it('accepts a public https URL', () => {
    expect(parseOpenHttpUrl('https://api.example.com/v1/rates?base=USD').hostname).toBe('api.example.com')
  })

  it('rejects anything that is not https', () => {
    // Plaintext http would let a network observer both read AND REWRITE the data a widget
    // renders; non-http schemes are pure attack surface.
    for (const url of ['http://api.example.com', 'file:///etc/passwd', 'data:text/plain,hi', 'ftp://x.example.com']) {
      expect(() => parseOpenHttpUrl(url)).toThrow(OpenHttpError)
    }
  })

  it('rejects loopback, private, link-local and metadata hosts', () => {
    // 169.254.169.254 is the AWS/GCP metadata endpoint — the classic SSRF pivot.
    for (const host of [
      'localhost',
      '127.0.0.1',
      '10.0.0.5',
      '172.16.4.1',
      '172.31.255.254',
      '192.168.1.1',
      '169.254.169.254',
      'metadata.google.internal',
      'anything.internal',
      'foo.localhost',
      '0.0.0.0',
      '100.64.0.1',
      '[::1]',
      '[fd00::1]',
      '[fe80::1]'
    ]) {
      expect(() => parseOpenHttpUrl(`https://${host}/x`), host).toThrow(OpenHttpError)
    }
  })

  it('allows public IPs that merely look adjacent to private ranges', () => {
    expect(() => parseOpenHttpUrl('https://172.32.0.1/x')).not.toThrow()
    expect(() => parseOpenHttpUrl('https://192.169.1.1/x')).not.toThrow()
    expect(() => parseOpenHttpUrl('https://11.0.0.1/x')).not.toThrow()
  })

  it('rejects an IPv4-mapped IPv6 literal wrapping a blocked address — a live SSRF bypass', () => {
    // new URL('https://[::ffff:127.0.0.1]/').hostname normalizes to the
    // compressed HEX form '[::ffff:7f00:1]' (never the dotted form) — a real
    // fetch() for that host still connects to plain IPv4 127.0.0.1 on the wire.
    // Confirmed live: a raw TCP listener on 127.0.0.1 answered a fetch() for
    // this exact host before the isBlockedIpLiteral fix.
    for (const host of [
      '[::ffff:127.0.0.1]', // hex form the URL parser actually produces
      '[::ffff:7f00:1]', // the same address, already hex-normalized
      '[::ffff:169.254.169.254]', // AWS/GCP metadata, dotted input
      '[::ffff:a9fe:a9fe]', // same metadata address, hex-normalized
      '[::ffff:192.168.1.1]',
      '[::ffff:10.0.0.5]'
    ]) {
      expect(() => parseOpenHttpUrl(`https://${host}/x`), host).toThrow(OpenHttpError)
    }
  })

  it('still allows a public IPv4-mapped IPv6 literal', () => {
    expect(() => parseOpenHttpUrl('https://[::ffff:8.8.8.8]/x')).not.toThrow()
  })

  it('does not false-positive on an ordinary compressed IPv6 host lacking the ffff: marker', () => {
    // A bare `::xxxx:yyyy` is ambiguous with the deprecated "IPv4-compatible"
    // form — deliberately NOT treated as IPv4 (see decodeIpv4MappedIpv6's
    // comment), so a ordinary public IPv6 address must not be blocked.
    expect(() => parseOpenHttpUrl('https://[::abcd:1234]/x')).not.toThrow()
  })

  it('refuses credentials in the URL rather than silently stripping them', () => {
    // Stripping would hand back an unauthenticated response the author didn't expect;
    // forwarding would leak a credential through a keyless capability.
    expect(() => parseOpenHttpUrl('https://user:pw@api.example.com/x')).toThrow(/keyless/i)
  })

  it('rejects a malformed URL', () => {
    expect(() => parseOpenHttpUrl('not a url')).toThrow(OpenHttpError)
  })
})

describe('openHttpFetch', () => {
  it('returns parsed JSON plus the raw text', async () => {
    mockFetch(() => json({ rate: 1.09 }))
    const res = await openHttpFetch({ url: 'https://api.example.com/fx' })
    expect(res.status).toBe(200)
    expect(res.data).toEqual({ rate: 1.09 })
    expect(res.text).toBe('{"rate":1.09}')
  })

  it('RETURNS a non-2xx instead of throwing, so a widget can render the real state', async () => {
    mockFetch(() => json({ error: 'nope' }, 404))
    const res = await openHttpFetch({ url: 'https://api.example.com/missing' })
    expect(res.status).toBe(404)
    expect(res.data).toEqual({ error: 'nope' })
  })

  it('falls back to text when the body is not JSON', async () => {
    mockFetch(() => new Response('plain words', { status: 200 }))
    const res = await openHttpFetch({ url: 'https://api.example.com/txt' })
    expect(res.data).toBeNull()
    expect(res.text).toBe('plain words')
  })

  it('never forwards a credential-ish header', async () => {
    const spy = mockFetch(() => json({}))
    await openHttpFetch({
      url: 'https://api.example.com/x',
      headers: {
        authorization: 'Bearer super-secret',
        cookie: 'session=abc',
        'x-api-key': 'k',
        accept: 'application/json'
      }
    })
    const sent = (spy.mock.calls[0]![1] as RequestInit).headers as Record<string, string>
    expect(sent.accept).toBe('application/json')
    expect(Object.keys(sent).map((k) => k.toLowerCase())).not.toContain('authorization')
    expect(Object.keys(sent).map((k) => k.toLowerCase())).not.toContain('cookie')
    expect(Object.keys(sent).map((k) => k.toLowerCase())).not.toContain('x-api-key')
  })

  it('forwards x-tenant and keeps each tenant in its own cache entry', async () => {
    // x-tenant selects a public dataset (LiveTrail: one API, one tenant per race), so it is
    // forwarded — and two tenants on the same URL must never be served each other's body.
    const spy = mockFetch((_url, init) => json({ tenant: (init?.headers as Record<string, string>)['x-tenant'] }))
    const a = await openHttpFetch({ url: 'https://api.example.com/runners/1', headers: { 'X-Tenant': 'race_a' } })
    const b = await openHttpFetch({ url: 'https://api.example.com/runners/1', headers: { 'X-Tenant': 'race_b' } })
    const a2 = await openHttpFetch({ url: 'https://api.example.com/runners/1', headers: { 'X-Tenant': 'race_a' } })
    expect(spy).toHaveBeenCalledTimes(2)
    expect(a.data).toEqual({ tenant: 'race_a' })
    expect(b.data).toEqual({ tenant: 'race_b' })
    expect(a2.data).toEqual({ tenant: 'race_a' })
    expect(a2.cached).toBe(true)
  })

  it('caches and coalesces, so many widgets polling one endpoint make one request', async () => {
    // Without this, a dashboard of widgets polling the same public endpoint would hammer
    // someone else's API from our shared egress IP — which is how an app gets IP-banned.
    const spy = mockFetch(() => json({ n: 1 }))
    const [a, b, c] = await Promise.all([
      openHttpFetch({ url: 'https://api.example.com/hot' }),
      openHttpFetch({ url: 'https://api.example.com/hot' }),
      openHttpFetch({ url: 'https://api.example.com/hot' })
    ])
    expect(spy).toHaveBeenCalledTimes(1)
    expect(a.data).toEqual({ n: 1 })
    expect(b.cached).toBe(true)
    expect(c.cached).toBe(true)

    // A later call inside the TTL is served from cache too.
    const d = await openHttpFetch({ url: 'https://api.example.com/hot' })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(d.cached).toBe(true)
  })

  it('does not cache when the caller asks for none', async () => {
    const spy = mockFetch(() => json({ n: 1 }))
    await openHttpFetch({ url: 'https://api.example.com/live', cacheSeconds: 0 })
    await openHttpFetch({ url: 'https://api.example.com/live', cacheSeconds: 0 })
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('re-validates a redirect against the SAME rules before following it', async () => {
    // A 302 to http://169.254.169.254 would otherwise walk straight past every URL check.
    mockFetch(() => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }))
    await expect(openHttpFetch({ url: 'https://api.example.com/redir' })).rejects.toThrow(OpenHttpError)
  })

  it('follows a redirect to another public https URL', async () => {
    const spy = mockFetch((url) =>
      url.includes('/redir')
        ? new Response(null, { status: 301, headers: { location: 'https://api.example.com/final' } })
        : json({ ok: true })
    )
    const res = await openHttpFetch({ url: 'https://api.example.com/redir', cacheSeconds: 0 })
    expect(res.data).toEqual({ ok: true })
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('refuses a response that declares itself too large', async () => {
    mockFetch(() => new Response('x', { status: 200, headers: { 'content-length': String(10 * 1024 * 1024) } }))
    await expect(openHttpFetch({ url: 'https://api.example.com/big' })).rejects.toThrow(/too large/i)
  })

  it('refuses a body that lies about its size (chunked responses omit content-length)', async () => {
    const huge = 'y'.repeat(6 * 1024 * 1024)
    mockFetch(() => new Response(huge, { status: 200 }))
    await expect(
      openHttpFetch({ url: 'https://api.example.com/chunked', cacheSeconds: 0 })
    ).rejects.toThrow(/too large/i)
  })

  it('an oversized JSON body is an error, not a silent empty result', async () => {
    // This is why the cap must refuse rather than truncate: a sliced JSON body
    // fails to parse and used to come back as `data: null` with the upstream's
    // 200 status — indistinguishable from "the API returned nothing". USGS's
    // monthly earthquake feed is megabytes and sends no content-length, so a
    // widget rendered "no earthquakes" instead of an error.
    const huge = JSON.stringify({ features: Array.from({ length: 700_000 }, (_, i) => ({ id: i })) })
    expect(huge.length).toBeGreaterThan(5 * 1024 * 1024)
    mockFetch(() => new Response(huge, { status: 200 }))
    await expect(
      openHttpFetch({ url: 'https://api.example.com/quakes', cacheSeconds: 0 })
    ).rejects.toThrow(/too large/i)
  })

  it('loads a multi-megabyte dataset — the size a real geo query actually is', async () => {
    // The cap used to be 512 KB, which is smaller than one country-boundaries
    // GeoJSON. That made "map every X since 2000" structurally impossible, not
    // merely slow: the only available answer was a hand-curated sample.
    const rows = Array.from({ length: 20_000 }, (_, i) => ({ id: i, lat: 40 + i / 1e5, lng: -3 - i / 1e5 }))
    const payload = JSON.stringify({ rows })
    expect(payload.length).toBeGreaterThan(512 * 1024)
    mockFetch(() => new Response(payload, { status: 200 }))
    const res = await openHttpFetch({ url: 'https://api.example.com/dataset', cacheSeconds: 0 })
    expect((res.data as { rows: unknown[] }).rows).toHaveLength(20_000)
  })

  it('a body just under the cap still parses normally', async () => {
    const padded = JSON.stringify({ pad: 'z'.repeat(4 * 1024 * 1024) })
    expect(padded.length).toBeLessThan(5 * 1024 * 1024)
    mockFetch(() => new Response(padded, { status: 200 }))
    const res = await openHttpFetch({ url: 'https://api.example.com/justfits', cacheSeconds: 0 })
    expect((res.data as { pad: string }).pad.length).toBe(4 * 1024 * 1024)
  })

  it('surfaces a blocked URL as a refusal before any request is made', async () => {
    const spy = mockFetch(() => json({}))
    await expect(openHttpFetch({ url: 'https://127.0.0.1/x' })).rejects.toThrow(OpenHttpError)
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('POST — the query APIs whose query does not fit in a URL', () => {
  it('sends a string body verbatim, so a SPARQL/Overpass query is not corrupted', async () => {
    const spy = mockFetch(() => json({ results: { bindings: [] } }))
    const sparql = 'SELECT ?item WHERE { ?item wdt:P31 wd:Q2223653 } LIMIT 10'
    await openHttpFetch({
      url: 'https://query.wikidata.org/sparql',
      method: 'POST',
      body: sparql,
      headers: { 'content-type': 'application/sparql-query' }
    })
    const init = spy.mock.calls[0]![1]!
    expect(init.method).toBe('POST')
    // JSON-encoding it would wrap the query in quotes and escape every brace.
    expect(init.body).toBe(sparql)
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/sparql-query')
  })

  it('JSON-encodes a non-string body and defaults its content-type', async () => {
    const spy = mockFetch(() => json({ data: {} }))
    await openHttpFetch({ url: 'https://api.example.com/graphql', method: 'POST', body: { query: '{ me { id } }' } })
    const init = spy.mock.calls[0]![1]!
    expect(init.body).toBe('{"query":"{ me { id } }"}')
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json')
  })

  it('never caches or coalesces a POST — the query is in the body, not the cache key', async () => {
    // Two POSTs to one URL are two different questions. Serving one from the
    // other's answer would look perfectly valid and be silently wrong.
    let n = 0
    const spy = mockFetch(() => json({ n: ++n }))
    const a = await openHttpFetch({ url: 'https://api.example.com/q', method: 'POST', body: { q: 1 } })
    const b = await openHttpFetch({ url: 'https://api.example.com/q', method: 'POST', body: { q: 2 } })
    expect(spy).toHaveBeenCalledTimes(2)
    expect(a.cached).toBeUndefined()
    expect(b.data).toEqual({ n: 2 })
  })

  it('refuses an oversized request body, but comfortably fits a real query', async () => {
    const spy = mockFetch(() => json({}))
    await expect(
      openHttpFetch({ url: 'https://api.example.com/q', method: 'POST', body: 'x'.repeat(33 * 1024) })
    ).rejects.toThrow(/too large/i)
    expect(spy).not.toHaveBeenCalled()
    // A real SPARQL/Overpass query is a few KB — the cap must never be the thing that
    // stops one.
    await openHttpFetch({ url: 'https://api.example.com/q', method: 'POST', body: 'x'.repeat(8 * 1024) })
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('drops a content-type on a bodyless GET', async () => {
    const spy = mockFetch(() => json({}))
    await openHttpFetch({ url: 'https://api.example.com/x', headers: { 'content-type': 'application/xml' }, cacheSeconds: 0 })
    expect((spy.mock.calls[0]![1]!.headers as Record<string, string>)['content-type']).toBeUndefined()
  })

  it('still enforces every SSRF rule on a POST', async () => {
    const spy = mockFetch(() => json({}))
    await expect(
      openHttpFetch({ url: 'http://169.254.169.254/latest/meta-data', method: 'POST', body: 'x' })
    ).rejects.toThrow(OpenHttpError)
    expect(spy).not.toHaveBeenCalled()
  })

  it('replays the body across the one allowed redirect hop', async () => {
    // A 307/308 preserves the method by definition; dropping the body would turn a
    // real query into an empty one that "succeeds" with the wrong answer.
    const spy = mockFetch((url) =>
      url.endsWith('/q')
        ? new Response(null, { status: 307, headers: { location: 'https://api.example.com/final' } })
        : json({ ok: true })
    )
    await openHttpFetch({ url: 'https://api.example.com/q', method: 'POST', body: 'the-query' })
    expect(spy).toHaveBeenCalledTimes(2)
    expect(spy.mock.calls[1]![1]!.body).toBe('the-query')
  })
})

// `as: 'binary'`, added 2026-08-09. Before it there was NO path to a non-text asset:
// ctx.image()/ctx.video() enforce an image/media content-type, and this route read
// every body with res.text() — which decodes UTF-8 and replaces each invalid sequence
// with U+FFFD, so a .glb or .wasm arrived silently corrupted and failed later, inside
// the loader, as a confusing parse error about a file that was perfectly fine.
describe('openHttpFetch — binary assets', () => {
  beforeEach(() => { __resetOpenHttpCache() })
  afterEach(() => { globalThis.fetch = realFetch; __resetOpenHttpCache() })

  /** Bytes that are NOT valid UTF-8 — a real .glb header starts this way. */
  const RAW = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x80, 0xff, 0xfe, 0x00, 0x91])

  function binary(bytes: Uint8Array<ArrayBuffer>, contentType = 'model/gltf-binary'): Response {
    return new Response(bytes, { status: 200, headers: { 'content-type': contentType } })
  }

  it('round-trips bytes that text decoding would destroy', async () => {
    mockFetch(() => binary(RAW))
    const res = await openHttpFetch({ url: 'https://cdn.example.com/box.glb', as: 'binary' })
    const back = Uint8Array.from(atob(res.base64!), c => c.charCodeAt(0))
    expect([...back]).toEqual([...RAW])
    // Proof this is not merely "some bytes came back": the UTF-8 path mangles 0x80/
    // 0xff/0xfe into U+FFFD, so a text read could never reproduce them.
    expect(back[7]).toBe(0x80)
    expect(back[8]).toBe(0xff)
  })

  it('carries the upstream content-type, which the widget needs to rebuild a Blob', async () => {
    mockFetch(() => binary(RAW, 'application/wasm'))
    const res = await openHttpFetch({ url: 'https://cdn.example.com/m.wasm', as: 'binary' })
    expect(res.contentType).toBe('application/wasm')
  })

  it('falls back to a generic type rather than an empty one', async () => {
    mockFetch(() => new Response(RAW, { status: 200 }))
    const res = await openHttpFetch({ url: 'https://cdn.example.com/blob.bin', as: 'binary' })
    expect(res.contentType).toBeTruthy()
  })

  it('returns no text and no parsed data, so nothing downstream treats it as JSON', async () => {
    mockFetch(() => binary(RAW))
    const res = await openHttpFetch({ url: 'https://cdn.example.com/box.glb', as: 'binary' })
    expect(res.text).toBe('')
    expect(res.data).toBeNull()
  })

  it('still enforces the size cap on bytes, not just on the declared header', async () => {
    mockFetch(() => binary(new Uint8Array(5 * 1024 * 1024 + 1)))
    await expect(openHttpFetch({ url: 'https://cdn.example.com/huge.glb', as: 'binary' }))
      .rejects.toThrow(/too large/i)
  })

  it('encodes a multi-megabyte body without blowing the argument limit', async () => {
    // String.fromCharCode(...bytes) on a megabyte array throws RangeError — a failure
    // that would only ever show up on the large files this mode exists to carry.
    const big = new Uint8Array(3 * 1024 * 1024).fill(0xab)
    mockFetch(() => binary(big))
    const res = await openHttpFetch({ url: 'https://cdn.example.com/big.glb', as: 'binary' })
    expect(atob(res.base64!).length).toBe(big.length)
  })

  it('is still subject to the SSRF boundary', async () => {
    await expect(openHttpFetch({ url: 'http://169.254.169.254/latest/meta-data/', as: 'binary' }))
      .rejects.toThrow(OpenHttpError)
  })
})

describe('openHttpFetch — redirect chains', () => {
  beforeEach(() => { __resetOpenHttpCache() })
  afterEach(() => { globalThis.fetch = realFetch; __resetOpenHttpCache() })

  it('follows more than one hop, which real CDN chains need', async () => {
    const spy = mockFetch((url) => {
      if (url.includes('vanity')) return new Response(null, { status: 302, headers: { location: 'https://edge.example.com/d' } })
      if (url.includes('edge')) return new Response(null, { status: 302, headers: { location: 'https://signed.example.com/d?sig=1' } })
      return json({ ok: true })
    })
    const res = await openHttpFetch({ url: 'https://vanity.example.com/d', cacheSeconds: 0 })
    expect(res.data).toEqual({ ok: true })
    expect(spy).toHaveBeenCalledTimes(3)
  })

  it('refuses a loop instead of following it forever', async () => {
    mockFetch(() => new Response(null, { status: 302, headers: { location: 'https://loop.example.com/next' } }))
    await expect(openHttpFetch({ url: 'https://loop.example.com/a', cacheSeconds: 0 }))
      .rejects.toThrow(/too many times/i)
  })

  it('re-validates every hop, so a chain cannot reach a blocked host', async () => {
    mockFetch((url) => (url.includes('cdn')
      ? new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:8080/admin' } })
      : json({ leaked: true })))
    await expect(openHttpFetch({ url: 'https://cdn.example.com/a', cacheSeconds: 0 }))
      .rejects.toThrow(OpenHttpError)
  })

  it('replays the POST body across a hop, so a query does not become an empty one', async () => {
    const bodies: unknown[] = []
    mockFetch((url, init) => {
      bodies.push(init?.body)
      return url.includes('first')
        ? new Response(null, { status: 307, headers: { location: 'https://second.example.com/sparql' } })
        : json({ results: [] })
    })
    await openHttpFetch({ url: 'https://first.example.com/sparql', method: 'POST', body: 'SELECT * WHERE {}', cacheSeconds: 0 })
    expect(bodies).toHaveLength(2)
    expect(bodies[1]).toBe('SELECT * WHERE {}')
  })
})
