// @vitest-environment node
//
// The four proxies that do NOT carry an API key — and are therefore the ones where a
// mistake is silent.
//
//   * `connections/http.post` is the generic open-HTTP proxy behind `ctx.data.http()`.
//     It fetches a URL that came out of MODEL-WRITTEN widget code, which makes it the
//     app's sharpest SSRF edge: the sandbox sets `connect-src 'none'` precisely so a
//     generated module cannot phone home, and this route is the one hole in that wall.
//     If it ever followed a link to 169.254.169.254, forwarded an `Authorization`
//     header a widget invented, or echoed a token-bearing URL back inside an error
//     message, the whole sandbox argument collapses. Every rule here is enforced
//     server-side and is not overridable by the caller, so the tests below drive the
//     REAL gate (openHttpFetch runs for real; only the outbound `fetch` is a stub).
//
//   * `connections/interactive-brokers.post` and `connections/iqfeed.post` are the
//     inverse case: they deliberately reach LOOPBACK, because the venue is a process
//     on the user's own machine (IB's Client Portal Gateway, DTN's IQConnect). That
//     inversion is only safe while the loopback restriction holds — a gateway base URL
//     or IQFeed host that is allowed to be anything at all turns a self-hosted install
//     into an internal-network scanner. IB additionally dispatches through an agent
//     with TLS verification OFF, which is acceptable for `https://localhost:5000` and
//     for nothing else, so "the base URL was refused before any fetch" is the load-
//     bearing assertion.
//
//   * `connections/iqfeed/stream.get` holds the raw TCP socket a browser cannot, and
//     bridges it to SSE. Its contract is easy to break quietly: send the protocol
//     handshake then the watch, drop IQFeed's `S,` system chatter, and — when the
//     browser goes away — issue the matching `BR` unwatch so the feed stops. A missed
//     unwatch leaks a subscription on the user's IQConnect for as long as it runs.
//
// Nothing here is stubbed except the network itself: `undici.fetch` for IB,
// `node:net`'s `createConnection` for both IQFeed routes, and `globalThis.fetch` for
// the open-HTTP proxy. (One test also forces `openHttpFetch` to fail in a way the real
// implementation cannot, purely to reach the handler's catch-all 502 — see the mock.)
// The validators, the SSRF gate, the CSV/SSE line parsing and the error mapping are all
// the shipped code.
//
// None of the four authenticates, and none of them owns a per-user resource — there is
// no key in transit and nothing to check ownership of. Their only budget comes from the
// PATH they sit on, so the first describe pins that mapping; there is deliberately no
// auth assertion beyond it.
//
// Two gaps this file deliberately documents rather than asserts, because a test cannot
// fix them and a green test asserting the current behaviour would cement it:
//
//   1. `isBlockedIpLiteral` in server/utils/openHttp.ts does not catch IPv4-mapped IPv6.
//      `https://[::ffff:127.0.0.1]/` canonicalises to the hostname `[::ffff:7f00:1]`,
//      which matches none of the v6 patterns (`::1`, `fc00::/7`, `fe80:`) and is not a
//      dotted quad — so it passes the gate and connects to loopback. The dotted-quad
//      evasions (decimal / hex / octal / short form) ARE covered, because WHATWG URL
//      normalises those to 127.0.0.1 first; the mapped-v6 form is the one that survives.
//   2. interactive-brokers.post.ts reads `path` and `method` outside the try/catch that
//      guards the base URL, so a wrongly-typed one is a 500 rather than the 400 every
//      other malformed field yields. See the test that pins the part which does hold.

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { EventEmitter } from 'node:events'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import {
  createError,
  createEvent,
  createEventStream,
  defineEventHandler,
  getQuery,
  type H3Event
} from 'h3'
import { __resetOpenHttpCache } from '~~/server/utils/openHttp'
import { ibGatewayAgent } from '~~/server/utils/interactiveBrokers'
import { guardScope, MAX_BODY_BYTES, RATE_RULES } from '~~/server/utils/requestGuards'

// ---------------------------------------------------------------------------------
// Module mocks — the network boundary, and nothing else.
// ---------------------------------------------------------------------------------

/** IB's outbound call. `Agent` stays REAL so the dispatcher identity assertion means
 *  something. */
const ib = vi.hoisted(() => ({
  calls: [] as Array<[string, IbInit]>,
  reply: { ok: true, status: 200, text: '{}' } as { ok: boolean; status: number; text: string },
  throws: null as unknown
}))

interface IbInit {
  method: string
  headers: Record<string, string>
  body?: string
  dispatcher: unknown
}

vi.mock('undici', async (importOriginal) => ({
  ...(await importOriginal<typeof import('undici')>()),
  fetch: async (url: string, init: IbInit) => {
    ib.calls.push([url, init])
    if (ib.throws) throw ib.throws
    return {
      ok: ib.reply.ok,
      status: ib.reply.status,
      text: async () => ib.reply.text
    }
  }
}))

/** Both IQFeed routes open a raw TCP socket. `open` is filled in below, once
 *  FakeSocket exists — the factory only calls it when the code under test connects. */
const net = vi.hoisted(() => ({ open: null as null | ((opts: unknown) => unknown) }))

vi.mock('node:net', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:net')>()),
  createConnection: (opts: unknown) => net.open!(opts)
}))

/** The open-HTTP proxy runs the genuine `openHttpFetch` in every test but one: the
 *  handler's catch-all 502 only fires for a failure that is NOT an OpenHttpError, and
 *  the real implementation wraps everything it can reach. `failure` forces that one
 *  case; when it is null the actual module does the work. */
const openHttp = vi.hoisted(() => ({ failure: null as unknown }))

vi.mock('~~/server/utils/openHttp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~~/server/utils/openHttp')>()
  return {
    ...actual,
    openHttpFetch: async (req: Parameters<typeof actual.openHttpFetch>[0]) => {
      if (openHttp.failure) throw openHttp.failure
      return actual.openHttpFetch(req)
    }
  }
})

// ---------------------------------------------------------------------------------
// A fake TCP socket: an EventEmitter with the three methods the routes actually use.
// ---------------------------------------------------------------------------------

class FakeSocket extends EventEmitter {
  readonly written: string[] = []
  encoding: string | null = null
  destroyed = false
  /** Simulates writing to a socket the peer already dropped. */
  writeThrows = false

  setEncoding(enc: string): this {
    this.encoding = enc
    return this
  }

  write(chunk: string): boolean {
    if (this.writeThrows) throw new Error('write after end')
    this.written.push(chunk)
    return true
  }

  destroy(): this {
    this.destroyed = true
    return this
  }
}

const sockets: FakeSocket[] = []
const connectOpts: Array<{ host: string; port: number }> = []
let connectThrows: unknown = null

net.open = (opts: unknown) => {
  connectOpts.push(opts as { host: string; port: number })
  if (connectThrows !== null) {
    const boom = connectThrows
    connectThrows = null
    throw boom
  }
  const socket = new FakeSocket()
  sockets.push(socket)
  return socket
}

const lastSocket = (): FakeSocket => sockets[sockets.length - 1]!

// ---------------------------------------------------------------------------------
// Harness: Nitro auto-imports on globalThis, then dynamic imports of the handlers.
// ---------------------------------------------------------------------------------

let bodyToReturn: unknown

