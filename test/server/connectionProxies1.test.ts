// @vitest-environment node
//
// Unit tests for five BYOK credential proxies:
//   server/api/connections/{alpaca,bybit,okx,kucoin,lmax}.post.ts
//
// These routes exist because a browser cannot (or must not) talk to the venue
// itself: either the venue serves no CORS headers for our origin, or the call
// needs an HMAC signature that would put the raw secret in browser-reachable JS.
// So the caller's OWN key + secret travel through this process on every request.
// That makes four properties load-bearing, and every test below is one of them:
//
//   1. The credential is read from the REQUEST BODY and forwarded in the venue's
//      own auth scheme — Alpaca's APCA-* headers, Bybit's X-BAPI-SIGN,
//      OKX's OK-ACCESS-*, KuCoin's KC-API-* (with the secret-signed passphrase),
//      LMAX's signed /v1/authenticate challenge + bearer token. Where the venue
//      signs, the tests RECOMPUTE the expected HMAC from the timestamp the
//      handler actually sent, so a change to what gets signed fails here rather
//      than silently 401-ing users in production.
//   2. The raw secret never leaves the process. For every signed venue we assert
//      no outbound header/body value IS the secret — only a digest derived from
//      it — and that the response handed back to the client contains neither.
//   3. An upstream non-2xx becomes a clean, bounded status for the caller, and
//      the credential appears in neither the thrown error nor the server log.
//      Venues that report failure inside an HTTP 200 envelope (Bybit retCode,
//      OKX code/sCode, KuCoin code) must reject too, so a caller can never mistake
//      "error body" for data.
//   4. Missing / blank / traversal-y input is refused BEFORE any fetch, so a
//      malformed client can't spend an upstream call or send half-built auth. The
//      path allowlist is the whole authorization surface of these routes (they are
//      deliberately session-less BYOK relays — see server/middleware/0.guard.ts for
//      the rate/size limits), so each venue also proves a body-supplied `path`
//      cannot retarget the proxy at another host.
//   5. One caller's credentialed state never reaches another. KuCoin's short-TTL
//      cache admits ONLY unsigned public GETs (a signed GET to the same URL must
//      re-fetch per caller); LMAX's bearer-token cache is keyed by host AND client
//      key, so a second tenant re-authenticates instead of inheriting a warm token.
//
// Harness: the same one the other connector-proxy tests use (kraken/binance) —
// install the Nitro auto-imports on globalThis, then dynamically import the
// handlers. `$fetch` is a stub whose call arguments every test asserts; signing
// runs for real (server/utils/{bybit,okx,kucoin,lmax}.ts).

import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { createHmac } from 'node:crypto'
import { resetProxyCache } from '~~/server/utils/proxyCache'
import { lmaxSignature } from '~~/server/utils/lmax'

let bodyToReturn: unknown

// Declared params: `vi.fn()` with none gives a zero-length call tuple, and every
// test here reads `calls[n][1]`.
const fetchMock = vi.fn(async (_url: string, _opts?: Record<string, unknown>): Promise<unknown> => undefined)

let warnSpy: ReturnType<typeof vi.spyOn>

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.$fetch = fetchMock
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterAll(() => {
  warnSpy.mockRestore()
})

type Handler = (event: unknown) => Promise<unknown>
let alpaca: Handler
let bybit: Handler
let okx: Handler
let kucoin: Handler
let lmax: Handler

beforeAll(async () => {
  alpaca = (await import('~~/server/api/connections/alpaca.post')).default as unknown as Handler
  bybit = (await import('~~/server/api/connections/bybit.post')).default as unknown as Handler
  okx = (await import('~~/server/api/connections/okx.post')).default as unknown as Handler
  kucoin = (await import('~~/server/api/connections/kucoin.post')).default as unknown as Handler
  lmax = (await import('~~/server/api/connections/lmax.post')).default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(undefined)
  warnSpy.mockClear()
  bodyToReturn = undefined
  resetProxyCache()
})

const fakeEvent = () => ({}) as unknown

/** The url + options of the nth outbound `$fetch`. */
function nthCall(i: number): [string, Record<string, unknown>] {
  const call = fetchMock.mock.calls[i]
  if (!call) throw new Error(`expected an outbound $fetch call #${i}`)
  return [call[0], (call[1] ?? {}) as Record<string, unknown>]
}

function headersOf(opts: Record<string, unknown>): Record<string, string> {
  return (opts.headers ?? {}) as Record<string, string>
}

/** Everything a client could read off a rejected handler call. */
function errorText(err: unknown): string {
  const e = (err ?? {}) as { message?: string; statusMessage?: string; data?: unknown }
  return [e.message ?? '', e.statusMessage ?? '', JSON.stringify(e.data ?? null)].join(' | ')
}

interface Rejection {
  statusCode?: number
  statusMessage?: string
  text: string
}

/** Run a handler expecting rejection; return the client-visible error surface. */
async function rejection(run: () => Promise<unknown>): Promise<Rejection> {
  try {
    await run()
  } catch (err) {
    const e = (err ?? {}) as { statusCode?: number; statusMessage?: string }
    return { statusCode: e.statusCode, statusMessage: e.statusMessage, text: errorText(err) }
  }
  throw new Error('expected the handler to reject')
}

/** Everything the server logged during this test, as one string. */
function loggedText(): string {
  return warnSpy.mock.calls.map((args: unknown[]) => args.map((a: unknown) => String(a)).join(' ')).join('\n')
}

/** Every byte the handler actually put on the wire, across ALL outbound calls. */
function outboundText(): string {
  return fetchMock.mock.calls.map((c) => `${String(c[0])} ${JSON.stringify(c[1] ?? {})}`).join('\n')
}

/**
 * The load-bearing property of a SIGNED proxy: only a digest derived from the
 * secret crosses the wire, and nothing derived from it comes back.
 *
 * This is a SUBSTRING scan over url + options (headers, query, body) + response +
 * server log, which is strictly stronger than the per-header
 * `Object.values(headers)).not.toContain(secret)` form: that only catches a header
 * whose value IS exactly the secret, and would happily miss it smuggled into the
 * query string (venue access logs, Referer), into `Authorization: Bearer <secret>`,
 * or into a JSON body.
 */
function expectSecretStaysInProcess(secret: string, res: unknown): void {
  expect(fetchMock.mock.calls.length).toBeGreaterThan(0)
  expect(outboundText()).not.toContain(secret)
  expect(JSON.stringify(res ?? null)).not.toContain(secret)
  expect(loggedText()).not.toContain(secret)
}

/**
 * A caller must not be able to point the proxy at a host of its own choosing: the
 * path allowlist is the only thing between a body-supplied string and the
 * operator's shared egress IP. Every dressed-up form below must be refused BEFORE
 * any fetch — an absolute URL, a protocol-relative authority, a traversal out of
 * the prefix, and near-misses that must not satisfy `startsWith`.
 */
async function expectHostRetargetingRefused(
  handler: Handler,
  base: Record<string, unknown>,
  statusMessage: string,
  allowedPrefix: string
): Promise<void> {
  const hostile = [
    `//evil.example.com${allowedPrefix}x`,
    `https://evil.example.com${allowedPrefix}x`,
    `http://evil.example.com${allowedPrefix}x`,
    `${allowedPrefix}../../evil`,
    ` ${allowedPrefix}x`,
    `${allowedPrefix.slice(1)}x`
  ]
  for (const path of hostile) {
    bodyToReturn = { ...base, path }
    const err = await rejection(() => handler(fakeEvent()))
    expect(err, `path ${JSON.stringify(path)} must be refused`).toMatchObject({ statusCode: 400, statusMessage })
  }
  expect(fetchMock).not.toHaveBeenCalled()
}