/** The upstream the open-HTTP proxy talks to. Replaced per test. */
let httpImpl: (url: string, init?: RequestInit) => Response | Promise<Response> = () => new Response('{}')
const httpFetch = vi.fn(async (input: unknown, init?: RequestInit) => httpImpl(String(input), init))
const realFetch = globalThis.fetch

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.getQuery = getQuery
  g.createEventStream = createEventStream
  globalThis.fetch = httpFetch as unknown as typeof fetch
})

afterAll(() => {
  globalThis.fetch = realFetch
})

type Handler = (event: unknown) => Promise<unknown>
let httpProxy: Handler
let ibProxy: Handler
let iqfeedProxy: Handler
let iqfeedStream: (event: H3Event) => unknown

beforeAll(async () => {
  httpProxy = (await import('~~/server/api/connections/http.post')).default as unknown as Handler
  ibProxy = (await import('~~/server/api/connections/interactive-brokers.post')).default as unknown as Handler
  iqfeedProxy = (await import('~~/server/api/connections/iqfeed.post')).default as unknown as Handler
  iqfeedStream = (await import('~~/server/api/connections/iqfeed/stream.get')).default as unknown as (
    event: H3Event
  ) => unknown
})

beforeEach(() => {
  bodyToReturn = undefined
  __resetOpenHttpCache()
  openHttp.failure = null
  httpFetch.mockClear()
  httpImpl = () => new Response('{}', { headers: { 'content-type': 'application/json' } })
  ib.calls = []
  ib.reply = { ok: true, status: 200, text: '{}' }
  ib.throws = null
  sockets.length = 0
  connectOpts.length = 0
  connectThrows = null
})

const fakeEvent = () => ({}) as unknown
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

/** The outbound request the open-HTTP proxy actually made. */
function outbound(index = 0): { url: string; init: RequestInit; headers: Record<string, string> } {
  const call = httpFetch.mock.calls[index]!
  const init = call[1] ?? {}
  return { url: String(call[0]), init, headers: (init.headers ?? {}) as Record<string, string> }
}

// =================================================================================
// The budget these four routes inherit by ADDRESS
// =================================================================================

describe('the guard scope these routes live under', () => {
  it('maps all four paths to the `connection` scope', () => {
    // None of these routes authenticates: there is no key and no per-user resource to
    // own, so the only thing standing between an anonymous caller and unbounded egress
    // (or unbounded loopback sockets) is the middleware budget attached to the PATH.
    // http.post's own header comment says it sits under /api/connections/* "on purpose"
    // for exactly this reason — so moving any of them out of the prefix must break a
    // test, not just silently drop the budget.
    for (const path of [
      '/api/connections/http',
      '/api/connections/interactive-brokers',
      '/api/connections/iqfeed',
      '/api/connections/iqfeed/stream?host=127.0.0.1'
    ]) {
      expect(guardScope(path), path).toBe('connection')
    }
    expect(RATE_RULES.connection).toEqual({ limit: 120, windowMs: 60_000 })
    expect(MAX_BODY_BYTES.connection).toBe(32 * 1024)
  })
})

// =================================================================================
// POST /api/connections/http — the generic open-HTTP proxy
// =================================================================================

describe('POST /api/connections/http — request shape', () => {
  it('fetches a public https URL and hands back status + parsed data + raw text', async () => {
    bodyToReturn = { url: '  https://api.example.test/rates?base=USD  ' }
    httpImpl = () => json({ rate: 1.09 })

    expect(await httpProxy(fakeEvent())).toEqual({
      status: 200,
      data: { rate: 1.09 },
      text: '{"rate":1.09}'
    })

    const { url, init } = outbound()
    expect(url).toBe('https://api.example.test/rates?base=USD') // trimmed
    expect(init.method).toBe('GET')
    // Redirects are followed by hand (up to MAX_REDIRECT_HOPS), each hop
    // re-validated — never by fetch itself.
    expect(init.redirect).toBe('manual')
  })

  it('always identifies itself with a UA, because open-data policies require one', async () => {
    // Nominatim above all: compliance must not depend on generated widget code
    // remembering to send a User-Agent.
    bodyToReturn = { url: 'https://api.example.test/x' }
    await httpProxy(fakeEvent())
    expect(outbound().headers['user-agent']).toBe('nexow-widget-proxy/1.0 (+https://nexow.ai)')
    expect(outbound().headers.accept).toBe('application/json, text/plain;q=0.9, */*;q=0.8')
  })

  it('treats `as` as an exact, case-sensitive "text" and everything else as JSON', async () => {
    // Only the literal string 'text' suppresses parsing. The other half of the
    // contract ("anything else means JSON") is deliberately asserted in the SAME
    // test rather than its own: the handler normalises `as` to a 'json' | 'text'
    // union, and openHttpFetch already treats every non-'text' value as JSON, so a
    // separate `as: 'xml'` case cannot fail on its own — it would still pass with
    // the normalisation deleted. Kept here only as a documented contract.
    httpImpl = () => new Response('{"looks":"like json"}')
    bodyToReturn = { url: 'https://api.example.test/csv', as: 'text' }
    const raw = (await httpProxy(fakeEvent())) as { data: unknown; text: string }
    expect(raw.data).toBeNull()
    expect(raw.text).toBe('{"looks":"like json"}')

    for (const as of ['xml', 'TEXT', 'Text', 42, null, undefined]) {
      __resetOpenHttpCache()
      bodyToReturn = { url: 'https://api.example.test/csv', as }
      expect((await httpProxy(fakeEvent()) as { data: unknown }).data, String(as)).toEqual({
        looks: 'like json'
      })
    }
  })
})

describe('POST /api/connections/http — headers a widget may influence', () => {
  it('forwards the allow-listed headers and DROPS every credential-shaped one', async () => {
    // A generated widget must not be able to authenticate as anybody through a
    // capability that is documented as keyless.
    bodyToReturn = {
      url: 'https://api.example.test/x',
      headers: {
        accept: 'application/xml',
        'accept-language': 'es-ES',
        authorization: 'Bearer SUPER-SECRET-TOKEN',
        cookie: 'session=SUPER-SECRET-TOKEN',
        'x-api-key': 'SUPER-SECRET-TOKEN'
      }
    }
    httpImpl = () => json({ ok: true })

    const res = await httpProxy(fakeEvent())
    const { headers } = outbound()

    expect(headers.accept).toBe('application/xml')
    expect(headers['accept-language']).toBe('es-ES')
    const sent = Object.keys(headers).map((k) => k.toLowerCase())
    expect(sent).not.toContain('authorization')
    expect(sent).not.toContain('cookie')
    expect(sent).not.toContain('x-api-key')
    // …and the secret is nowhere on the wire, in either direction.
    expect(JSON.stringify(headers)).not.toContain('SUPER-SECRET-TOKEN')
    expect(JSON.stringify(res)).not.toContain('SUPER-SECRET-TOKEN')
  })

  it('lets a widget override the UA (allow-listed) but drops an over-long or non-string value', async () => {
    // user-agent is on the allow-list on purpose — a widget hitting an open-data API
    // may need to identify itself more specifically. The 200-char cap and the string
    // check are what stop that allowance from becoming a smuggling channel.
    bodyToReturn = { url: 'https://api.example.test/a', headers: { 'user-agent': 'my-widget/2.0' } }
    await httpProxy(fakeEvent())
    expect(outbound().headers['user-agent']).toBe('my-widget/2.0')

    httpFetch.mockClear()
    bodyToReturn = {
      url: 'https://api.example.test/b',
      headers: { 'user-agent': 'x'.repeat(201), 'accept-language': { not: 'a string' } }
    }
    await httpProxy(fakeEvent())
    expect(outbound().headers['user-agent']).toBe('nexow-widget-proxy/1.0 (+https://nexow.ai)')
    expect(outbound().headers['accept-language']).toBeUndefined()
  })

  it('sends EXACTLY the default header set when `headers` is not a plain object', async () => {
    // Note on strength: the handler's `typeof === 'object' && !Array.isArray` guard is
    // belt-and-braces — safeHeaders would drop these anyway, because Object.entries of
    // an array/string/number yields only numeric keys and none of those are on the
    // allow-list. So this case cannot fail if that guard alone were deleted. What it
    // DOES pin is the observable contract: a junk `headers` neither throws nor leaks a
    // single extra header onto the wire.
    const defaults = {
      accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
      'user-agent': 'nexow-widget-proxy/1.0 (+https://nexow.ai)'
    }
    for (const headers of [['accept', 'x'], 'accept: x', 42, null, true, () => 'x']) {
      __resetOpenHttpCache()
      httpFetch.mockClear()
      bodyToReturn = { url: 'https://api.example.test/x', headers }
      await httpProxy(fakeEvent())
      expect(outbound().headers, JSON.stringify(headers)).toEqual(defaults)
    }
  })
})

describe('POST /api/connections/http — the SSRF gate', () => {
  it('refuses loopback, private, link-local, metadata and multicast hosts before fetching', async () => {
    // 169.254.169.254 is the AWS/GCP metadata endpoint — the classic SSRF pivot.
    const blocked = [
      'localhost',
      '127.0.0.1',
      '0.0.0.0',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.0.1',
      '100.64.0.1',
      '169.254.169.254',
      '239.0.0.1',
      'metadata.google.internal',
      'anything.internal',
      'foo.localhost',
      '[::1]',
      '[::]',
      '[fd00::1]',
      '[fe80::1]',
      // The classic dotted-quad evasions. These are blocked because WHATWG URL
      // canonicalises every one of them to 127.0.0.1 BEFORE the gate sees the
      // hostname — worth pinning, because the gate's own regex only matches the
      // dotted form and would be defeated if that normalisation ever stopped.
      '2130706433', // decimal
      '0x7f000001', // hex
      '0177.0.0.1', // octal
      '127.1' // short form
    ]
    for (const host of blocked) {
      bodyToReturn = { url: `https://${host}/latest/meta-data` }
      await expect(httpProxy(fakeEvent()), host).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'That host is not reachable from widgets'
      })
    }
    expect(httpFetch).not.toHaveBeenCalled()
  })

  it('still allows public addresses that merely look adjacent to private ranges', async () => {
    for (const host of ['172.32.0.1', '192.169.1.1', '11.0.0.1']) {
      bodyToReturn = { url: `https://${host}/x` }
      await expect(httpProxy(fakeEvent()), host).resolves.toMatchObject({ status: 200 })
    }
  })

  it('refuses any scheme that is not https', async () => {
    bodyToReturn = { url: 'http://api.example.test/x' }
    await expect(httpProxy(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Only https URLs can be fetched'
    })

    for (const url of ['file:///etc/passwd', 'data:text/plain,hi', 'ftp://api.example.test/x']) {
      bodyToReturn = { url }
      await expect(httpProxy(fakeEvent()), url).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(httpFetch).not.toHaveBeenCalled()
  })

  it('refuses a URL that is not absolute at all', async () => {
    bodyToReturn = { url: '/relative/path' }
    await expect(httpProxy(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'That is not a valid absolute URL'
    })
  })

  it('never echoes the caller URL — a rejected URL can carry a token', async () => {
    // The refusal message is what a widget author sees and what lands in logs; a
    // query-string credential must not ride along with it.
    bodyToReturn = { url: 'https://169.254.169.254/latest/meta-data?token=LEAKED-TOKEN' }
    await expect(httpProxy(fakeEvent())).rejects.toMatchObject({
      statusMessage: expect.not.stringContaining('LEAKED-TOKEN') as unknown as string
    })

    bodyToReturn = { url: 'https://someone:hunter2@api.example.test/x' }
    const err = await httpProxy(fakeEvent()).catch((e: { statusMessage?: string }) => e)
    expect((err as { statusMessage?: string }).statusMessage).toMatch(/keyless/i)
    expect((err as { statusMessage?: string }).statusMessage).not.toContain('hunter2')
    expect(httpFetch).not.toHaveBeenCalled()
  })

  it('re-validates a redirect target under the SAME rules', async () => {
    // A 302 to the metadata service would otherwise walk straight past every check.
    httpImpl = () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } })
    bodyToReturn = { url: 'https://api.example.test/redir' }
    await expect(httpProxy(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Only https URLs can be fetched'
    })
    expect(httpFetch).toHaveBeenCalledTimes(1) // the hop was never made
  })

  it('follows a redirect that lands somewhere public — every hop stays manual + re-validated', async () => {
    httpImpl = (url) =>
      url.includes('/redir')
        ? new Response(null, { status: 301, headers: { location: 'https://api.example.test/final' } })
        : json({ ok: true })
    bodyToReturn = { url: 'https://api.example.test/redir' }
    expect(await httpProxy(fakeEvent())).toMatchObject({ status: 200, data: { ok: true } })
    expect(httpFetch).toHaveBeenCalledTimes(2)

    // fetchFollowingRedirects keeps redirect:'manual' on every hop so the walker
    // (not the runtime) decides whether to continue — and re-validates each
    // destination under the same SSRF rules. A chain cannot sneak past that.
    expect(outbound(1).url).toBe('https://api.example.test/final')
    expect(outbound(1).init.redirect).toBe('manual')
    // …and the hop carries the same sanitised headers, not the upstream's idea of them.
    expect(outbound(1).headers).toEqual(outbound(0).headers)
  })

  it('refuses a redirect with no destination rather than guessing', async () => {
    httpImpl = () => new Response(null, { status: 302 })
    bodyToReturn = { url: 'https://api.example.test/redir' }
    await expect(httpProxy(fakeEvent())).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'The upstream redirected without a destination'
    })
    expect(httpFetch).toHaveBeenCalledTimes(1)
  })
})