// ---------------------------------------------------------------------------
// Alpaca — plain header auth (no signature), host split by service/environment.
// ---------------------------------------------------------------------------

describe('POST /api/connections/alpaca', () => {
  const KEY = 'PKTESTKEYID'
  const SECRET = 'alpaca-secret-value'

  it('forwards a trading GET to the paper host with the APCA key + secret headers', async () => {
    bodyToReturn = {
      apiKey: `  ${KEY}  `,
      apiSecret: `  ${SECRET}  `,
      path: '/v2/account',
      query: { nested: 'true' }
    }
    fetchMock.mockResolvedValue({ id: 'acct-1', buying_power: '100' })

    const res = await alpaca(fakeEvent())
    expect(res).toEqual({ id: 'acct-1', buying_power: '100' })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = nthCall(0)
    expect(url).toBe('https://paper-api.alpaca.markets/v2/account?nested=true')
    expect(opts.method).toBe('GET')
    expect(opts.body).toBeUndefined()
    // Read straight out of the request body, trimmed, into Alpaca's own scheme.
    expect(headersOf(opts)).toEqual({
      'APCA-API-KEY-ID': KEY,
      'APCA-API-SECRET-KEY': SECRET,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    })

    // Alpaca has no signature scheme, so the secret legitimately travels — but
    // ONLY as that one header. Never in the URL (venue access logs, Referer),
    // never in the request body, never echoed back to the caller, never logged.
    expect(url).not.toContain(SECRET)
    expect(url).not.toContain(KEY)
    expect(JSON.stringify(opts.body ?? null)).not.toContain(SECRET)
    expect(JSON.stringify(res)).not.toContain(SECRET)
    expect(JSON.stringify(res)).not.toContain(KEY)
    // A healthy request is silent: the credential can't reach a log that has no
    // entries at all.
    expect(loggedText()).toBe('')
  })

  it('routes live trading writes to the live host and forwards the JSON body', async () => {
    bodyToReturn = {
      apiKey: KEY,
      apiSecret: SECRET,
      environment: 'live',
      path: '/v2/orders',
      method: 'post',
      body: { symbol: 'AAPL', qty: 1, side: 'buy' }
    }
    fetchMock.mockResolvedValue({ id: 'order-1' })

    await alpaca(fakeEvent())
    const [url, opts] = nthCall(0)
    expect(url).toBe('https://api.alpaca.markets/v2/orders')
    expect(opts.method).toBe('POST') // lowercased method is normalized
    expect(opts.body).toEqual({ symbol: 'AAPL', qty: 1, side: 'buy' })
  })

  it('sends market data to the data host regardless of environment, and defaults a bodyless write to {}', async () => {
    bodyToReturn = {
      apiKey: KEY,
      apiSecret: SECRET,
      environment: 'live',
      service: 'data',
      path: '/v1beta3/crypto/us/bars',
      method: 'PATCH',
      query: { symbols: 'BTC/USD', timeframe: '1Min' }
    }
    fetchMock.mockResolvedValue({ bars: {} })

    await alpaca(fakeEvent())
    const [url, opts] = nthCall(0)
    expect(url).toBe('https://data.alpaca.markets/v1beta3/crypto/us/bars?symbols=BTC%2FUSD&timeframe=1Min')
    expect(opts.method).toBe('PATCH')
    expect(opts.body).toEqual({})
  })

  it('accepts a DELETE and still defaults its body, so order cancels are proxyable', async () => {
    bodyToReturn = { apiKey: KEY, apiSecret: SECRET, path: '/v2/orders/o-1', method: 'delete' }
    fetchMock.mockResolvedValue({ status: 200 })

    await alpaca(fakeEvent())
    const [url, opts] = nthCall(0)
    expect(url).toBe('https://paper-api.alpaca.markets/v2/orders/o-1')
    expect(opts.method).toBe('DELETE')
    expect(opts.body).toEqual({})
  })

  it('cannot be pointed at a host of the caller\'s choosing', async () => {
    await expectHostRetargetingRefused(
      alpaca,
      { apiKey: KEY, apiSecret: SECRET },
      'Invalid Alpaca path',
      '/v2/'
    )
  })

  it('KNOWN GAP: a percent-encoded traversal escapes the prefix, but never the host', async () => {
    // `path.includes('..')` is a literal substring test, so `%2e%2e` slips past it
    // and the WHATWG URL parser then normalizes it away — the request leaves for
    // `/internal`, outside the /v2/ + /v1beta3/ surface the allowlist advertises.
    // Pinning what actually survives: the ORIGIN is the real security boundary
    // (the caller still cannot reach anything but Alpaca with its own key). If the
    // guard is ever tightened to decode before checking, this is the test to flip
    // into a rejection assertion.
    bodyToReturn = { apiKey: KEY, apiSecret: SECRET, path: '/v2/%2e%2e/%2e%2e/internal' }
    fetchMock.mockResolvedValue({})

    await alpaca(fakeEvent())
    const sent = new URL(nthCall(0)[0])
    expect(sent.origin).toBe('https://paper-api.alpaca.markets')
    expect(sent.pathname).toBe('/internal')
  })

  it('refuses blank credentials, unsupported methods and off-surface paths before any fetch', async () => {
    bodyToReturn = { apiSecret: SECRET, path: '/v2/account' }
    expect(await rejection(() => alpaca(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Alpaca API key or secret'
    })

    // Whitespace-only is not a credential.
    bodyToReturn = { apiKey: '   ', apiSecret: SECRET, path: '/v2/account' }
    expect(await rejection(() => alpaca(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Alpaca API key or secret'
    })

    bodyToReturn = { apiKey: KEY, apiSecret: '  ', path: '/v2/account' }
    const blankSecret = await rejection(() => alpaca(fakeEvent()))
    expect(blankSecret.statusMessage).toBe('Missing Alpaca API key or secret')
    // A refusal must not quote back what the caller sent.
    expect(blankSecret.text).not.toContain(KEY)

    bodyToReturn = { apiKey: KEY, apiSecret: SECRET, path: '/v2/account', method: 'PUT' }
    expect(await rejection(() => alpaca(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Unsupported method PUT'
    })

    bodyToReturn = { apiKey: KEY, apiSecret: SECRET, path: '/v3/account' }
    expect(await rejection(() => alpaca(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Alpaca path'
    })

    // Traversal out of the allowed prefix.
    bodyToReturn = { apiKey: KEY, apiSecret: SECRET, path: '/v2/../internal' }
    expect(await rejection(() => alpaca(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Alpaca path'
    })

    // Absent path at all.
    bodyToReturn = { apiKey: KEY, apiSecret: SECRET }
    expect(await rejection(() => alpaca(fakeEvent()))).toMatchObject({ statusCode: 400 })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream rejection to a clean status without leaking the key into the error or the log', async () => {
    bodyToReturn = { apiKey: KEY, apiSecret: SECRET, path: '/v2/account' }
    fetchMock.mockRejectedValue({ statusCode: 403, data: { message: 'forbidden' } })

    const err = await rejection(() => alpaca(fakeEvent()))
    expect(err).toMatchObject({ statusCode: 403, statusMessage: 'forbidden' })
    expect(err.text).not.toContain(SECRET)
    expect(err.text).not.toContain(KEY)
    // 4xx is the caller's own account state — not logged.
    expect(loggedText()).toBe('')
  })

  it('bounds a sprawling 5xx upstream body and logs it without the credential', async () => {
    bodyToReturn = { apiKey: KEY, apiSecret: SECRET, path: '/v2/account' }
    fetchMock.mockRejectedValue({
      statusCode: 503,
      data: { message: `${'x'.repeat(500)}\nsecond line mentioning ${SECRET}` }
    })

    const err = await rejection(() => alpaca(fakeEvent()))
    expect(err.statusCode).toBe(503)
    // First line only, capped — the multi-line remainder never reaches the client.
    expect(err.statusMessage).toBe('x'.repeat(300))
    expect(err.text).not.toContain(SECRET)
    expect(loggedText()).toContain('[connector-proxy:Alpaca]')
    expect(loggedText()).not.toContain(SECRET)
  })

  it('falls back to a generic message when the venue says nothing useful', async () => {
    bodyToReturn = { apiKey: KEY, apiSecret: SECRET, path: '/v2/account' }
    fetchMock.mockRejectedValue({})

    const err = await rejection(() => alpaca(fakeEvent()))
    expect(err).toMatchObject({ statusCode: 502, statusMessage: 'Alpaca request failed' })
  })
})

// ---------------------------------------------------------------------------
// Bybit — HMAC-SHA256 hex over timestamp + apiKey + recvWindow + payload.
// ---------------------------------------------------------------------------

describe('POST /api/connections/bybit', () => {
  const KEY = 'bybit-key-id'
  const SECRET = 'bybit-secret-value'
  const sign = (payload: string) => createHmac('sha256', SECRET).update(payload).digest('hex')

  it('signs a GET private read against the demo host and sends only the digest', async () => {
    bodyToReturn = {
      apiKey: `  ${KEY}  `,
      secret: `  ${SECRET}  `,
      environment: 'practice',
      path: '/v5/account/wallet-balance',
      query: { accountType: 'UNIFIED' }
    }
    fetchMock.mockResolvedValue({ retCode: 0, retMsg: 'OK', result: { list: [] } })

    const res = await bybit(fakeEvent())
    expect(res).toEqual({ retCode: 0, retMsg: 'OK', result: { list: [] } })
    expect(JSON.stringify(res)).not.toContain(SECRET)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = nthCall(0)
    expect(url).toBe('https://api-demo.bybit.com/v5/account/wallet-balance?accountType=UNIFIED')
    expect(opts.method).toBe('GET')
    expect(opts.body).toBeUndefined()

    const headers = headersOf(opts)
    expect(headers['X-BAPI-API-KEY']).toBe(KEY) // trimmed
    expect(headers['X-BAPI-RECV-WINDOW']).toBe('5000')
    expect(headers['X-BAPI-TIMESTAMP']).toMatch(/^\d{13}$/)
    // The signature binds to the exact query string sent, for the trimmed secret.
    expect(headers['X-BAPI-SIGN']).toBe(
      sign(`${headers['X-BAPI-TIMESTAMP']}${KEY}5000accountType=UNIFIED`)
    )
    // Only the digest travels — never the secret itself, anywhere on the wire.
    expectSecretStaysInProcess(SECRET, res)
    expect(loggedText()).toBe('')
  })

  it('signs the EMPTY payload for a query-less GET', async () => {
    // The payload a GET signs is the query string, so "no query" must sign '' —
    // not '{}', not the path. Getting this wrong 401s every query-less read.
    bodyToReturn = { apiKey: KEY, secret: SECRET, path: '/v5/account/info' }
    fetchMock.mockResolvedValue({ retCode: 0, result: {} })

    await bybit(fakeEvent())
    const [url, opts] = nthCall(0)
    expect(url).toBe('https://api.bybit.com/v5/account/info') // no trailing '?'
    const headers = headersOf(opts)
    expect(headers['X-BAPI-SIGN']).toBe(sign(`${headers['X-BAPI-TIMESTAMP']}${KEY}5000`))
  })

  it('sends demo traffic to the demo host and everything else to live', async () => {
    // Demo trading is a separate host with its own keys — routing a live key at
    // the demo host (or the reverse) is an instant 401 for the user.
    const hosts: [unknown, string][] = [
      ['practice', 'https://api-demo.bybit.com'],
      ['demo', 'https://api-demo.bybit.com'],
      ['live', 'https://api.bybit.com'],
      [undefined, 'https://api.bybit.com'],
      ['staging', 'https://api.bybit.com']
    ]
    fetchMock.mockResolvedValue({ retCode: 0 })
    for (const [environment, host] of hosts) {
      bodyToReturn = { apiKey: KEY, secret: SECRET, environment, path: '/v5/account/info' }
      await bybit(fakeEvent())
      expect(nthCall(fetchMock.mock.calls.length - 1)[0], String(environment)).toBe(`${host}/v5/account/info`)
    }
  })

  it('signs a POST order against the live host over the exact JSON body string it sends', async () => {
    bodyToReturn = {
      apiKey: KEY,
      secret: SECRET,
      environment: 'live',
      method: 'post',
      path: '/v5/order/create',
      body: { category: 'linear', symbol: 'BTCUSDT', side: 'Buy', qty: '0.01' }
    }
    fetchMock.mockResolvedValue({ retCode: 0, result: { orderId: 'o-1' } })

    await bybit(fakeEvent())
    const [url, opts] = nthCall(0)
    expect(url).toBe('https://api.bybit.com/v5/order/create')
    expect(opts.method).toBe('POST')
    const jsonBody = JSON.stringify({ category: 'linear', symbol: 'BTCUSDT', side: 'Buy', qty: '0.01' })
    // The body is sent as the pre-serialized string the signature covers.
    expect(opts.body).toBe(jsonBody)

    const headers = headersOf(opts)
    expect(headers['Content-Type']).toBe('application/json')
    expect(headers['X-BAPI-SIGN']).toBe(sign(`${headers['X-BAPI-TIMESTAMP']}${KEY}5000${jsonBody}`))
  })

  it('signs an empty object for a POST with no body', async () => {
    bodyToReturn = { apiKey: KEY, secret: SECRET, method: 'POST', path: '/v5/order/cancel-all' }
    fetchMock.mockResolvedValue({ retCode: 0 })

    await bybit(fakeEvent())
    const [, opts] = nthCall(0)
    expect(opts.body).toBe('{}')
    const headers = headersOf(opts)
    expect(headers['X-BAPI-SIGN']).toBe(sign(`${headers['X-BAPI-TIMESTAMP']}${KEY}5000{}`))
  })

  it('refuses missing credentials, unsupported methods and non-private paths before any fetch', async () => {
    bodyToReturn = { secret: SECRET, path: '/v5/account/wallet-balance' }
    expect(await rejection(() => bybit(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Bybit API key or secret'
    })

    bodyToReturn = { apiKey: KEY, secret: '   ', path: '/v5/account/wallet-balance' }
    const blank = await rejection(() => bybit(fakeEvent()))
    expect(blank.statusMessage).toBe('Missing Bybit API key or secret')
    expect(blank.text).not.toContain(KEY)

    bodyToReturn = { apiKey: KEY, secret: SECRET, method: 'DELETE', path: '/v5/order/create' }
    expect(await rejection(() => bybit(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Unsupported method DELETE'
    })

    // Public market data must stay browser-direct; it is not proxyable here.
    bodyToReturn = { apiKey: KEY, secret: SECRET, path: '/v5/market/tickers' }
    expect(await rejection(() => bybit(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Bybit path'
    })

    bodyToReturn = { apiKey: KEY, secret: SECRET, path: '/v5/account/../../admin' }
    expect(await rejection(() => bybit(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Bybit path'
    })

    // No path at all.
    bodyToReturn = { apiKey: KEY, secret: SECRET }
    expect(await rejection(() => bybit(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Bybit path'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a non-zero retCode delivered inside an HTTP 200 envelope', async () => {
    bodyToReturn = { apiKey: KEY, secret: SECRET, path: '/v5/account/wallet-balance' }

    fetchMock.mockResolvedValue({ retCode: 10004, retMsg: 'error sign! origin_string[...]', result: {} })
    const withMsg = await rejection(() => bybit(fakeEvent()))
    expect(withMsg).toMatchObject({ statusCode: 400, statusMessage: 'error sign! origin_string[...]' })
    expect(withMsg.text).not.toContain(SECRET)

    fetchMock.mockResolvedValue({ retCode: 10001 })
    expect(await rejection(() => bybit(fakeEvent()))).toMatchObject({ statusMessage: 'Bybit error 10001' })

    // A body that isn't an envelope at all is still a failure, never data.
    fetchMock.mockResolvedValue(undefined)
    expect(await rejection(() => bybit(fakeEvent()))).toMatchObject({ statusMessage: 'Bybit error unknown' })
  })

  it('cannot be pointed at a host of the caller\'s choosing', async () => {
    await expectHostRetargetingRefused(bybit, { apiKey: KEY, secret: SECRET }, 'Invalid Bybit path', '/v5/account/')
  })

  it('maps an upstream transport failure to a bounded status', async () => {
    bodyToReturn = { apiKey: KEY, secret: SECRET, path: '/v5/position/list' }
    fetchMock.mockRejectedValue({ status: 429, data: { retMsg: 'rate limited' }, message: 'Too Many Requests' })

    const err = await rejection(() => bybit(fakeEvent()))
    expect(err).toMatchObject({ statusCode: 429, statusMessage: 'Too Many Requests' })
    expect(err.text).not.toContain(SECRET)
    // 4xx is the caller's own account state — diagnosed by them, not logged by us.
    expect(loggedText()).toBe('')
  })

  it('bounds and logs a 5xx upstream without the secret reaching the log', async () => {
    bodyToReturn = { apiKey: KEY, secret: SECRET, path: '/v5/position/list' }
    // A hostile/careless upstream that echoes the request back at us: only the
    // first line may be reflected, so the trailing credential is dropped on both
    // the client-facing message and the server log.
    fetchMock.mockRejectedValue({ status: 503, message: `upstream unavailable\nsigned with ${SECRET}` })

    const err = await rejection(() => bybit(fakeEvent()))
    expect(err).toMatchObject({ statusCode: 503, statusMessage: 'upstream unavailable' })
    expect(err.text).not.toContain(SECRET)
    expect(loggedText()).toContain('[connector-proxy:Bybit] 503')
    expect(loggedText()).not.toContain(SECRET)
  })
})

// ---------------------------------------------------------------------------
// OKX — base64 HMAC over timestamp + METHOD + requestPath + body, plus the
// passphrase header and the simulated-trading switch.
// ---------------------------------------------------------------------------

describe('POST /api/connections/okx', () => {
  const KEY = 'okx-key-id'
  const SECRET = 'okx-secret-value'
  const PASS = 'okx-passphrase'
  const sign = (msg: string) => createHmac('sha256', SECRET).update(msg).digest('base64')

  it('signs a GET account read and marks it simulated when not live', async () => {
    bodyToReturn = {
      apiKey: `  ${KEY}  `,
      secret: `  ${SECRET}  `,
      passphrase: `  ${PASS}  `,
      environment: 'practice',
      path: '/api/v5/account/balance',
      query: { ccy: 'USDT' }
    }
    fetchMock.mockResolvedValue({ code: '0', msg: '', data: [{ totalEq: '10' }] })

    const res = await okx(fakeEvent())
    expect(res).toEqual({ code: '0', msg: '', data: [{ totalEq: '10' }] })
    expect(JSON.stringify(res)).not.toContain(SECRET)

    const [url, opts] = nthCall(0)
    expect(url).toBe('https://www.okx.com/api/v5/account/balance?ccy=USDT')
    expect(opts.method).toBe('GET')
    expect(opts.body).toBeUndefined()

    const headers = headersOf(opts)
    expect(headers['OK-ACCESS-KEY']).toBe(KEY)
    // The passphrase goes in its own header, verbatim (OKX's scheme), never the secret.
    expect(headers['OK-ACCESS-PASSPHRASE']).toBe(PASS)
    expect(headers['OK-ACCESS-TIMESTAMP']).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(headers['OK-ACCESS-SIGN']).toBe(
      sign(`${headers['OK-ACCESS-TIMESTAMP']}GET/api/v5/account/balance?ccy=USDT`)
    )
    expect(headers['x-simulated-trading']).toBe('1')
    expectSecretStaysInProcess(SECRET, res)
    expect(loggedText()).toBe('')
  })

  it('signs the bare path when there is no query, and defaults to simulated trading', async () => {
    // requestPath is what gets signed; a stray '?' or a dropped simulated header
    // would 401 (or, worse, place a REAL order from a demo connection).
    bodyToReturn = { apiKey: KEY, secret: SECRET, passphrase: PASS, path: '/api/v5/account/positions' }
    fetchMock.mockResolvedValue({ code: '0', data: [] })

    await okx(fakeEvent())
    const [url, opts] = nthCall(0)
    expect(url).toBe('https://www.okx.com/api/v5/account/positions')
    const headers = headersOf(opts)
    // Absent environment is NOT live: the safe default must be simulated.
    expect(headers['x-simulated-trading']).toBe('1')
    expect(headers['OK-ACCESS-SIGN']).toBe(
      sign(`${headers['OK-ACCESS-TIMESTAMP']}GET/api/v5/account/positions`)
    )
  })

  it('signs a live POST order over the exact body string and drops the simulated header', async () => {
    bodyToReturn = {
      apiKey: KEY,
      secret: SECRET,
      passphrase: PASS,
      environment: 'live',
      method: 'post',
      path: '/api/v5/trade/order',
      body: { instId: 'BTC-USDT', tdMode: 'cash', side: 'buy', ordType: 'market', sz: '0.01' }
    }
    fetchMock.mockResolvedValue({ code: '0', data: [{ ordId: '1', sCode: '0' }] })

    await okx(fakeEvent())
    const [url, opts] = nthCall(0)
    expect(url).toBe('https://www.okx.com/api/v5/trade/order')
    expect(opts.method).toBe('POST')
    const jsonBody = JSON.stringify({
      instId: 'BTC-USDT',
      tdMode: 'cash',
      side: 'buy',
      ordType: 'market',
      sz: '0.01'
    })
    expect(opts.body).toBe(jsonBody)

    const headers = headersOf(opts)
    expect(headers['x-simulated-trading']).toBeUndefined()
    expect(headers['OK-ACCESS-SIGN']).toBe(
      sign(`${headers['OK-ACCESS-TIMESTAMP']}POST/api/v5/trade/order${jsonBody}`)
    )
  })

  it('refuses any missing credential, unsupported method or non-private path before any fetch', async () => {
    for (const partial of [
      { secret: SECRET, passphrase: PASS },
      { apiKey: KEY, passphrase: PASS },
      { apiKey: KEY, secret: SECRET },
      { apiKey: KEY, secret: SECRET, passphrase: '   ' }
    ]) {
      bodyToReturn = { ...partial, path: '/api/v5/account/balance' }
      const err = await rejection(() => okx(fakeEvent()))
      expect(err).toMatchObject({ statusCode: 400, statusMessage: 'Missing OKX API key, secret or passphrase' })
      expect(err.text).not.toContain(SECRET)
      expect(err.text).not.toContain(PASS)
    }

    bodyToReturn = { apiKey: KEY, secret: SECRET, passphrase: PASS, method: 'PUT', path: '/api/v5/trade/order' }
    expect(await rejection(() => okx(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Unsupported method PUT'
    })

    bodyToReturn = { apiKey: KEY, secret: SECRET, passphrase: PASS, path: '/api/v5/market/tickers' }
    expect(await rejection(() => okx(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid OKX path'
    })

    bodyToReturn = { apiKey: KEY, secret: SECRET, passphrase: PASS, path: '/api/v5/trade/../../x' }
    expect(await rejection(() => okx(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid OKX path'
    })

    // No path at all.
    bodyToReturn = { apiKey: KEY, secret: SECRET, passphrase: PASS }
    expect(await rejection(() => okx(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid OKX path'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects venue-level failures reported inside a 200 envelope, preferring the per-order reason', async () => {
    bodyToReturn = { apiKey: KEY, secret: SECRET, passphrase: PASS, method: 'POST', path: '/api/v5/trade/order' }

    fetchMock.mockResolvedValue({
      code: '1',
      msg: 'All operations failed',
      data: [{ sCode: '0' }, { sCode: '51008', sMsg: 'Order placement failed: insufficient balance' }]
    })
    expect(await rejection(() => okx(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Order placement failed: insufficient balance'
    })

    // No per-order detail → the envelope message.
    fetchMock.mockResolvedValue({ code: '50113', msg: 'Invalid signature', data: [] })
    const sigErr = await rejection(() => okx(fakeEvent()))
    expect(sigErr.statusMessage).toBe('Invalid signature')
    expect(sigErr.text).not.toContain(SECRET)

    // Neither detail nor message → the bare code.
    fetchMock.mockResolvedValue({ code: '50011' })
    expect(await rejection(() => okx(fakeEvent()))).toMatchObject({ statusMessage: 'OKX error 50011' })
  })

  it('cannot be pointed at a host of the caller\'s choosing', async () => {
    await expectHostRetargetingRefused(
      okx,
      { apiKey: KEY, secret: SECRET, passphrase: PASS },
      'Invalid OKX path',
      '/api/v5/account/'
    )
  })

  it('maps an upstream rejection to the venue status', async () => {
    bodyToReturn = { apiKey: KEY, secret: SECRET, passphrase: PASS, path: '/api/v5/account/positions' }
    fetchMock.mockRejectedValue({ statusCode: 401, data: { msg: 'APIKey does not match current environment' } })

    const err = await rejection(() => okx(fakeEvent()))
    expect(err).toMatchObject({ statusCode: 401, statusMessage: 'APIKey does not match current environment' })
    expect(err.text).not.toContain(SECRET)
    expect(err.text).not.toContain(PASS)
    expect(loggedText()).toBe('')
  })

  it('bounds and logs a 5xx upstream without the secret or passphrase reaching the log', async () => {
    bodyToReturn = { apiKey: KEY, secret: SECRET, passphrase: PASS, path: '/api/v5/account/positions' }
    fetchMock.mockRejectedValue({
      statusCode: 502,
      data: { msg: `${'y'.repeat(400)}\nkey=${KEY} pass=${PASS} secret=${SECRET}` }
    })

    const err = await rejection(() => okx(fakeEvent()))
    expect(err.statusCode).toBe(502)
    expect(err.statusMessage).toBe('y'.repeat(300)) // one line, capped
    expect(err.text).not.toContain(SECRET)
    expect(err.text).not.toContain(PASS)
    expect(loggedText()).toContain('[connector-proxy:OKX] 502')
    expect(loggedText()).not.toContain(SECRET)
    expect(loggedText()).not.toContain(PASS)
  })
})

// ---------------------------------------------------------------------------
// KuCoin — public reads unsigned (and coalesced), private reads signed with the
// v2 headers including the secret-signed passphrase.
// ---------------------------------------------------------------------------

describe('POST /api/connections/kucoin', () => {
  const KEY = 'kucoin-key-id'
  const SECRET = 'kucoin-secret-value'
  const PASS = 'kucoin-passphrase'
  const sign = (msg: string) => createHmac('sha256', SECRET).update(msg).digest('base64')

  it('reads public candles unsigned, unwraps `data`, and coalesces an identical repeat', async () => {
    bodyToReturn = { path: '/api/v1/market/candles', query: { type: '1min', symbol: 'BTC-USDT' }, signed: false }
    fetchMock.mockResolvedValue({ code: '200000', data: [['1', '2']] })

    const res = await kucoin(fakeEvent())
    expect(res).toEqual([['1', '2']])

    const [url, opts] = nthCall(0)
    expect(url).toBe('https://api.kucoin.com/api/v1/market/candles?type=1min&symbol=BTC-USDT')
    expect(opts.method).toBe('GET')
    // No credential headers at all on a public read.
    expect(opts.headers).toBeUndefined()
    expect(opts.body).toBeUndefined()

    // Second identical public read is served from the short-TTL proxy cache.
    const again = await kucoin(fakeEvent())
    expect(again).toEqual([['1', '2']])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('coalesces two CONCURRENT identical public reads onto one upstream call', async () => {
    // The sequential test above exercises the TTL cache; only overlapping callers
    // exercise the in-flight map, which is the half that actually defends the
    // shared egress IP during a fan-out burst.
    bodyToReturn = { path: '/api/v1/market/stats', query: { symbol: 'BTC-USDT' }, signed: false }
    fetchMock.mockResolvedValue({ code: '200000', data: { last: '9' } })

    const [a, b] = await Promise.all([kucoin(fakeEvent()), kucoin(fakeEvent())])
    expect(a).toEqual({ last: '9' })
    expect(b).toEqual({ last: '9' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('keys the public cache on the full query, so a different symbol is a different read', async () => {
    fetchMock.mockImplementation(async (url: string) => ({
      code: '200000',
      data: { symbol: url.includes('ETH') ? 'ETH-USDT' : 'BTC-USDT' }
    }))

    bodyToReturn = { path: '/api/v1/market/stats', query: { symbol: 'BTC-USDT' }, signed: false }
    expect(await kucoin(fakeEvent())).toEqual({ symbol: 'BTC-USDT' })
    bodyToReturn = { path: '/api/v1/market/stats', query: { symbol: 'ETH-USDT' }, signed: false }
    expect(await kucoin(fakeEvent())).toEqual({ symbol: 'ETH-USDT' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('signs a private GET with the KC-API headers and a secret-signed passphrase', async () => {
    bodyToReturn = {
      apiKey: `  ${KEY}  `,
      secret: `  ${SECRET}  `,
      passphrase: `  ${PASS}  `,
      path: '/api/v1/accounts',
      query: { currency: 'USDT' },
      signed: true
    }
    fetchMock.mockResolvedValue({ code: '200000', data: [{ currency: 'USDT', balance: '5' }] })

    const res = await kucoin(fakeEvent())
    expect(res).toEqual([{ currency: 'USDT', balance: '5' }])
    expect(JSON.stringify(res)).not.toContain(SECRET)

    const [url, opts] = nthCall(0)
    expect(url).toBe('https://api.kucoin.com/api/v1/accounts?currency=USDT')
    const headers = headersOf(opts)
    expect(headers['KC-API-KEY']).toBe(KEY)
    expect(headers['KC-API-KEY-VERSION']).toBe('2')
    expect(headers['KC-API-TIMESTAMP']).toMatch(/^\d{13}$/)
    expect(headers['KC-API-SIGN']).toBe(
      sign(`${headers['KC-API-TIMESTAMP']}GET/api/v1/accounts?currency=USDT`)
    )
    // v2 keys send the passphrase HMAC'd with the secret, never in the clear.
    expect(headers['KC-API-PASSPHRASE']).toBe(createHmac('sha256', SECRET).update(PASS).digest('base64'))
    expectSecretStaysInProcess(SECRET, res)
    expectSecretStaysInProcess(PASS, res)
    expect(loggedText()).toBe('')
  })

  it('never serves one caller\'s signed GET to another', async () => {
    // A signed read is a GET to a URL that carries no credential — exactly the
    // shape the public cache keys on. If the cache opt-in ever loosened from
    // `!signed && GET` to plain `GET`, caller B would be handed caller A's
    // balances. Two callers, identical URL, must mean two upstream calls.
    const bodyFor = (key: string) => ({
      apiKey: key,
      secret: SECRET,
      passphrase: PASS,
      path: '/api/v1/accounts',
      query: { currency: 'USDT' }
    })
    fetchMock.mockResolvedValue({ code: '200000', data: [{ balance: '1' }] })

    bodyToReturn = bodyFor('kucoin-caller-a')
    await kucoin(fakeEvent())
    bodyToReturn = bodyFor('kucoin-caller-b')
    await kucoin(fakeEvent())

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(nthCall(0)[0]).toBe(nthCall(1)[0]) // same URL — only the headers differ
    expect(headersOf(nthCall(0)[1])['KC-API-KEY']).toBe('kucoin-caller-a')
    expect(headersOf(nthCall(1)[1])['KC-API-KEY']).toBe('kucoin-caller-b')
  })

  it('signs a private POST over the exact body string and never caches it', async () => {
    bodyToReturn = {
      apiKey: KEY,
      secret: SECRET,
      passphrase: PASS,
      method: 'POST',
      path: '/api/v1/orders',
      body: { clientOid: 'c-1', side: 'buy', symbol: 'BTC-USDT', type: 'market', size: '0.001' }
    }
    fetchMock.mockResolvedValue({ code: '200000', data: { orderId: 'o-1' } })

    expect(await kucoin(fakeEvent())).toEqual({ orderId: 'o-1' })
    const jsonBody = JSON.stringify({
      clientOid: 'c-1',
      side: 'buy',
      symbol: 'BTC-USDT',
      type: 'market',
      size: '0.001'
    })
    const [, opts] = nthCall(0)
    expect(opts.method).toBe('POST')
    expect(opts.body).toBe(jsonBody)
    const headers = headersOf(opts)
    expect(headers['KC-API-SIGN']).toBe(sign(`${headers['KC-API-TIMESTAMP']}POST/api/v1/orders${jsonBody}`))

    // Signed calls are per-caller: an identical repeat hits upstream again.
    await kucoin(fakeEvent())
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('returns an empty object when a successful envelope carries no data', async () => {
    bodyToReturn = { apiKey: KEY, secret: SECRET, passphrase: PASS, path: '/api/v1/accounts' }
    fetchMock.mockResolvedValue({ code: '200000' })
    expect(await kucoin(fakeEvent())).toEqual({})
  })

  it('refuses bad methods, off-surface paths and incomplete credentials before any fetch', async () => {
    bodyToReturn = { apiKey: KEY, secret: SECRET, passphrase: PASS, method: 'DELETE', path: '/api/v1/orders' }
    expect(await rejection(() => kucoin(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Unsupported method DELETE'
    })

    // Signed calls may not target the public surface…
    bodyToReturn = { apiKey: KEY, secret: SECRET, passphrase: PASS, path: '/api/v1/market/candles' }
    expect(await rejection(() => kucoin(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid KuCoin path'
    })

    // …and an unsigned call may not reach the account surface.
    bodyToReturn = { path: '/api/v1/accounts', signed: false }
    expect(await rejection(() => kucoin(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid KuCoin path'
    })

    bodyToReturn = { path: '/api/v1/market/../../etc', signed: false }
    expect(await rejection(() => kucoin(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid KuCoin path'
    })

    // No path at all.
    bodyToReturn = { signed: false }
    expect(await rejection(() => kucoin(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid KuCoin path'
    })

    for (const partial of [
      { secret: SECRET, passphrase: PASS },
      { apiKey: KEY, passphrase: PASS },
      { apiKey: KEY, secret: SECRET },
      { apiKey: KEY, secret: '  ', passphrase: PASS }
    ]) {
      bodyToReturn = { ...partial, path: '/api/v1/accounts' }
      const err = await rejection(() => kucoin(fakeEvent()))
      expect(err).toMatchObject({
        statusCode: 400,
        statusMessage: 'Missing KuCoin API key, secret or passphrase'
      })
      expect(err.text).not.toContain(SECRET)
      expect(err.text).not.toContain(PASS)
    }

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('never sends a half-built signed request for an unsigned write', async () => {
    // signed:false + POST skips the credential check but still falls into the
    // signing branch, so there is nothing to sign with. Whatever the handler does
    // about that, it must fail CLOSED: no half-signed request reaches the venue,
    // and the failure carries nothing from the caller.
    bodyToReturn = { path: '/api/v1/market/candles', method: 'POST', signed: false }
    const err = await rejection(() => kucoin(fakeEvent()))
    expect(err.text).not.toContain(SECRET)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('cannot be pointed at a host of the caller\'s choosing, signed or not', async () => {
    await expectHostRetargetingRefused(
      kucoin,
      { apiKey: KEY, secret: SECRET, passphrase: PASS },
      'Invalid KuCoin path',
      '/api/v1/accounts'
    )
    fetchMock.mockReset()
    await expectHostRetargetingRefused(kucoin, { signed: false }, 'Invalid KuCoin path', '/api/v1/market/')
  })

  it('rejects a non-success envelope code and an upstream transport failure alike', async () => {
    bodyToReturn = { apiKey: KEY, secret: SECRET, passphrase: PASS, path: '/api/v1/accounts' }

    fetchMock.mockResolvedValue({ code: '400003', msg: 'KC-API-KEY not exists', data: null })
    const envelope = await rejection(() => kucoin(fakeEvent()))
    expect(envelope).toMatchObject({ statusCode: 400, statusMessage: 'KC-API-KEY not exists' })
    expect(envelope.text).not.toContain(SECRET)

    fetchMock.mockResolvedValue({ code: '400100' })
    expect(await rejection(() => kucoin(fakeEvent()))).toMatchObject({ statusMessage: 'KuCoin error 400100' })

    fetchMock.mockRejectedValue({ statusCode: 401, data: { msg: 'Invalid KC-API-SIGN' } })
    const upstream = await rejection(() => kucoin(fakeEvent()))
    expect(upstream).toMatchObject({ statusCode: 401, statusMessage: 'Invalid KC-API-SIGN' })
    expect(upstream.text).not.toContain(SECRET)
    expect(upstream.text).not.toContain(PASS)
    // None of the three were a 5xx, so nothing reached the server log at all.
    expect(loggedText()).toBe('')
  })

  it('does not cache a failed public read', async () => {
    bodyToReturn = { path: '/api/v1/market/orderbook/level1', query: { symbol: 'BTC-USDT' }, signed: false }
    fetchMock.mockRejectedValue({ statusCode: 502, data: { msg: 'bad gateway' } })
    await expect(kucoin(fakeEvent())).rejects.toBeTruthy()

    fetchMock.mockReset()
    fetchMock.mockResolvedValue({ code: '200000', data: { price: '1' } })
    expect(await kucoin(fakeEvent())).toEqual({ price: '1' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// LMAX — the proxy signs the auth challenge, caches the bearer token, and
// forwards. The secret itself must never reach the venue.
// ---------------------------------------------------------------------------

describe('POST /api/connections/lmax', () => {
  // A base64 secret, as LMAX issues them.
  const SECRET = Buffer.from('lmax-secret-material').toString('base64')

  /** Answer /v1/authenticate with `token`, everything else with `data`. */
  const routeFetch = (token: string, data: unknown) => {
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/v1/authenticate') ? { token } : data
    )
  }

  it('mints a token from a signed challenge, then forwards with the bearer only', async () => {
    const KEY = 'lmax-key-happy'
    bodyToReturn = {
      venueId: 'lmax',
      environment: 'practice',
      clientKeyId: `  ${KEY}  `,
      secret: `  ${SECRET}  `,
      path: '/v1/account/positions',
      query: { instrumentId: 4001 }
    }
    routeFetch('tok-happy', { positions: [] })

    const res = await lmax(fakeEvent())
    expect(res).toEqual({ positions: [] })
    expect(JSON.stringify(res)).not.toContain(SECRET)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // 1) the auth challenge, signed with the base64-decoded secret.
    const [authUrl, authOpts] = nthCall(0)
    expect(authUrl).toBe('https://account-api.london-demo.lmax.com/v1/authenticate')
    expect(authOpts.method).toBe('POST')
    const authBody = authOpts.body as { client_key_id: string; timestamp: string; nonce: string; signature: string }
    expect(authBody.client_key_id).toBe(KEY) // trimmed
    expect(authBody.nonce).toMatch(/^\d+$/)
    expect(authBody.signature).toBe(lmaxSignature(SECRET, KEY, authBody.nonce, authBody.timestamp))
    // Only the digest crosses the wire — never the secret.
    expect(JSON.stringify(authBody)).not.toContain(SECRET)

    // 2) the account call, carrying the minted token and nothing else.
    const [callUrl, callOpts] = nthCall(1)
    expect(callUrl).toBe('https://account-api.london-demo.lmax.com/v1/account/positions')
    expect(callOpts.method).toBe('GET')
    expect(callOpts.query).toEqual({ instrumentId: 4001 })
    expect(callOpts.body).toBeUndefined()
    const headers = headersOf(callOpts)
    expect(headers.Authorization).toBe('Bearer tok-happy')
    // Neither hop — challenge nor account call — carries the secret anywhere.
    expectSecretStaysInProcess(SECRET, res)
    expect(loggedText()).toBe('')
  })

  it('mints a separate token per client key — no caller rides another\'s bearer', async () => {
    // The token cache is keyed by (host, clientKeyId). If that key ever collapsed
    // to the host, the second tenant would inherit the first tenant's warm bearer
    // and read their account. This is the ownership check for this route.
    const A = 'lmax-key-tenant-a'
    const B = 'lmax-key-tenant-b'
    const tokens: Record<string, string> = { [A]: 'tok-a', [B]: 'tok-b' }
    fetchMock.mockImplementation(async (url: string, opts?: Record<string, unknown>) => {
      if (url.endsWith('/v1/authenticate')) {
        const sent = opts?.body as { client_key_id: string }
        return { token: tokens[sent.client_key_id] }
      }
      return { wallets: [] }
    })

    bodyToReturn = { venueId: 'lmax', clientKeyId: A, secret: SECRET, path: '/v1/account/wallets' }
    await lmax(fakeEvent())
    bodyToReturn = { venueId: 'lmax', clientKeyId: B, secret: SECRET, path: '/v1/account/wallets' }
    await lmax(fakeEvent())

    // auth(A) → call(A) → auth(B) → call(B): B never reuses A's cached token.
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(headersOf(nthCall(1)[1]).Authorization).toBe('Bearer tok-a')
    expect(nthCall(2)[0]).toContain('/v1/authenticate')
    expect(headersOf(nthCall(3)[1]).Authorization).toBe('Bearer tok-b')
  })

  it('does not carry a practice token over to the live host', async () => {
    // Same key, different environment = different host and different credentials
    // upstream; a token cached per key alone would send a demo bearer at the live
    // venue (and vice versa).
    const KEY = 'lmax-key-envsplit'
    let minted = 0
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/v1/authenticate') ? { token: `tok-${++minted}` } : { wallets: [] }
    )

    bodyToReturn = { venueId: 'lmax', environment: 'practice', clientKeyId: KEY, secret: SECRET, path: '/v1/account/wallets' }
    await lmax(fakeEvent())
    bodyToReturn = { venueId: 'lmax', environment: 'live', clientKeyId: KEY, secret: SECRET, path: '/v1/account/wallets' }
    await lmax(fakeEvent())

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(nthCall(1)[0]).toBe('https://account-api.london-demo.lmax.com/v1/account/wallets')
    expect(headersOf(nthCall(1)[1]).Authorization).toBe('Bearer tok-1')
    // The live host re-authenticates rather than reusing the practice bearer.
    expect(nthCall(2)[0]).toBe('https://account-api.london.lmax.com/v1/authenticate')
    expect(nthCall(3)[0]).toBe('https://account-api.london.lmax.com/v1/account/wallets')
    expect(headersOf(nthCall(3)[1]).Authorization).toBe('Bearer tok-2')
  })

  it('routes lmax_digital practice to the UAT host', async () => {
    const KEY = 'lmax-key-digital-uat'
    bodyToReturn = { venueId: 'lmax_digital', clientKeyId: KEY, secret: SECRET, path: '/v1/account/wallets' }
    routeFetch('tok-uat', { wallets: [] })

    await lmax(fakeEvent())
    expect(nthCall(0)[0]).toBe('https://account-api.digital-uat.lmax.com/v1/authenticate')
    expect(nthCall(1)[0]).toBe('https://account-api.digital-uat.lmax.com/v1/account/wallets')
  })

  it('routes lmax_digital live to its own host and forwards a write body', async () => {
    const KEY = 'lmax-key-digital'
    bodyToReturn = {
      venueId: 'lmax_digital',
      environment: 'live',
      clientKeyId: KEY,
      secret: SECRET,
      method: 'put',
      path: '/v1/account/orders/o-1',
      body: { quantity: '1' }
    }
    routeFetch('tok-digital', { ok: true })

    expect(await lmax(fakeEvent())).toEqual({ ok: true })
    expect(nthCall(0)[0]).toBe('https://account-api.london-digital.lmax.com/v1/authenticate')
    const [callUrl, callOpts] = nthCall(1)
    expect(callUrl).toBe('https://account-api.london-digital.lmax.com/v1/account/orders/o-1')
    expect(callOpts.method).toBe('PUT')
    expect(callOpts.body).toEqual({ quantity: '1' })
  })

  it('reuses the cached token for a second call with the same key', async () => {
    const KEY = 'lmax-key-cached'
    bodyToReturn = {
      venueId: 'lmax',
      clientKeyId: KEY,
      secret: SECRET,
      path: '/v1/account/wallets'
    }
    routeFetch('tok-cached', { wallets: [] })

    await lmax(fakeEvent())
    await lmax(fakeEvent())
    // auth + call + call — the challenge is not re-signed per request.
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(nthCall(0)[0]).toContain('/v1/authenticate')
    expect(nthCall(1)[0]).toContain('/v1/account/wallets')
    expect(nthCall(2)[0]).toContain('/v1/account/wallets')
    expect(headersOf(nthCall(2)[1]).Authorization).toBe('Bearer tok-cached')
  })

  it('re-authenticates once on a 401 and REPLAYS the identical request', async () => {
    const KEY = 'lmax-key-expired'
    bodyToReturn = {
      venueId: 'lmax',
      clientKeyId: KEY,
      secret: SECRET,
      method: 'POST',
      path: '/v1/account/orders',
      query: { accountId: 7 },
      body: { instrumentId: 4001, quantity: '1' }
    }

    let token = 0
    let firstDataCall = true
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/authenticate')) return { token: `tok-${++token}` }
      if (firstDataCall) {
        firstDataCall = false
        throw { status: 401, data: { message: 'token expired' } }
      }
      return { orderId: 'o-9' }
    })

    expect(await lmax(fakeEvent())).toEqual({ orderId: 'o-9' })
    // auth → call(401) → forced re-auth → call
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(headersOf(nthCall(1)[1]).Authorization).toBe('Bearer tok-1')
    expect(nthCall(2)[0]).toContain('/v1/authenticate')
    expect(headersOf(nthCall(3)[1]).Authorization).toBe('Bearer tok-2')

    // The retry must be the SAME order, not a re-derived or emptied one — a retry
    // that dropped the body would place a blank order under a fresh token.
    const [firstUrl, first] = nthCall(1)
    const [retryUrl, retry] = nthCall(3)
    expect(retryUrl).toBe(firstUrl)
    expect(retry.method).toBe(first.method)
    expect(retry.body).toEqual({ instrumentId: 4001, quantity: '1' })
    expect(retry.query).toEqual({ accountId: 7 })
    expectSecretStaysInProcess(SECRET, undefined)
  })

  it('surfaces a second 401 instead of retrying forever', async () => {
    const KEY = 'lmax-key-always401'
    bodyToReturn = { venueId: 'lmax', clientKeyId: KEY, secret: SECRET, path: '/v1/account/wallets' }

    let token = 0
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/authenticate')) return { token: `tok-${++token}` }
      throw { status: 401, data: { message: 'token expired' } }
    })

    const err = await rejection(() => lmax(fakeEvent()))
    expect(err).toMatchObject({ statusCode: 401, statusMessage: 'token expired' })
    expect(err.text).not.toContain(SECRET)
    // Exactly one retry: auth, call, auth, call — then stop. A key whose grants
    // were revoked must not spin the auth endpoint.
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('surfaces a token-less authenticate response as a clean failure', async () => {
    const KEY = 'lmax-key-notoken'
    bodyToReturn = { venueId: 'lmax', clientKeyId: KEY, secret: SECRET, path: '/v1/account/wallets' }
    fetchMock.mockResolvedValue({})

    const err = await rejection(() => lmax(fakeEvent()))
    expect(err).toMatchObject({ statusCode: 502, statusMessage: 'LMAX authentication failed' })
    expect(err.text).not.toContain(SECRET)
    // Only the challenge went out; no account call was attempted.
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('maps a non-401 upstream failure without retrying or leaking the secret', async () => {
    const KEY = 'lmax-key-upstream'
    bodyToReturn = { venueId: 'lmax', clientKeyId: KEY, secret: SECRET, path: '/v1/account/wallets' }
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/authenticate')) return { token: 'tok-upstream' }
      throw { statusCode: 429, data: { message: 'Too many requests' } }
    })

    const err = await rejection(() => lmax(fakeEvent()))
    expect(err).toMatchObject({ statusCode: 429, statusMessage: 'Too many requests' })
    expect(err.text).not.toContain(SECRET)
    // No blind retry on a non-401.
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('refuses unknown venues, missing credentials, bad methods and off-surface paths before any fetch', async () => {
    bodyToReturn = { venueId: 'binance', clientKeyId: 'k', secret: SECRET, path: '/v1/account/wallets' }
    expect(await rejection(() => lmax(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Unknown LMAX venue binance'
    })

    // No venue at all.
    bodyToReturn = { clientKeyId: 'k', secret: SECRET, path: '/v1/account/wallets' }
    expect(await rejection(() => lmax(fakeEvent()))).toMatchObject({ statusCode: 400 })

    bodyToReturn = { venueId: 'lmax', secret: SECRET, path: '/v1/account/wallets' }
    expect(await rejection(() => lmax(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing LMAX API key or secret'
    })

    bodyToReturn = { venueId: 'lmax', clientKeyId: 'lmax-key-refused', secret: '   ', path: '/v1/account/wallets' }
    const blank = await rejection(() => lmax(fakeEvent()))
    expect(blank.statusMessage).toBe('Missing LMAX API key or secret')
    expect(blank.text).not.toContain('lmax-key-refused')

    bodyToReturn = {
      venueId: 'lmax',
      clientKeyId: 'k',
      secret: SECRET,
      method: 'DELETE',
      path: '/v1/account/wallets'
    }
    expect(await rejection(() => lmax(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Unsupported method DELETE'
    })

    // Public market data is keyless + CORS-open; it must not tunnel through here.
    bodyToReturn = { venueId: 'lmax', clientKeyId: 'k', secret: SECRET, path: '/v1/instruments' }
    expect(await rejection(() => lmax(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid LMAX path'
    })

    bodyToReturn = { venueId: 'lmax', clientKeyId: 'k', secret: SECRET, path: '/v1/account/../../admin' }
    expect(await rejection(() => lmax(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid LMAX path'
    })

    // No path at all.
    bodyToReturn = { venueId: 'lmax', clientKeyId: 'k', secret: SECRET }
    expect(await rejection(() => lmax(fakeEvent()))).toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid LMAX path'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('cannot be pointed at a host of the caller\'s choosing', async () => {
    await expectHostRetargetingRefused(
      lmax,
      { venueId: 'lmax', clientKeyId: 'lmax-key-retarget', secret: SECRET },
      'Invalid LMAX path',
      '/v1/account/'
    )
  })
})

// ---------------------------------------------------------------------------
// Cross-cutting: properties every one of the five must hold.
// ---------------------------------------------------------------------------

describe('every connection proxy', () => {
  const handlers: [string, () => Handler][] = [
    ['alpaca', () => alpaca],
    ['bybit', () => bybit],
    ['okx', () => okx],
    ['kucoin', () => kucoin],
    ['lmax', () => lmax]
  ]

  it('refuses a bodyless POST with a 400 rather than crashing on undefined', async () => {
    // `readBody` yields undefined for an empty request. Every optional-chain in
    // the five handlers has to survive that and land on a validation error, not a
    // TypeError (which would be a 500 and a stack trace in the operator's log).
    bodyToReturn = undefined
    for (const [name, get] of handlers) {
      const err = await rejection(() => get()(fakeEvent()))
      expect(err.statusCode, name).toBe(400)
      expect(err.statusMessage, name).toBeTruthy()
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a body that is not an object at all', async () => {
    bodyToReturn = 'not-an-object'
    for (const [name, get] of handlers) {
      const err = await rejection(() => get()(fakeEvent()))
      expect(err.statusCode, name).toBe(400)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