describe('POST /api/connections/http — input limits and failure mapping', () => {
  it('requires a url', async () => {
    for (const body of [undefined, {}, { url: '' }, { url: '   ' }, { url: 42 }, { url: null }]) {
      bodyToReturn = body
      await expect(httpProxy(fakeEvent()), JSON.stringify(body)).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'A url is required'
      })
    }
    expect(httpFetch).not.toHaveBeenCalled()
  })

  it('refuses an absurdly long URL with 414, before the URL is even parsed', async () => {
    bodyToReturn = { url: `https://api.example.test/?q=${'x'.repeat(2000)}` }
    await expect(httpProxy(fakeEvent())).rejects.toMatchObject({
      statusCode: 414,
      statusMessage: 'That URL is too long'
    })
    expect(httpFetch).not.toHaveBeenCalled()
  })

  it('puts the 414 boundary at 2000 chars, measured AFTER trimming', async () => {
    // The cap is `> 2000`, and it is applied to the trimmed string — so surrounding
    // whitespace must not push a legitimate URL over, and 2000 exactly is legal.
    const head = 'https://api.example.test/?q='
    const exact = head + 'x'.repeat(2000 - head.length)
    expect(exact).toHaveLength(2000)

    bodyToReturn = { url: exact, cacheSeconds: 0 }
    await expect(httpProxy(fakeEvent())).resolves.toMatchObject({ status: 200 })

    bodyToReturn = { url: `   ${exact}   `, cacheSeconds: 0 }
    await expect(httpProxy(fakeEvent())).resolves.toMatchObject({ status: 200 })
    expect(outbound(1).url).toBe(exact)

    bodyToReturn = { url: `${exact}y`, cacheSeconds: 0 }
    await expect(httpProxy(fakeEvent())).rejects.toMatchObject({ statusCode: 414 })
    expect(httpFetch).toHaveBeenCalledTimes(2)
  })

  it('maps an upstream timeout to 504 — the handler forwards the refusal’s own status', async () => {
    // 502 is the fallback, not the rule: an OpenHttpError carries its own statusCode
    // (400 / 413 / 502 / 504) and the handler must pass it through untouched.
    vi.useFakeTimers()
    try {
      httpImpl = (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('The operation was aborted')))
        })
      bodyToReturn = { url: 'https://api.example.test/slow' }
      const pending = httpProxy(fakeEvent())
      const settled = expect(pending).rejects.toMatchObject({
        statusCode: 504,
        statusMessage: 'The upstream API did not respond in time'
      })
      await vi.advanceTimersByTimeAsync(10_000)
      await settled
    } finally {
      vi.useRealTimers()
    }
  })

  it('RETURNS an upstream non-2xx instead of throwing', async () => {
    // Deliberate, and the opposite of the other proxies: a widget should be able to
    // render "the API said 404" rather than dying on an opaque failure.
    httpImpl = () => json({ error: 'nope' }, 404)
    bodyToReturn = { url: 'https://api.example.test/missing' }
    expect(await httpProxy(fakeEvent())).toMatchObject({ status: 404, data: { error: 'nope' } })
  })

  it('refuses a body that declares itself too large, with 413', async () => {
    httpImpl = () => new Response('x', { headers: { 'content-length': String(10 * 1024 * 1024) } })
    bodyToReturn = { url: 'https://api.example.test/big' }
    await expect(httpProxy(fakeEvent())).rejects.toMatchObject({
      statusCode: 413,
      statusMessage: 'That response is too large for a widget to load'
    })
  })

  it('maps a transport failure to 502 with the upstream reason', async () => {
    httpImpl = () => {
      throw new Error('getaddrinfo ENOTFOUND api.example.test')
    }
    bodyToReturn = { url: 'https://api.example.test/x' }
    await expect(httpProxy(fakeEvent())).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'getaddrinfo ENOTFOUND api.example.test'
    })
  })

  it('falls back to an opaque 502 for a failure it does not recognise', async () => {
    openHttp.failure = new TypeError('some internal invariant blew up')
    bodyToReturn = { url: 'https://api.example.test/x' }
    await expect(httpProxy(fakeEvent())).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'The request failed'
    })
  })
})

describe('POST /api/connections/http — caching and coalescing', () => {
  it('serves a second identical call from cache', async () => {
    // Ten widgets polling one public endpoint must make one request: our egress IP is
    // shared, and hammering someone else's API is how an app gets its range banned.
    httpImpl = () => json({ n: 1 })
    bodyToReturn = { url: 'https://api.example.test/hot' }
    expect(await httpProxy(fakeEvent())).not.toHaveProperty('cached')
    expect(await httpProxy(fakeEvent())).toMatchObject({ cached: true })
    expect(httpFetch).toHaveBeenCalledTimes(1)
  })

  it('coalesces two IN-FLIGHT identical calls into one upstream request', async () => {
    // The cache only helps after the first response lands. Two widgets polling on the
    // same tick arrive together, so without in-flight joining the very case the cache
    // exists for — a dashboard ticking in unison — would still fan out.
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    httpImpl = async () => {
      await gate
      return json({ n: 1 })
    }
    bodyToReturn = { url: 'https://api.example.test/tick' }

    const first = httpProxy(fakeEvent())
    const second = httpProxy(fakeEvent())
    release()
    const [a, b] = await Promise.all([first, second])

    expect(httpFetch).toHaveBeenCalledTimes(1)
    expect(a).toMatchObject({ status: 200, data: { n: 1 } })
    expect(a).not.toHaveProperty('cached')
    expect(b).toMatchObject({ status: 200, data: { n: 1 }, cached: true })
  })

  it('keys the cache by the headers that can change the answer', async () => {
    // Same URL, different Accept: serving the JSON body to the widget that asked for
    // XML would be a silent, very confusing corruption.
    httpImpl = (_url, init) => json({ got: (init?.headers as Record<string, string>).accept })
    const url = 'https://api.example.test/negotiated'

    bodyToReturn = { url, headers: { accept: 'application/json' } }
    expect(await httpProxy(fakeEvent())).toMatchObject({ data: { got: 'application/json' } })

    bodyToReturn = { url, headers: { accept: 'application/xml' } }
    expect(await httpProxy(fakeEvent())).toMatchObject({ data: { got: 'application/xml' } })
    expect(httpFetch).toHaveBeenCalledTimes(2)

    // …and the second variant is itself cached from then on.
    expect(await httpProxy(fakeEvent())).toMatchObject({ data: { got: 'application/xml' }, cached: true })
    expect(httpFetch).toHaveBeenCalledTimes(2)
  })

  it('honours cacheSeconds: 0, clamps a negative one, and ignores a non-numeric value', async () => {
    httpImpl = () => json({ n: 1 })
    bodyToReturn = { url: 'https://api.example.test/live', cacheSeconds: 0 }
    await httpProxy(fakeEvent())
    await httpProxy(fakeEvent())
    expect(httpFetch).toHaveBeenCalledTimes(2)

    // Negative is clamped to 0, not turned into a stale-forever entry.
    httpFetch.mockClear()
    bodyToReturn = { url: 'https://api.example.test/neg', cacheSeconds: -5 }
    await httpProxy(fakeEvent())
    expect(await httpProxy(fakeEvent())).not.toHaveProperty('cached')
    expect(httpFetch).toHaveBeenCalledTimes(2)

    // A string is not a number → the default TTL applies and the second call is cached.
    httpFetch.mockClear()
    bodyToReturn = { url: 'https://api.example.test/other', cacheSeconds: '0' }
    await httpProxy(fakeEvent())
    expect(await httpProxy(fakeEvent())).toMatchObject({ cached: true })
    expect(httpFetch).toHaveBeenCalledTimes(1)
  })
})

// =================================================================================
// POST /api/connections/interactive-brokers
// =================================================================================

describe('POST /api/connections/interactive-brokers', () => {
  const base = 'https://localhost:5000/v1/api'

  it('relays a GET to the loopback gateway and returns its JSON verbatim', async () => {
    bodyToReturn = { baseUrl: `${base}/`, path: '/portfolio/accounts', query: { acctId: 'U1', flag: true, n: 2 } }
    ib.reply = { ok: true, status: 200, text: '[{"accountId":"U1"}]' }

    expect(await ibProxy(fakeEvent())).toEqual([{ accountId: 'U1' }])

    const [url, init] = ib.calls[0]!
    // The trailing slash on the base is normalised away, so the path is not doubled.
    expect(url).toBe('https://localhost:5000/v1/api/portfolio/accounts?acctId=U1&flag=true&n=2')
    expect(init.method).toBe('GET')
    expect(init.headers).toEqual({ Accept: 'application/json', 'User-Agent': 'nexow' })
    expect(init.body).toBeUndefined()
    // TLS verification is off for this call; that is only defensible because the
    // dispatcher is the shared loopback agent and the host was proven loopback above.
    expect(init.dispatcher).toBe(ibGatewayAgent)
  })

  it('omits the query string entirely when there is no query', async () => {
    bodyToReturn = { baseUrl: base, path: '/iserver/auth/status' }
    await ibProxy(fakeEvent())
    expect(ib.calls[0]![0]).toBe('https://localhost:5000/v1/api/iserver/auth/status')
  })

  it('sends a JSON body and Content-Type for a non-GET, upper-casing the method', async () => {
    bodyToReturn = { baseUrl: base, path: '/iserver/account/orders', method: 'post', body: { orderType: 'MKT' } }
    ib.reply = { ok: true, status: 200, text: '{"id":"o1"}' }

    expect(await ibProxy(fakeEvent())).toEqual({ id: 'o1' })
    const init = ib.calls[0]![1]
    expect(init.method).toBe('POST')
    expect(init.headers['Content-Type']).toBe('application/json')
    expect(init.body).toBe('{"orderType":"MKT"}')
    // The TLS-off dispatcher is not a GET-only detail: an order placement rides it too.
    expect(init.dispatcher).toBe(ibGatewayAgent)
  })

  it('builds its OWN headers — a caller cannot add one, nor swap the dispatcher', async () => {
    // The relay is deliberately narrow: path / method / query / body and nothing else.
    // A caller-supplied header would be a way to inject an Authorization or Cookie into
    // a request aimed at the user's authenticated local gateway, and a caller-supplied
    // dispatcher would move the TLS-verification-off agent off loopback.
    bodyToReturn = {
      baseUrl: base,
      path: '/iserver/account/orders',
      method: 'POST',
      body: { orderType: 'MKT' },
      headers: { Authorization: 'Bearer LEAKED-TOKEN', Cookie: 'session=LEAKED-TOKEN' },
      dispatcher: { proxy: 'http://evil.test' },
      redirect: 'follow'
    }
    await ibProxy(fakeEvent())

    const [url, init] = ib.calls[0]!
    expect(init.headers).toEqual({
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'nexow'
    })
    expect(init.dispatcher).toBe(ibGatewayAgent)
    expect(JSON.stringify([url, init.headers, init.body])).not.toContain('LEAKED-TOKEN')
  })

  it('drops a body on a GET rather than smuggling it to the gateway', async () => {
    bodyToReturn = { baseUrl: base, path: '/portfolio/accounts', body: { orderType: 'MKT' } }
    await ibProxy(fakeEvent())
    const init = ib.calls[0]![1]
    expect(init.body).toBeUndefined()
    expect(init.headers['Content-Type']).toBeUndefined()
  })

  it('percent-encodes query values so one cannot smuggle extra params or a header break', async () => {
    bodyToReturn = {
      baseUrl: base,
      path: '/iserver/marketdata/snapshot',
      query: { conids: '265598&fields=EVIL', label: 'a b', crlf: 'x\r\nX-Injected: 1' }
    }
    await ibProxy(fakeEvent())

    const url = ib.calls[0]![0]
    expect(url).toBe(
      'https://localhost:5000/v1/api/iserver/marketdata/snapshot' +
        '?conids=265598%26fields%3DEVIL&label=a+b&crlf=x%0D%0AX-Injected%3A+1'
    )
    expect(url).not.toContain('&fields=EVIL')
    expect(url).not.toContain('\r')
    // Exactly the three params asked for — nothing split into a fourth.
    expect([...new URL(url).searchParams.keys()]).toEqual(['conids', 'label', 'crlf'])
  })

  it('defaults a missing body to {} on a non-GET', async () => {
    bodyToReturn = { baseUrl: base, path: '/iserver/reauthenticate', method: 'DELETE' }
    await ibProxy(fakeEvent())
    expect(ib.calls[0]![1].body).toBe('{}')
  })

  it('refuses a gateway base URL that is not loopback, before any request', async () => {
    // This is the whole safety argument: without it, a route that disables TLS
    // verification would fetch arbitrary internal URLs on the server's behalf.
    for (const baseUrl of [
      'https://169.254.169.254/v1/api',
      'https://api.example.test/v1/api',
      'https://127.0.0.1.evil.test/v1/api'
    ]) {
      bodyToReturn = { baseUrl, path: '/portfolio/accounts' }
      await expect(ibProxy(fakeEvent()), baseUrl).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'IB gateway URL must point at a local gateway (localhost / 127.0.0.1)'
      })
    }
    expect(ib.calls).toHaveLength(0)
  })

  it('accepts the loopback forms a real install uses', async () => {
    for (const baseUrl of ['https://localhost:5000/v1/api', 'https://127.0.0.1:5000/v1/api', 'http://[::1]:5000/v1/api']) {
      ib.calls = []
      bodyToReturn = { baseUrl, path: '/tickle' }
      await expect(ibProxy(fakeEvent()), baseUrl).resolves.toBeDefined()
      expect(ib.calls).toHaveLength(1)
    }
  })

  it('rejects a missing, unparseable or non-http gateway URL', async () => {
    const cases: Array<[unknown, string]> = [
      [undefined, 'Missing IB Client Portal Gateway URL'],
      ['   ', 'Missing IB Client Portal Gateway URL'],
      ['not a url', 'Invalid IB Client Portal Gateway URL'],
      ['ftp://localhost:5000', 'IB gateway URL must be http(s)']
    ]
    for (const [baseUrl, statusMessage] of cases) {
      bodyToReturn = { baseUrl, path: '/tickle' }
      await expect(ibProxy(fakeEvent()), String(baseUrl)).rejects.toMatchObject({ statusCode: 400, statusMessage })
    }
    expect(ib.calls).toHaveLength(0)
  })

  it('turns a non-string gateway URL into a 400, not an unhandled crash', async () => {
    // `readBody` hands back whatever JSON arrived, so every field can be the wrong type.
    // normalizeGatewayBase runs inside a try/catch, so a TypeError from calling .trim()
    // on a number still leaves the caller with a 4xx. (The exact message is a JS
    // internal here — only the status is the contract.)
    for (const baseUrl of [42, true, { href: 'https://localhost:5000' }, ['https://localhost:5000']]) {
      bodyToReturn = { baseUrl, path: '/tickle' }
      await expect(ibProxy(fakeEvent()), JSON.stringify(baseUrl)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(ib.calls).toHaveLength(0)
  })

  it('never reaches the gateway when `path` or `method` is not a string', async () => {
    // KNOWN GAP, asserted at the level that is actually a contract. `path` and `method`
    // are the two fields used OUTSIDE the try/catch that wraps normalizeGatewayBase
    // (`(body?.method ?? 'GET').toUpperCase()` on line 32, `path.startsWith('/')` on
    // line 43), so a wrongly-typed one raises a bare TypeError with no statusCode and
    // Nitro answers 500 instead of the 400 every other malformed field gets. That is a
    // rough edge in the route, not something to pin as desired behaviour — so this test
    // asserts only the part that must hold either way: nothing is relayed to the user's
    // authenticated local gateway. Tighten to `{ statusCode: 400 }` if the route ever
    // string-checks those two fields.
    for (const patch of [{ path: 42 }, { path: ['/tickle'] }, { method: 42 }, { method: ['GET'] }]) {
      bodyToReturn = { baseUrl: base, path: '/tickle', ...patch }
      await expect(ibProxy(fakeEvent()), JSON.stringify(patch)).rejects.toBeInstanceOf(Error)
    }
    expect(ib.calls).toHaveLength(0)
  })

  it('rejects an unsupported method and a path that could escape the API root', async () => {
    bodyToReturn = { baseUrl: base, path: '/tickle', method: 'PATCH' }
    await expect(ibProxy(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Unsupported method PATCH'
    })

    for (const path of [undefined, '', 'portfolio/accounts', '/../../etc/passwd', '/portfolio/../..']) {
      bodyToReturn = { baseUrl: base, path }
      await expect(ibProxy(fakeEvent()), String(path)).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'Invalid IB gateway path'
      })
    }
    expect(ib.calls).toHaveLength(0)
  })

  it('turns an unreachable gateway into 502 with the "start it and log in" hint', async () => {
    for (const thrown of [
      Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
      Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
      Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' })
    ]) {
      ib.throws = thrown
      bodyToReturn = { baseUrl: base, path: '/tickle' }
      await expect(ibProxy(fakeEvent()), String(thrown)).rejects.toMatchObject({
        statusCode: 502,
        statusMessage: 'Could not reach the IB Client Portal Gateway — start it and log in, then try again.'
      })
    }
  })

  it('surfaces any other transport failure as 502, and stays generic for a non-Error', async () => {
    ib.throws = new Error('certificate has expired')
    bodyToReturn = { baseUrl: base, path: '/tickle' }
    await expect(ibProxy(fakeEvent())).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'certificate has expired'
    })

    ib.throws = 'a string, somehow'
    await expect(ibProxy(fakeEvent())).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'IB gateway request failed'
    })
  })

  it('maps a non-2xx from the gateway onto its own status and message', async () => {
    const cases: Array<[number, string, string]> = [
      [401, '{"error":"no session"}', 'no session'],
      [500, '{"message":"gateway is confused"}', 'gateway is confused'],
      [503, 'plain text failure line', 'plain text failure line'],
      [400, '{"foo":1}', 'IB gateway error 400'],
      [502, '', 'IB gateway error 502']
    ]
    for (const [status, text, statusMessage] of cases) {
      ib.reply = { ok: false, status, text }
      bodyToReturn = { baseUrl: base, path: '/tickle' }
      await expect(ibProxy(fakeEvent()), text).rejects.toMatchObject({ statusCode: status, statusMessage })
    }
  })

  it('returns null for an empty body and the raw string for a non-JSON one', async () => {
    ib.reply = { ok: true, status: 200, text: '' }
    bodyToReturn = { baseUrl: base, path: '/tickle' }
    expect(await ibProxy(fakeEvent())).toBeNull()

    ib.reply = { ok: true, status: 200, text: 'OK' }
    expect(await ibProxy(fakeEvent())).toBe('OK')
  })
})

// =================================================================================
// POST /api/connections/iqfeed — the historical lookup
// =================================================================================

describe('POST /api/connections/iqfeed', () => {
  const validBody = { host: '127.0.0.1', port: 9100, command: 'HDX,SPY,2,0,REQ,', requestId: 'REQ' }

  it('opens the local Lookup port, sends the command and returns the parsed rows', async () => {
    bodyToReturn = validBody
    const pending = iqfeedProxy(fakeEvent())
    await tick()

    expect(connectOpts[0]).toEqual({ host: '127.0.0.1', port: 9100 })
    const socket = lastSocket()
    expect(socket.encoding).toBe('utf8')

    socket.emit('connect')
    expect(socket.written).toEqual(['HDX,SPY,2,0,REQ,\r\n'])

    socket.emit(
      'data',
      'REQ,S,SOME SYSTEM LINE,\r\n' +
        'REQ,2024-01-02,210,198,200,205,9000,0,\r\n' +
        'REQ,2024-01-03,212,201,205,209,8000,0,\r\n' +
        'REQ,!ENDMSG!,\r\n'
    )

    // The request-id prefix and the trailing commas are stripped; `S,` lines dropped.
    expect(await pending).toEqual({
      rows: ['2024-01-02,210,198,200,205,9000,0', '2024-01-03,212,201,205,209,8000,0']
    })
    expect(socket.destroyed).toBe(true)
  })

  it('defaults the host and port to the local Lookup socket', async () => {
    bodyToReturn = { command: 'HIX,AAPL,300,10,0,R1,', requestId: 'R1' }
    const pending = iqfeedProxy(fakeEvent())
    await tick()
    expect(connectOpts[0]).toEqual({ host: '127.0.0.1', port: 9100 })

    lastSocket().emit('data', 'R1,!ENDMSG!,\r\n')
    expect(await pending).toEqual({ rows: [] })
  })

  it('accepts the loopback forms a real install uses, and only those', async () => {
    // The accept side of the same gate the rejection test covers: an install that binds
    // IQConnect to 127.0.0.2 or names it `localhost` must keep working.
    for (const host of ['localhost', 'box.localhost', '127.0.0.1', '127.0.0.2', '0.0.0.0', '::1', '[::1]']) {
      connectOpts.length = 0
      sockets.length = 0
      bodyToReturn = { ...validBody, host }
      const pending = iqfeedProxy(fakeEvent())
      await tick()
      expect(connectOpts[0], host).toEqual({ host, port: 9100 })
      lastSocket().emit('data', 'REQ,!ENDMSG!,\r\n')
      await expect(pending, host).resolves.toEqual({ rows: [] })
    }
  })

  it('falls back to the Lookup port when the port is unusable, and honours a real one', async () => {
    // `Number(port) || 9100` — 0, '' and junk all mean "use the default" rather than 400.
    for (const [port, expected] of [
      ['9200', 9200],
      [0, 9100],
      ['', 9100],
      ['not-a-port', 9100],
      [undefined, 9100]
    ] as Array<[unknown, number]>) {
      connectOpts.length = 0
      sockets.length = 0
      bodyToReturn = { ...validBody, port }
      const pending = iqfeedProxy(fakeEvent())
      await tick()
      expect(connectOpts[0]?.port, String(port)).toBe(expected)
      lastSocket().emit('data', 'REQ,!ENDMSG!,\r\n')
      await pending
    }
  })

  it('resolves with what arrived when IQFeed closes before !ENDMSG!', async () => {
    // A truncated response must not hang the request until the 15s timeout.
    bodyToReturn = validBody
    const pending = iqfeedProxy(fakeEvent())
    await tick()
    const socket = lastSocket()
    socket.emit('data', 'REQ,2024-01-02,210,198,200,205,9000,0,\r\n')
    socket.emit('close')
    expect(await pending).toEqual({ rows: ['2024-01-02,210,198,200,205,9000,0'] })
  })

  it('times out and tears the socket down instead of holding it open', async () => {
    bodyToReturn = { ...validBody, timeoutMs: 5 }
    const pending = iqfeedProxy(fakeEvent())
    await tick()
    await expect(pending).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'IQFeed request timed out — is IQConnect running and logged in?'
    })
    // The load-bearing half: a timed-out request must not leak the TCP socket.
    expect(lastSocket().destroyed).toBe(true)
  })

  it('turns an IQFeed error line into 502', async () => {
    bodyToReturn = validBody
    const pending = iqfeedProxy(fakeEvent())
    await tick()
    lastSocket().emit('data', 'REQ,E,!NO_DATA!,\r\n')
    await expect(pending).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'IQFeed has no data for this symbol'
    })
  })

  it('turns a refused connection into 502 with the "start IQConnect" hint', async () => {
    bodyToReturn = validBody
    const pending = iqfeedProxy(fakeEvent())
    await tick()
    lastSocket().emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    await expect(pending).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'Could not reach IQFeed — start IQConnect and log in, then try again.'
    })
  })

  it('passes any other socket failure through, with a fallback when it has no message', async () => {
    bodyToReturn = validBody
    const first = iqfeedProxy(fakeEvent())
    await tick()
    lastSocket().emit('error', Object.assign(new Error('read ETIMEDOUT'), { code: 'ETIMEDOUT' }))
    await expect(first).rejects.toMatchObject({ statusCode: 502, statusMessage: 'read ETIMEDOUT' })

    bodyToReturn = validBody
    const second = iqfeedProxy(fakeEvent())
    await tick()
    lastSocket().emit('error', Object.assign(new Error(''), { code: 'EPIPE' }))
    await expect(second).rejects.toMatchObject({ statusCode: 502, statusMessage: 'IQFeed connection failed' })
  })

  it('falls back to a generic 502 when the failure is not an Error', async () => {
    // Defensive branch: whatever the socket layer throws, the caller gets a clean
    // status rather than a raw object serialised into the response.
    connectThrows = 'net exploded'
    bodyToReturn = validBody
    await expect(iqfeedProxy(fakeEvent())).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'IQFeed request failed'
    })
  })

  it('refuses a non-loopback host before opening any socket', async () => {
    // Same argument as IB: the host comes from the stored connection, so without this
    // the route is an internal port scanner with a CSV parser attached.
    for (const host of ['10.0.0.5', 'evil.test', '169.254.169.254', '127.0.0.1.evil.test']) {
      bodyToReturn = { ...validBody, host }
      await expect(iqfeedProxy(fakeEvent()), host).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'IQFeed host must point at the local IQConnect client (localhost / 127.0.0.1)'
      })
    }
    expect(connectOpts).toHaveLength(0)
  })

  it('turns a wrongly-typed field into a 400, not an unhandled crash', async () => {
    // Every field arrives as raw JSON, so any of them can be a number/object/array.
    // normalizeIqfeedRequest runs wholly inside the handler's try/catch, so even a
    // TypeError from calling .trim() on a non-string still surfaces as a 4xx.
    for (const patch of [{ host: 42 }, { command: 42 }, { command: { cmd: 'HDX' } }, { requestId: ['REQ'] }]) {
      bodyToReturn = { ...validBody, ...patch }
      await expect(iqfeedProxy(fakeEvent()), JSON.stringify(patch)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(connectOpts).toHaveLength(0)
  })

  it('refuses a bad port, a non-historical command and a malformed request id', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ port: 70000 }, 'Invalid IQFeed port'],
      [{ port: 1.5 }, 'Invalid IQFeed port'],
      // Only the `H..,` lookup verbs — never the admin or streaming protocols.
      [{ command: 'S,SET PROTOCOL,6.2' }, 'Invalid IQFeed historical command'],
      [{ command: 'BW,AAPL,60,,,1,,,R,s,,1' }, 'Invalid IQFeed historical command'],
      [{ command: '' }, 'Invalid IQFeed historical command'],
      // A newline would let a caller smuggle a second command down the socket.
      [{ command: 'HDX,SPY,2,0,REQ,\r\nS,SET PROTOCOL,6.2' }, 'Invalid IQFeed historical command'],
      [{ requestId: '' }, 'Invalid IQFeed request id'],
      [{ requestId: 'RE,Q' }, 'Invalid IQFeed request id'],
      [{ requestId: 'RE\nQ' }, 'Invalid IQFeed request id']
    ]
    for (const [patch, statusMessage] of cases) {
      bodyToReturn = { ...validBody, ...patch }
      await expect(iqfeedProxy(fakeEvent()), JSON.stringify(patch)).rejects.toMatchObject({
        statusCode: 400,
        statusMessage
      })
    }
    expect(connectOpts).toHaveLength(0)
  })
})

// =================================================================================
// GET /api/connections/iqfeed/stream — the SSE bar bridge
// =================================================================================

interface ByteStream {
  getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> }
}

/** A REAL H3Event: createEventStream reaches for `event.node.req`/`res`, and a plain
 *  `{}` would never produce a stream to read. With no socket assigned, h3 parks the
 *  readable side on `res._data` instead of piping — which is exactly where the test
 *  reads the SSE frames from. */
function streamEvent(query: Record<string, string>): { event: H3Event; res: ServerResponse; req: IncomingMessage } {
  const req = new IncomingMessage(new Socket())
  req.method = 'GET'
  req.url = `/api/connections/iqfeed/stream?${new URLSearchParams(query).toString()}`
  const res = new ServerResponse(req)
  return { event: createEvent(req, res), res, req }
}

/** Drain the SSE body into a list of decoded chunks; `done` settles when it closes.
 *
 *  Throws rather than returning an empty result when h3 parked no readable side on the
 *  response: several assertions below are negative ("no `iqerror` reached the browser"),
 *  and those would pass vacuously — forever — if this helper ever silently read nothing. */
function readSse(res: ServerResponse): { chunks: string[]; done: Promise<void> } {
  const chunks: string[] = []
  const stream = (res as unknown as { _data?: ByteStream })._data
  if (!stream || typeof stream.getReader !== 'function') {
    throw new Error('no SSE stream on the response — the h3 event-stream harness has drifted')
  }
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const done = (async () => {
    for (;;) {
      const r = await reader.read()
      if (r.done) break
      if (r.value) chunks.push(decoder.decode(r.value))
    }
  })()
  return { chunks, done }
}

const barWatch = 'BW,AAPL,60,,,1,,,NEXOWBAR,s,,1'

describe('GET /api/connections/iqfeed/stream', () => {
  it('sends the protocol handshake then the watch, and forwards bar lines as SSE', async () => {
    const { event, res } = streamEvent({ host: '127.0.0.1', port: '9400', command: barWatch })
    await iqfeedStream(event)

    expect(res.getHeader('content-type')).toBe('text/event-stream')
    expect(connectOpts[0]).toEqual({ host: '127.0.0.1', port: 9400 })

    const sse = readSse(res)
    const socket = lastSocket()
    expect(socket.encoding).toBe('utf8')

    socket.emit('connect')
    expect(socket.written).toEqual(['S,SET PROTOCOL,6.2\r\n', `${barWatch}\r\n`])

    socket.emit('data', 'NEXOWBAR,BU,AAPL,2024-01-02 09:30:00,100,102,99,101,5000,1200,42\r\n')
    // System chatter and blank lines are dropped; an invalid-symbol notice is not.
    socket.emit('data', 'S,CURRENT PROTOCOL,6.2\r\n\r\nn,BOGUS\r\n')
    // A split chunk must still yield exactly one line.
    socket.emit('data', 'NEXOWBAR,BC,AAPL,2024-01-02 09:31')
    socket.emit('data', ':00,101,103,100,102,6000,900,7\r\n')
    await tick()

    socket.emit('close')
    await sse.done

    const body = sse.chunks.join('')
    expect(body).toContain('data: NEXOWBAR,BU,AAPL,2024-01-02 09:30:00,100,102,99,101,5000,1200,42\n')
    expect(body).toContain('data: n,BOGUS\n')
    expect(body).toContain('data: NEXOWBAR,BC,AAPL,2024-01-02 09:31:00,101,103,100,102,6000,900,7\n')
    expect(body).not.toContain('CURRENT PROTOCOL')
  })

  it('issues the BR unwatch and drops the socket when IQFeed closes it', async () => {
    // Without the unwatch, the subscription lives on inside the user's IQConnect for
    // as long as the client runs.
    const { event, res } = streamEvent({ command: barWatch })
    await iqfeedStream(event)
    // No host/port in the query → the local Derivative Data port, not the Lookup one.
    expect(connectOpts[0]).toEqual({ host: '127.0.0.1', port: 9400 })
    const sse = readSse(res)
    const socket = lastSocket()
    socket.emit('connect')

    socket.emit('close')
    await sse.done
    await tick()

    expect(socket.written.at(-1)).toBe('BR,AAPL\r\n')
    expect(socket.destroyed).toBe(true)
  })

  it('unwatches the symbol from the command, not a hardcoded one', async () => {
    const command = 'BW,@ES#,60,,,1,,,NEXOWBAR,s,,1'
    const { event, res, req } = streamEvent({ command })
    await iqfeedStream(event)
    const sse = readSse(res)
    const socket = lastSocket()
    socket.emit('connect')

    req.emit('close')
    await sse.done
    await tick()

    expect(socket.written).toEqual(['S,SET PROTOCOL,6.2\r\n', `${command}\r\n`, 'BR,@ES#\r\n'])
  })

  it('issues the BR unwatch when the BROWSER goes away', async () => {
    const { event, res, req } = streamEvent({ command: barWatch })
    await iqfeedStream(event)
    const sse = readSse(res)
    const socket = lastSocket()
    socket.emit('connect')

    req.emit('close') // EventSource closed / navigated away
    await sse.done
    await tick()

    expect(socket.written).toEqual(['S,SET PROTOCOL,6.2\r\n', `${barWatch}\r\n`, 'BR,AAPL\r\n'])
    expect(socket.destroyed).toBe(true)
  })

  it('still tears the socket down when the unwatch write throws', async () => {
    const { event, res } = streamEvent({ command: barWatch })
    await iqfeedStream(event)
    const sse = readSse(res)
    const socket = lastSocket()
    socket.emit('connect')

    socket.writeThrows = true // peer already gone
    socket.emit('close')
    await sse.done
    await tick()

    expect(socket.destroyed).toBe(true)
  })

  it('unwatches exactly once when a bar arrives in the same tick the client vanished', async () => {
    // A browser can disconnect between any two socket events. Closing the SSE writer
    // and pushing a bar in the SAME tick makes push() reject on a closing stream — the
    // route has to fall back to the same teardown, and must not send a second BR.
    const { event, res, req } = streamEvent({ command: barWatch })
    await iqfeedStream(event)
    const sse = readSse(res)
    const socket = lastSocket()
    socket.emit('connect')

    req.emit('close')
    socket.emit('data', 'NEXOWBAR,BU,AAPL,2024-01-02 09:30:00,1,2,1,2,1,1,1\r\n')
    await sse.done
    await tick()

    expect(socket.written.filter((w) => w.startsWith('BR,'))).toEqual(['BR,AAPL\r\n'])
    expect(socket.destroyed).toBe(true)
  })

  it('swallows a socket error that lands after the client vanished', async () => {
    const { event, res, req } = streamEvent({ command: barWatch })
    await iqfeedStream(event)
    const sse = readSse(res)
    const socket = lastSocket()
    socket.emit('connect')

    // Push one real bar FIRST, so the `not.toContain` below is a statement about the
    // error and not about a reader that was never wired up.
    socket.emit('data', 'NEXOWBAR,BU,AAPL,2024-01-02 09:30:00,1,2,1,2,1,1,1\r\n')
    await tick()

    req.emit('close')
    // Nobody is listening any more; reporting the error must not blow up the handler.
    socket.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    await sse.done
    await tick()

    expect(sse.chunks.join('')).toContain('data: NEXOWBAR,BU,AAPL,2024-01-02 09:30:00,1,2,1,2,1,1,1\n')
    expect(sse.chunks.join('')).not.toContain('iqerror')
    expect(socket.destroyed).toBe(true)
  })

  it('reports a refused connection as an `iqerror` event, then ends the stream', async () => {
    const { event, res } = streamEvent({ command: barWatch })
    await iqfeedStream(event)
    const sse = readSse(res)

    lastSocket().emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    await sse.done

    expect(sse.chunks.join('')).toContain(
      'event: iqerror\ndata: Could not reach IQFeed — start IQConnect and log in, then try again.\n'
    )
  })

  it('passes any other socket error through, with a fallback when it has no message', async () => {
    const first = streamEvent({ command: barWatch })
    await iqfeedStream(first.event)
    const a = readSse(first.res)
    lastSocket().emit('error', Object.assign(new Error('read ETIMEDOUT'), { code: 'ETIMEDOUT' }))
    await a.done
    expect(a.chunks.join('')).toContain('event: iqerror\ndata: read ETIMEDOUT\n')

    const second = streamEvent({ command: barWatch })
    await iqfeedStream(second.event)
    const b = readSse(second.res)
    lastSocket().emit('error', Object.assign(new Error(''), { code: 'EPIPE' }))
    await b.done
    expect(b.chunks.join('')).toContain('event: iqerror\ndata: IQFeed stream failed\n')
  })

  it('refuses a non-loopback host and anything that is not a BW watch, before connecting', async () => {
    const cases: Array<[Record<string, string>, string]> = [
      [
        { host: '10.0.0.5', command: barWatch },
        'IQFeed host must point at the local IQConnect client (localhost / 127.0.0.1)'
      ],
      [{ port: '70000', command: barWatch }, 'Invalid IQFeed port'],
      // The BR unwatch is issued by the server; a client must never be able to send one,
      // nor a historical/admin verb down the Derivative Data port.
      [{ command: 'BR,AAPL' }, 'Invalid IQFeed bar-watch command'],
      [{ command: 'HDX,SPY,2,0,REQ,' }, 'Invalid IQFeed bar-watch command'],
      [{ command: '' }, 'Invalid IQFeed bar-watch command'],
      [{ command: 'BW,AAPL,60\r\nS,SET PROTOCOL,6.2' }, 'Invalid IQFeed bar-watch command'],
      [{ command: 'BW,,60,,,1,,,R,s,,1' }, 'IQFeed bar-watch command is missing a symbol']
    ]
    for (const [query, statusMessage] of cases) {
      const { event } = streamEvent(query)
      // The handler is synchronous, so it THROWS rather than rejecting.
      expect(() => iqfeedStream(event), JSON.stringify(query)).toThrowError(
        expect.objectContaining({ statusCode: 400, statusMessage })
      )
    }
    expect(connectOpts).toHaveLength(0)
  })
})
