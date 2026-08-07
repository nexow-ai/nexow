// @vitest-environment node
//
// Unit tests for the five KEYED BROKER proxies:
//   server/api/connections/charles-schwab.post.ts   (OAuth refresh → bearer, $fetch.raw)
//   server/api/connections/robinhood.post.ts        (Ed25519 request signing)
//   server/api/connections/tastytrade.post.ts       (login+password → session token)
//   server/api/connections/tradovate.post.ts        (full credential set → access token)
//   server/api/connections/saxo-bank.post.ts        (caller-supplied bearer, thin passthrough)
//
// These routes exist because the credentials they carry must never sit in
// browser-reachable JS: a Schwab app secret, a Robinhood Ed25519 seed, a real
// tastytrade/Tradovate account password. The browser posts them here, the server
// converts them into the venue's own auth scheme, and the venue's answer goes back
// — the credential must not. So every venue gets the same four assertions:
//
//   1. FORWARDING SHAPE — the key from the request body reaches the venue in the
//      exact form that venue demands (Basic token exchange, x-api-key + Ed25519
//      signature, a bare `Authorization: <session>`, `Bearer <minted token>`),
//      trimmed, on the right host for the environment, with the right method/body.
//   2. CONTAINMENT — the credential appears in NO response and in NO thrown error
//      (message, statusMessage, data, cause or stack). That is what makes these
//      routes safe to be a public POST endpoint.
//   3. CLEAN UPSTREAM FAILURES — a non-2xx from the venue becomes a bounded
//      `{ statusCode, statusMessage }` via proxyErrorResponse, never a passthrough
//      of the venue's body, and never a 200 with an error inside it.
//   4. NO-CREDENTIAL / BAD-INPUT REFUSALS — missing or blank credentials, unsupported
//      methods and out-of-allowlist, absolute-URL or `..` paths are refused with 400
//      BEFORE any network call happens, so the allowlist can't be walked, the host
//      can't be repointed, and the venue can't be used as an open relay. The
//      session/token-mint endpoints are deliberately outside every path allowlist;
//      the tests assert they stay unreachable. Query VALUES are escaped, so a value
//      carrying `&`/`=`/`#` can't forge a second parameter or truncate the URL.
//   5. TENANT ISOLATION — these routes are unauthenticated by design (the credential
//      IS the authorization), and every venue caches its minted token/session in
//      PROCESS-WIDE module scope. So each venue is asked to serve two different
//      credential sets back to back and must mint separately for each: a cache that
//      collapsed them would hand one account's data to another caller. The minted
//      token itself travels UP only — it is asserted absent from every response.
//   6. BOUNDED RETRY — the 401 re-mint happens at most ONCE. Each venue is fed a
//      401 on the retry too and must fail with a bounded error rather than loop.
//
// Harness matches the other connector-proxy tests (kraken/binance/tradestation):
// install the Nitro auto-imports on globalThis, then dynamically import the
// handlers. `$fetch` is a stub (plus a `.raw` stub — Schwab needs the raw response
// to read the `Location` header of an order 201) whose call arguments each test
// asserts. The signing/token-mint utils run FOR REAL, so the Robinhood signature is
// verified against the real public key rather than matched against a canned string.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { generateKeyPairSync, verify } from 'node:crypto'
import { resetSchwabTokenCache, SCHWAB_TOKEN_URL } from '~~/server/utils/schwab'
import { resetTastytradeSessionCache, TASTYTRADE_USER_AGENT } from '~~/server/utils/tastytrade'
import { resetTradovateTokenCache } from '~~/server/utils/tradovate'

let bodyToReturn: unknown
const fetchMock = vi.fn()
const rawMock = vi.fn()
// proxyErrorResponse logs genuine 5xx, and h3 warns about non-ASCII statusMessages
// (our human-readable auth errors use an em dash). Keep the run quiet, assert on it.
const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.$fetch = Object.assign(fetchMock, { raw: rawMock })
})

type Handler = (event: unknown) => Promise<unknown>
let schwab: Handler
let robinhood: Handler
let tastytrade: Handler
let tradovate: Handler
let saxo: Handler

beforeAll(async () => {
  schwab = (await import('~~/server/api/connections/charles-schwab.post')).default as unknown as Handler
  robinhood = (await import('~~/server/api/connections/robinhood.post')).default as unknown as Handler
  tastytrade = (await import('~~/server/api/connections/tastytrade.post')).default as unknown as Handler
  tradovate = (await import('~~/server/api/connections/tradovate.post')).default as unknown as Handler
  saxo = (await import('~~/server/api/connections/saxo-bank.post')).default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  rawMock.mockReset()
  warnSpy.mockClear()
  bodyToReturn = undefined
  // Every venue caches its minted token/session in module scope; a leftover hit
  // would skip the mint and silently void the "two upstream calls" assertions.
  resetSchwabTokenCache()
  resetTastytradeSessionCache()
  resetTradovateTokenCache()
})

const fakeEvent = () => ({}) as unknown

/** Args of the i-th plain `$fetch` call. */
const callArgs = (i: number) => fetchMock.mock.calls[i] as [string, Record<string, unknown>]
/** Args of the i-th `$fetch.raw` call (Schwab only). */
const rawArgs = (i: number) => rawMock.mock.calls[i] as [string, Record<string, unknown>]
const headersOf = (opts: Record<string, unknown>) => opts.headers as Record<string, string>

/** Everything a caller could ever read off a rejected proxy call, flattened. */
function dumpError(err: unknown): string {
  const e = (err ?? {}) as Error & { statusMessage?: string; statusCode?: number; data?: unknown; cause?: unknown }
  return [
    e.message ?? '',
    e.statusMessage ?? '',
    e.stack ?? '',
    JSON.stringify(e),
    JSON.stringify(e.data ?? null),
    JSON.stringify(e.cause ?? null)
  ].join('\n')
}

const rejection = async (run: () => Promise<unknown>): Promise<unknown> => {
  try {
    await run()
  } catch (err) {
    return err
  }
  throw new Error('expected the handler to reject')
}

/** A credential value distinctive enough that finding it anywhere in a caller-facing
 *  payload is unambiguous proof of a leak. Used by the containment suite at the
 *  bottom and by the "minted token stays server-side" cases per venue. */
const SENTINEL = 'S3NT1NEL-CREDENTIAL-MUST-NOT-LEAK'

// ---------------------------------------------------------------------------
// Charles Schwab
// ---------------------------------------------------------------------------

const SCHWAB_CREDS = { apiKey: '  schwab-app-key  ', secret: '  schwab-app-secret  ', refreshToken: '  schwab-refresh  ' }
const SCHWAB_BASIC = `Basic ${Buffer.from('schwab-app-key:schwab-app-secret').toString('base64')}`

describe('POST /api/connections/charles-schwab', () => {
  it('exchanges the app key/secret/refresh token for a bearer, then forwards the read', async () => {
    bodyToReturn = { ...SCHWAB_CREDS, path: '/marketdata/v1/quotes', query: { symbols: 'AAPL', fields: 'quote' } }
    fetchMock.mockResolvedValueOnce({ access_token: 'access-1', expires_in: 1800 })
    rawMock.mockResolvedValueOnce({ _data: { AAPL: { quote: { lastPrice: 1 } } }, headers: new Headers() })

    const res = await schwab(fakeEvent())
    expect(res).toEqual({ AAPL: { quote: { lastPrice: 1 } } })

    // 1) token exchange: HTTP Basic base64(appKey:appSecret) over the TRIMMED values.
    const [tokenUrl, tokenOpts] = callArgs(0)
    expect(tokenUrl).toBe(SCHWAB_TOKEN_URL)
    expect(tokenOpts.method).toBe('POST')
    expect(headersOf(tokenOpts).Authorization).toBe(SCHWAB_BASIC)
    expect(headersOf(tokenOpts)['Content-Type']).toBe('application/x-www-form-urlencoded')
    const form = new URLSearchParams(String(tokenOpts.body))
    expect(form.get('grant_type')).toBe('refresh_token')
    expect(form.get('refresh_token')).toBe('schwab-refresh')

    // 2) the actual API call: minted bearer only, no credential material.
    expect(rawMock).toHaveBeenCalledTimes(1)
    const [url, opts] = rawArgs(0)
    expect(url).toBe('https://api.schwabapi.com/marketdata/v1/quotes?symbols=AAPL&fields=quote')
    expect(opts.method).toBe('GET')
    expect(opts.body).toBeUndefined()
    expect(headersOf(opts).Authorization).toBe('Bearer access-1')
    expect(headersOf(opts).Accept).toBe('application/json')
    // NONE of the three long-lived credentials ride along on the API call — the
    // 30-minute bearer is the only thing that leaves this process a second time.
    const outbound = JSON.stringify([url, opts])
    for (const cred of ['schwab-app-key', 'schwab-app-secret', 'schwab-refresh']) {
      expect(outbound).not.toContain(cred)
    }
  })

  it('accepts PUT (order replace) and treats an undefined body as {}', async () => {
    bodyToReturn = {
      ...SCHWAB_CREDS,
      path: '/trader/v1/accounts/ACC1/orders/9911',
      method: 'PUT',
      body: { quantity: 2 }
    }
    fetchMock.mockResolvedValueOnce({ access_token: 'access-1' })
    rawMock.mockResolvedValueOnce({ _data: undefined, headers: new Headers() })

    expect(await schwab(fakeEvent())).toEqual({})
    const [url, opts] = rawArgs(0)
    expect(url).toBe('https://api.schwabapi.com/trader/v1/accounts/ACC1/orders/9911')
    expect(opts.method).toBe('PUT')
    expect(opts.body).toEqual({ quantity: 2 })
  })

  it('percent-encodes query values so a caller cannot smuggle extra parameters', async () => {
    bodyToReturn = {
      ...SCHWAB_CREDS,
      path: '/marketdata/v1/pricehistory',
      query: { symbol: 'AAPL&apikey=stolen#frag', period: 3 }
    }
    fetchMock.mockResolvedValueOnce({ access_token: 'access-1' })
    rawMock.mockResolvedValueOnce({ _data: { candles: [] }, headers: new Headers() })

    await schwab(fakeEvent())
    const url = new URL(rawArgs(0)[0])
    expect(url.origin).toBe('https://api.schwabapi.com')
    expect(url.pathname).toBe('/marketdata/v1/pricehistory')
    expect(url.searchParams.get('symbol')).toBe('AAPL&apikey=stolen#frag') // one value, escaped
    expect(url.searchParams.get('apikey')).toBeNull() // NOT split into a second parameter
    expect(url.hash).toBe('') // and the '#' did not truncate the URL
    expect(url.searchParams.get('period')).toBe('3') // numbers are stringified
  })

  it('reuses the cached access token across calls instead of re-minting', async () => {
    bodyToReturn = { ...SCHWAB_CREDS, path: '/trader/v1/accounts' }
    fetchMock.mockResolvedValueOnce({ access_token: 'access-1' })
    rawMock.mockResolvedValue({ _data: [{ hashValue: 'h' }], headers: new Headers() })

    await schwab(fakeEvent())
    await schwab(fakeEvent())

    expect(fetchMock).toHaveBeenCalledTimes(1) // one mint
    expect(rawMock).toHaveBeenCalledTimes(2) // two reads
    expect(headersOf(rawArgs(1)[1]).Authorization).toBe('Bearer access-1')
  })

  it('turns an order 201 with an empty body into { location } from the Location header', async () => {
    bodyToReturn = {
      ...SCHWAB_CREDS,
      path: '/trader/v1/accounts/ACC1/orders',
      method: 'post',
      body: { orderType: 'MARKET', quantity: 1 }
    }
    fetchMock.mockResolvedValueOnce({ access_token: 'access-1' })
    rawMock.mockResolvedValueOnce({
      _data: '',
      headers: new Headers({ location: 'https://api.schwabapi.com/trader/v1/accounts/ACC1/orders/9911' })
    })

    const res = await schwab(fakeEvent())
    expect(res).toEqual({ location: 'https://api.schwabapi.com/trader/v1/accounts/ACC1/orders/9911' })

    const [url, opts] = rawArgs(0)
    expect(url).toBe('https://api.schwabapi.com/trader/v1/accounts/ACC1/orders')
    expect(opts.method).toBe('POST') // lower-case method is normalized
    expect(opts.body).toEqual({ orderType: 'MARKET', quantity: 1 })
  })

  it('returns {} when the response is empty and carries no Location header', async () => {
    bodyToReturn = { ...SCHWAB_CREDS, path: '/trader/v1/accounts/ACC1/orders/1', method: 'DELETE' }
    fetchMock.mockResolvedValueOnce({ access_token: 'access-1' })
    rawMock.mockResolvedValueOnce({ _data: null, headers: new Headers() })

    expect(await schwab(fakeEvent())).toEqual({})
    expect(rawArgs(0)[1].body).toEqual({}) // non-GET always sends a body
  })

  it('re-mints once and retries when a cached token has been revoked (401)', async () => {
    bodyToReturn = { ...SCHWAB_CREDS, path: '/trader/v1/accounts' }
    fetchMock.mockResolvedValueOnce({ access_token: 'stale-token' })
    fetchMock.mockResolvedValueOnce({ access_token: 'fresh-token' })
    rawMock.mockRejectedValueOnce({ status: 401 })
    rawMock.mockResolvedValueOnce({ _data: [{ accountNumber: '1' }], headers: new Headers() })

    expect(await schwab(fakeEvent())).toEqual([{ accountNumber: '1' }])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(headersOf(rawArgs(0)[1]).Authorization).toBe('Bearer stale-token')
    expect(headersOf(rawArgs(1)[1]).Authorization).toBe('Bearer fresh-token')
  })

  it('recognizes a 401 however the fetch error carries it (statusCode / response.status)', async () => {
    for (const shape of [{ statusCode: 401 }, { response: { status: 401 } }]) {
      fetchMock.mockReset()
      rawMock.mockReset()
      resetSchwabTokenCache()
      bodyToReturn = { ...SCHWAB_CREDS, path: '/trader/v1/accounts' }
      fetchMock.mockResolvedValueOnce({ access_token: 'stale-token' })
      fetchMock.mockResolvedValueOnce({ access_token: 'fresh-token' })
      rawMock.mockRejectedValueOnce(shape)
      rawMock.mockResolvedValueOnce({ _data: { ok: true }, headers: new Headers() })

      expect(await schwab(fakeEvent())).toEqual({ ok: true })
      expect(headersOf(rawArgs(1)[1]).Authorization).toBe('Bearer fresh-token')
    }
  })

  it('re-mints exactly once — a retry that 401s again fails instead of looping', async () => {
    bodyToReturn = { ...SCHWAB_CREDS, path: '/trader/v1/accounts' }
    fetchMock.mockResolvedValue({ access_token: 'tok' })
    rawMock.mockRejectedValue({ status: 401, data: { message: 'Unauthorized' } })

    await expect(schwab(fakeEvent())).rejects.toMatchObject({ statusCode: 401, statusMessage: 'Unauthorized' })
    expect(rawMock).toHaveBeenCalledTimes(2) // the original call plus ONE retry
    expect(fetchMock).toHaveBeenCalledTimes(2) // the original mint plus ONE forced re-mint
  })

  // The token cache lives in module scope and is shared by every caller of this
  // process, so the thing that must never happen is one connection being served a
  // token minted for another.
  it('never serves one credential set the token minted for a different one', async () => {
    rawMock.mockResolvedValue({ _data: [], headers: new Headers() })

    bodyToReturn = { apiKey: 'key-a', secret: 'sec-a', refreshToken: 'refresh-a', path: '/trader/v1/accounts' }
    fetchMock.mockResolvedValueOnce({ access_token: 'token-a' })
    await schwab(fakeEvent())

    bodyToReturn = { apiKey: 'key-b', secret: 'sec-b', refreshToken: 'refresh-b', path: '/trader/v1/accounts' }
    fetchMock.mockResolvedValueOnce({ access_token: 'token-b' })
    await schwab(fakeEvent())

    // A different refresh token means a different cache key: a second mint, not a hit.
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(new URLSearchParams(String(callArgs(1)[1].body)).get('refresh_token')).toBe('refresh-b')
    expect(headersOf(rawArgs(0)[1]).Authorization).toBe('Bearer token-a')
    expect(headersOf(rawArgs(1)[1]).Authorization).toBe('Bearer token-b')
  })

  it('maps a non-401 upstream failure to a bounded status without re-minting', async () => {
    bodyToReturn = { ...SCHWAB_CREDS, path: '/trader/v1/accounts' }
    fetchMock.mockResolvedValueOnce({ access_token: 'access-1' })
    rawMock.mockRejectedValueOnce({ statusCode: 403, data: { message: 'Forbidden for this account' } })

    await expect(schwab(fakeEvent())).rejects.toMatchObject({
      statusCode: 403,
      statusMessage: 'Forbidden for this account'
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(rawMock).toHaveBeenCalledTimes(1)
  })

  it('explains the 7-day refresh-token expiry when the token exchange is rejected', async () => {
    bodyToReturn = { ...SCHWAB_CREDS, path: '/trader/v1/accounts' }
    fetchMock.mockRejectedValueOnce({ status: 400, data: { error: 'unsupported_token_type' } })

    const err = await rejection(() => schwab(fakeEvent()))
    expect(err).toMatchObject({ statusCode: 401 })
    expect((err as { statusMessage: string }).statusMessage).toContain('refresh tokens EXPIRE 7 DAYS')
    expect(rawMock).not.toHaveBeenCalled()
  })

  it('502s when the token endpoint answers without an access token', async () => {
    bodyToReturn = { ...SCHWAB_CREDS, path: '/trader/v1/accounts' }
    fetchMock.mockResolvedValueOnce({ token_type: 'Bearer' })

    await expect(schwab(fakeEvent())).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'Schwab did not return an access token'
    })
    expect(rawMock).not.toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[connector-proxy:Schwab] 502'))
  })

  it('refuses missing credentials, bad methods and out-of-allowlist paths before any fetch', async () => {
    const missing = { statusCode: 400, statusMessage: 'Missing Schwab app key, app secret or refresh token' }

    bodyToReturn = { secret: 's', refreshToken: 'r', path: '/trader/v1/accounts' }
    await expect(schwab(fakeEvent())).rejects.toMatchObject(missing)

    bodyToReturn = { apiKey: 'k', refreshToken: 'r', path: '/trader/v1/accounts' }
    await expect(schwab(fakeEvent())).rejects.toMatchObject(missing)

    bodyToReturn = { apiKey: 'k', secret: 's', path: '/trader/v1/accounts' }
    await expect(schwab(fakeEvent())).rejects.toMatchObject(missing)

    // Whitespace-only credentials are blank, not credentials.
    bodyToReturn = { apiKey: '   ', secret: 's', refreshToken: 'r', path: '/trader/v1/accounts' }
    await expect(schwab(fakeEvent())).rejects.toMatchObject(missing)

    bodyToReturn = { ...SCHWAB_CREDS, path: '/trader/v1/accounts', method: 'PATCH' }
    await expect(schwab(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Unsupported method PATCH'
    })

    // The OAuth token endpoint is minted internally and stays unreachable.
    bodyToReturn = { ...SCHWAB_CREDS, path: '/v1/oauth/token' }
    await expect(schwab(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid Schwab path' })

    bodyToReturn = { ...SCHWAB_CREDS, path: '/trader/v1/../../secrets' }
    await expect(schwab(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid Schwab path' })

    // An absolute URL is not a path — the host is fixed, the caller cannot repoint it.
    bodyToReturn = { ...SCHWAB_CREDS, path: 'https://evil.example/trader/v1/accounts' }
    await expect(schwab(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid Schwab path' })

    bodyToReturn = { ...SCHWAB_CREDS, path: '//evil.example/trader/v1/accounts' }
    await expect(schwab(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid Schwab path' })

    bodyToReturn = { ...SCHWAB_CREDS }
    await expect(schwab(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid Schwab path' })

    expect(fetchMock).not.toHaveBeenCalled()
    expect(rawMock).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Robinhood Crypto
// ---------------------------------------------------------------------------

// A throwaway Ed25519 keypair standing in for one minted in the Robinhood API
// portal. The portal hands out the base64 32-byte SEED, which is the tail of the
// PKCS8 DER export — so this is exactly what a user pastes into the connection.
// The public half stays here, in the test, to verify the proxy's signature.
const RH_KEYS = generateKeyPairSync('ed25519')
const RH_PUBLIC = RH_KEYS.publicKey
const RH_SEED = RH_KEYS.privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32).toString('base64')
/** The other shape some tooling exports: 64 bytes of seed||publicKey. */
const RH_SECRET_KEY_64 = Buffer.concat([
  Buffer.from(RH_SEED, 'base64'),
  RH_PUBLIC.export({ format: 'der', type: 'spki' }).subarray(-32)
]).toString('base64')

/** Verify a proxied request really is signed by the caller's key over
 *  `apiKey + timestamp + pathWithQuery + METHOD + body`. */
function assertSigned(headers: Record<string, string>, pathWithQuery: string, method: string, bodyText: string): void {
  const message = `${headers['x-api-key']}${headers['x-timestamp']}${pathWithQuery}${method}${bodyText}`
  const ok = verify(null, Buffer.from(message, 'utf8'), RH_PUBLIC, Buffer.from(headers['x-signature'] ?? '', 'base64'))
  expect(ok).toBe(true)
}

describe('POST /api/connections/robinhood', () => {
  it('signs a GET over the path INCLUDING the query and sends the three auth headers', async () => {
    bodyToReturn = {
      apiKey: '  rh-api-key  ',
      secret: RH_SEED,
      path: '/api/v1/crypto/trading/holdings/',
      query: { asset_code: ['BTC', 'ETH'], limit: 10 }
    }
    fetchMock.mockResolvedValueOnce({ results: [{ asset_code: 'BTC' }] })

    const before = Math.floor(Date.now() / 1000)
    const res = await robinhood(fakeEvent())
    const after = Math.floor(Date.now() / 1000)
    expect(res).toEqual({ results: [{ asset_code: 'BTC' }] })

    const [url, opts] = callArgs(0)
    // Array values repeat the key (holdings/best_bid_ask take many); scalars pass through.
    const pathWithQuery = '/api/v1/crypto/trading/holdings/?asset_code=BTC&asset_code=ETH&limit=10'
    expect(url).toBe(`https://trading.robinhood.com${pathWithQuery}`)
    expect(opts.method).toBe('GET')
    expect(opts.body).toBeUndefined()

    const headers = headersOf(opts)
    expect(headers['x-api-key']).toBe('rh-api-key') // trimmed
    expect(headers['x-timestamp']).toMatch(/^\d{10}$/) // unix SECONDS, not millis
    // …and actually NOW: Robinhood only accepts a ±30s window, so a stale or
    // millisecond timestamp would be rejected by the venue.
    expect(Number(headers['x-timestamp'])).toBeGreaterThanOrEqual(before)
    expect(Number(headers['x-timestamp'])).toBeLessThanOrEqual(after)
    expect(headers['x-signature']).toMatch(/^[A-Za-z0-9+/]+={0,2}$/)
    assertSigned(headers, pathWithQuery, 'GET', '')
    // Negative control, so `assertSigned` can never pass vacuously: the SAME
    // signature must fail against a message with the method swapped.
    const tampered = `${headers['x-api-key']}${headers['x-timestamp']}${pathWithQuery}POST`
    expect(
      verify(null, Buffer.from(tampered, 'utf8'), RH_PUBLIC, Buffer.from(headers['x-signature'] ?? '', 'base64'))
    ).toBe(false)
    // The private key itself never goes on the wire.
    expect(JSON.stringify(opts)).not.toContain(RH_SEED)
  })

  it('accepts the 64-byte nacl secret-key export and signs with the seed half', async () => {
    const pathWithQuery = '/api/v1/crypto/trading/accounts/'
    bodyToReturn = { apiKey: 'rh-api-key', secret: RH_SECRET_KEY_64, path: pathWithQuery }
    fetchMock.mockResolvedValueOnce({ account_number: 'RH1' })

    expect(await robinhood(fakeEvent())).toEqual({ account_number: 'RH1' })
    const opts = callArgs(0)[1]
    assertSigned(headersOf(opts), pathWithQuery, 'GET', '')
    expect(JSON.stringify(opts)).not.toContain(RH_SECRET_KEY_64)
  })

  it('percent-encodes query values and signs the encoded string it transmits', async () => {
    bodyToReturn = {
      apiKey: 'rh-api-key',
      secret: RH_SEED,
      path: '/api/v1/crypto/marketdata/best_bid_ask/',
      query: { symbol: 'BTC-USD&limit=999' }
    }
    fetchMock.mockResolvedValueOnce({ results: [] })

    await robinhood(fakeEvent())
    const [url, opts] = callArgs(0)
    // A '&' inside a value stays inside the value instead of forging a second param.
    const encoded = '/api/v1/crypto/marketdata/best_bid_ask/?symbol=BTC-USD%26limit%3D999'
    expect(url).toBe(`https://trading.robinhood.com${encoded}`)
    expect(new URL(url).searchParams.get('limit')).toBeNull()
    // Byte-exactness: the signature covers the ENCODED query, which is what ships.
    assertSigned(headersOf(opts), encoded, 'GET', '')
  })

  it('signs the exact JSON body string it transmits on an order POST', async () => {
    const order = { symbol: 'BTC-USD', side: 'buy', type: 'market', market_order_config: { asset_quantity: '0.001' } }
    bodyToReturn = { apiKey: 'rh-api-key', secret: RH_SEED, path: '/api/v1/crypto/trading/orders/', method: 'post', body: order }
    fetchMock.mockResolvedValueOnce({ id: 'ord-1' })

    await robinhood(fakeEvent())
    const [url, opts] = callArgs(0)
    expect(url).toBe('https://trading.robinhood.com/api/v1/crypto/trading/orders/')
    expect(opts.method).toBe('POST')
    // Byte-exactness: a pre-serialized STRING, not an object $fetch would re-encode.
    expect(typeof opts.body).toBe('string')
    expect(opts.body).toBe(JSON.stringify(order))
    assertSigned(headersOf(opts), '/api/v1/crypto/trading/orders/', 'POST', JSON.stringify(order))
  })

  it('signs "{}" when a non-GET carries no body', async () => {
    bodyToReturn = { apiKey: 'rh-api-key', secret: RH_SEED, path: '/api/v1/crypto/trading/orders/', method: 'POST' }
    fetchMock.mockResolvedValueOnce({ id: 'ord-2' })

    await robinhood(fakeEvent())
    const opts = callArgs(0)[1]
    expect(opts.body).toBe('{}')
    assertSigned(headersOf(opts), '/api/v1/crypto/trading/orders/', 'POST', '{}')
  })

  it('rejects a malformed private key with 400 and never calls upstream', async () => {
    bodyToReturn = { apiKey: 'rh-api-key', secret: 'not-a-real-ed25519-key', path: '/api/v1/crypto/trading/accounts/' }

    const err = await rejection(() => robinhood(fakeEvent()))
    expect(err).toMatchObject({ statusCode: 400 })
    expect((err as { statusMessage: string }).statusMessage).toContain('Robinhood private key must be the base64 Ed25519 key')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses missing credentials, bad methods and out-of-allowlist paths before any fetch', async () => {
    const missing = { statusCode: 400, statusMessage: 'Missing Robinhood API key or private key' }

    bodyToReturn = { secret: RH_SEED, path: '/api/v1/crypto/trading/accounts/' }
    await expect(robinhood(fakeEvent())).rejects.toMatchObject(missing)

    bodyToReturn = { apiKey: 'k', path: '/api/v1/crypto/trading/accounts/' }
    await expect(robinhood(fakeEvent())).rejects.toMatchObject(missing)

    bodyToReturn = { apiKey: '  ', secret: '  ', path: '/api/v1/crypto/trading/accounts/' }
    await expect(robinhood(fakeEvent())).rejects.toMatchObject(missing)

    bodyToReturn = { apiKey: 'k', secret: RH_SEED, path: '/api/v1/crypto/trading/accounts/', method: 'DELETE' }
    await expect(robinhood(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Unsupported method DELETE'
    })

    // The unofficial equities API is deliberately out of reach.
    bodyToReturn = { apiKey: 'k', secret: RH_SEED, path: '/api/v1/accounts/' }
    await expect(robinhood(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Robinhood path'
    })

    bodyToReturn = { apiKey: 'k', secret: RH_SEED, path: '/api/v1/crypto/../../oauth2/token/' }
    await expect(robinhood(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Robinhood path'
    })

    // An absolute URL is not a path — the signed host is fixed.
    bodyToReturn = { apiKey: 'k', secret: RH_SEED, path: 'https://evil.example/api/v1/crypto/trading/orders/' }
    await expect(robinhood(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Robinhood path'
    })

    bodyToReturn = { apiKey: 'k', secret: RH_SEED } // no path at all
    await expect(robinhood(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Robinhood path'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('forwards a text/plain venue error as a bounded status message', async () => {
    bodyToReturn = { apiKey: 'rh-api-key', secret: RH_SEED, path: '/api/v1/crypto/trading/accounts/' }
    fetchMock.mockRejectedValueOnce({ statusCode: 401, data: 'Timestamp is invalid.' })

    await expect(robinhood(fakeEvent())).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'Timestamp is invalid.'
    })
  })

  it('defaults to 502 when the transport fails with no status', async () => {
    bodyToReturn = { apiKey: 'rh-api-key', secret: RH_SEED, path: '/api/v1/crypto/trading/accounts/' }
    fetchMock.mockRejectedValueOnce(new Error('socket hang up'))

    await expect(robinhood(fakeEvent())).rejects.toMatchObject({ statusCode: 502, statusMessage: 'socket hang up' })
  })
})

// ---------------------------------------------------------------------------
// tastytrade
// ---------------------------------------------------------------------------

const TT_CREDS = { apiKey: '  alice@example.com  ', secret: 'hunter2' }

describe('POST /api/connections/tastytrade', () => {
  it('mints a session from login+password, then sends the token as a bare Authorization', async () => {
    bodyToReturn = { ...TT_CREDS, path: '/accounts/5WX00000/balances' }
    fetchMock.mockResolvedValueOnce({ data: { 'session-token': 'sess-1' } })
    fetchMock.mockResolvedValueOnce({ data: { 'cash-balance': '10.00' } })

    const res = await tastytrade(fakeEvent())
    expect(res).toEqual({ data: { 'cash-balance': '10.00' } })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // 1) session mint — practice is the default, so the CERT host.
    const [sessionUrl, sessionOpts] = callArgs(0)
    expect(sessionUrl).toBe('https://api.cert.tastyworks.com/sessions')
    expect(sessionOpts.method).toBe('POST')
    expect(sessionOpts.body).toEqual({ login: 'alice@example.com', password: 'hunter2', 'remember-me': false })
    expect(headersOf(sessionOpts)['User-Agent']).toBe(TASTYTRADE_USER_AGENT)

    // 2) API call — session token verbatim, NO Bearer prefix, and no password.
    const [url, opts] = callArgs(1)
    expect(url).toBe('https://api.cert.tastyworks.com/accounts/5WX00000/balances')
    expect(opts.method).toBe('GET')
    expect(opts.body).toBeUndefined()
    expect(headersOf(opts).Authorization).toBe('sess-1')
    expect(headersOf(opts)['User-Agent']).toBe(TASTYTRADE_USER_AGENT)
    expect(JSON.stringify(opts)).not.toContain('hunter2')
  })

  it('routes live to production and forwards query + body on a write', async () => {
    const order = { 'order-type': 'Limit', price: '1.00' }
    bodyToReturn = {
      ...TT_CREDS,
      environment: 'live',
      path: '/accounts/5WX00000/orders',
      method: 'post',
      query: { 'per-page': 50 },
      body: order
    }
    fetchMock.mockResolvedValueOnce({ data: { 'session-token': 'sess-live' } })
    fetchMock.mockResolvedValueOnce({ data: { order: { id: 1 } } })

    await tastytrade(fakeEvent())
    expect(callArgs(0)[0]).toBe('https://api.tastyworks.com/sessions')

    const [url, opts] = callArgs(1)
    expect(url).toBe('https://api.tastyworks.com/accounts/5WX00000/orders')
    expect(opts.method).toBe('POST')
    expect(opts.query).toEqual({ 'per-page': 50 })
    expect(opts.body).toEqual(order)
  })

  it('accepts DELETE (order cancel) on the account path', async () => {
    bodyToReturn = { ...TT_CREDS, path: '/accounts/5WX00000/orders/123', method: 'delete' }
    fetchMock.mockResolvedValueOnce({ data: { 'session-token': 'sess-1' } })
    fetchMock.mockResolvedValueOnce({ data: { id: 123, status: 'Cancelled' } })

    expect(await tastytrade(fakeEvent())).toEqual({ data: { id: 123, status: 'Cancelled' } })
    const [url, opts] = callArgs(1)
    expect(url).toBe('https://api.cert.tastyworks.com/accounts/5WX00000/orders/123')
    expect(opts.method).toBe('DELETE')
    expect(headersOf(opts).Authorization).toBe('sess-1')
  })

  it('trims the login but keeps the password byte-exact', async () => {
    // Trimming a password would silently break any account whose password has
    // leading/trailing whitespace — so only the login slot is trimmed.
    bodyToReturn = { apiKey: '  alice@example.com  ', secret: '  pw with spaces  ', path: '/customers/me' }
    fetchMock.mockResolvedValueOnce({ data: { 'session-token': 'sess-1' } })
    fetchMock.mockResolvedValueOnce({ data: {} })

    await tastytrade(fakeEvent())
    expect(callArgs(0)[1].body).toEqual({
      login: 'alice@example.com',
      password: '  pw with spaces  ',
      'remember-me': false
    })
  })

  // The session cache is process-wide; serving one login a session minted for
  // another would hand that account's data to the wrong caller.
  it('never serves one login the session minted for a different one', async () => {
    bodyToReturn = { ...TT_CREDS, path: '/customers/me' }
    fetchMock.mockResolvedValueOnce({ data: { 'session-token': 'sess-alice' } })
    fetchMock.mockResolvedValueOnce({ data: { email: 'alice@example.com' } })
    await tastytrade(fakeEvent())

    bodyToReturn = { apiKey: 'bob@example.com', secret: 'other-pw', path: '/customers/me' }
    fetchMock.mockResolvedValueOnce({ data: { 'session-token': 'sess-bob' } })
    fetchMock.mockResolvedValueOnce({ data: { email: 'bob@example.com' } })
    await tastytrade(fakeEvent())

    expect(fetchMock).toHaveBeenCalledTimes(4) // a second mint, not a cache hit
    expect((callArgs(2)[1].body as Record<string, unknown>).login).toBe('bob@example.com')
    expect(headersOf(callArgs(1)[1]).Authorization).toBe('sess-alice')
    expect(headersOf(callArgs(3)[1]).Authorization).toBe('sess-bob')
  })

  it('never hands the minted session token back to the caller', async () => {
    bodyToReturn = { ...TT_CREDS, path: '/customers/me' }
    fetchMock.mockResolvedValueOnce({ data: { 'session-token': SENTINEL } })
    fetchMock.mockResolvedValueOnce({ data: { email: 'alice@example.com' } })

    const res = await tastytrade(fakeEvent())
    expect(res).toEqual({ data: { email: 'alice@example.com' } })
    expect(JSON.stringify(res)).not.toContain(SENTINEL)
    // …it only ever travels UP, as the Authorization header of the venue call.
    expect(headersOf(callArgs(1)[1]).Authorization).toBe(SENTINEL)
  })

  it('re-mints the session once when the cached one is rejected (401)', async () => {
    bodyToReturn = { ...TT_CREDS, path: '/customers/me/accounts' }
    fetchMock.mockResolvedValueOnce({ data: { 'session-token': 'sess-old' } })
    fetchMock.mockRejectedValueOnce({ statusCode: 401 })
    fetchMock.mockResolvedValueOnce({ data: { 'session-token': 'sess-new' } })
    fetchMock.mockResolvedValueOnce({ data: { items: [] } })

    expect(await tastytrade(fakeEvent())).toEqual({ data: { items: [] } })
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(headersOf(callArgs(1)[1]).Authorization).toBe('sess-old')
    expect(headersOf(callArgs(3)[1]).Authorization).toBe('sess-new')
  })

  it('re-mints exactly once — a retry that 401s again fails instead of looping', async () => {
    const unauthorized = { statusCode: 401, data: { error: { message: 'Session expired' } } }
    bodyToReturn = { ...TT_CREDS, path: '/customers/me' }
    fetchMock.mockResolvedValueOnce({ data: { 'session-token': 'sess-old' } })
    fetchMock.mockRejectedValueOnce(unauthorized)
    fetchMock.mockResolvedValueOnce({ data: { 'session-token': 'sess-new' } })
    fetchMock.mockRejectedValueOnce(unauthorized)

    await expect(tastytrade(fakeEvent())).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'Session expired'
    })
    expect(fetchMock).toHaveBeenCalledTimes(4) // 2 mints + 2 calls, then it stops
  })

  it('explains the cert-vs-production trap when the login is rejected', async () => {
    bodyToReturn = { ...TT_CREDS, path: '/customers/me' }
    fetchMock.mockRejectedValueOnce({ status: 401 })

    const err = await rejection(() => tastytrade(fakeEvent()))
    expect(err).toMatchObject({ statusCode: 401 })
    expect((err as { statusMessage: string }).statusMessage).toContain('tastytrade rejected this login')
    expect((err as { statusMessage: string }).statusMessage).toContain('SEPARATE cert credentials')
    expect(fetchMock).toHaveBeenCalledTimes(1) // the API call never happened

    // Live says the opposite thing.
    fetchMock.mockRejectedValueOnce({ status: 401 })
    bodyToReturn = { ...TT_CREDS, environment: 'live', path: '/customers/me' }
    const liveErr = await rejection(() => tastytrade(fakeEvent()))
    expect((liveErr as { statusMessage: string }).statusMessage).toContain('production logins are your real tastytrade')
  })

  it('502s when the session endpoint answers without a token', async () => {
    bodyToReturn = { ...TT_CREDS, path: '/customers/me' }
    fetchMock.mockResolvedValueOnce({ data: {} })

    await expect(tastytrade(fakeEvent())).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'tastytrade did not return a session token'
    })
  })

  it('refuses missing credentials, bad methods and out-of-allowlist paths before any fetch', async () => {
    const missing = { statusCode: 400, statusMessage: 'Missing tastytrade username or password' }

    bodyToReturn = { secret: 'pw', path: '/customers/me' }
    await expect(tastytrade(fakeEvent())).rejects.toMatchObject(missing)

    bodyToReturn = { apiKey: 'alice', path: '/customers/me' }
    await expect(tastytrade(fakeEvent())).rejects.toMatchObject(missing)

    bodyToReturn = { apiKey: '   ', secret: 'pw', path: '/customers/me' }
    await expect(tastytrade(fakeEvent())).rejects.toMatchObject(missing)

    bodyToReturn = { ...TT_CREDS, path: '/customers/me', method: 'PUT' }
    await expect(tastytrade(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Unsupported method PUT'
    })

    // The session endpoint is minted internally and NOT reachable through the proxy.
    bodyToReturn = { ...TT_CREDS, path: '/sessions' }
    await expect(tastytrade(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid tastytrade path'
    })

    bodyToReturn = { ...TT_CREDS, path: '/accounts/../sessions' }
    await expect(tastytrade(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid tastytrade path'
    })

    // An absolute URL is not a path — the host is chosen by `environment`, never by the caller.
    bodyToReturn = { ...TT_CREDS, path: 'https://evil.example/accounts/5WX00000/balances' }
    await expect(tastytrade(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid tastytrade path'
    })

    // An empty password is not a password (the login slot alone is not enough).
    bodyToReturn = { apiKey: 'alice', secret: '', path: '/customers/me' }
    await expect(tastytrade(fakeEvent())).rejects.toMatchObject(missing)

    bodyToReturn = { ...TT_CREDS } // no path at all
    await expect(tastytrade(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid tastytrade path'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps a 5xx from the venue to a bounded status and logs it once', async () => {
    bodyToReturn = { ...TT_CREDS, path: '/customers/me' }
    fetchMock.mockResolvedValueOnce({ data: { 'session-token': 'sess-1' } })
    fetchMock.mockRejectedValueOnce({ statusCode: 503, data: { error: { message: 'Service unavailable' } } })

    await expect(tastytrade(fakeEvent())).rejects.toMatchObject({
      statusCode: 503,
      statusMessage: 'Service unavailable'
    })
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('[connector-proxy:tastytrade] 503'))
  })
})

// ---------------------------------------------------------------------------
// Tradovate
// ---------------------------------------------------------------------------

const TV_CREDS = { apiKey: '  alice  ', secret: 'pw-1', cid: '  1234  ', sec: '  sec-abc  ' }

describe('POST /api/connections/tradovate', () => {
  it('exchanges the full credential set for a token, then bearer-forwards the read', async () => {
    bodyToReturn = { ...TV_CREDS, path: '/v1/account/list' }
    fetchMock.mockResolvedValueOnce({ accessToken: 'tv-token', expirationTime: '2026-01-01T00:00:00Z' })
    fetchMock.mockResolvedValueOnce([{ id: 7, name: 'DEMO' }])

    const res = await tradovate(fakeEvent())
    expect(res).toEqual([{ id: 7, name: 'DEMO' }])
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // 1) token request — practice is the default, so the DEMO host.
    const [tokenUrl, tokenOpts] = callArgs(0)
    expect(tokenUrl).toBe('https://demo.tradovateapi.com/v1/auth/accesstokenrequest')
    expect(tokenOpts.method).toBe('POST')
    const sent = tokenOpts.body as Record<string, unknown>
    expect(sent.name).toBe('alice') // trimmed
    expect(sent.password).toBe('pw-1')
    expect(sent.cid).toBe(1234) // NUMBER, not the string the client sent
    expect(sent.sec).toBe('sec-abc')
    expect(sent.appId).toBe('Nexow')
    expect(sent.appVersion).toBe('1.0')
    // deviceId is derived from a one-way hash, never the raw credential.
    expect(sent.deviceId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(String(sent.deviceId)).not.toContain('alice')

    // 2) API call — minted bearer only.
    const [url, opts] = callArgs(1)
    expect(url).toBe('https://demo.tradovateapi.com/v1/account/list')
    expect(opts.method).toBe('GET')
    expect(opts.body).toBeUndefined()
    expect(headersOf(opts).Authorization).toBe('Bearer tv-token')
    expect(JSON.stringify(opts)).not.toContain('pw-1')
  })

  it('routes live to the live host and honours a registered appId on a write', async () => {
    const order = { accountSpec: 'DEMO', action: 'Buy', symbol: 'ESZ5', orderQty: 1 }
    bodyToReturn = {
      ...TV_CREDS,
      appId: '  MyApp  ',
      environment: 'live',
      path: '/v1/order/placeorder',
      method: 'POST',
      query: { masterid: 9 },
      body: order
    }
    fetchMock.mockResolvedValueOnce({ accessToken: 'tv-live' })
    fetchMock.mockResolvedValueOnce({ orderId: 42 })

    await tradovate(fakeEvent())
    const [tokenUrl, tokenOpts] = callArgs(0)
    expect(tokenUrl).toBe('https://live.tradovateapi.com/v1/auth/accesstokenrequest')
    expect((tokenOpts.body as Record<string, unknown>).appId).toBe('MyApp')

    const [url, opts] = callArgs(1)
    expect(url).toBe('https://live.tradovateapi.com/v1/order/placeorder')
    expect(opts.method).toBe('POST')
    expect(opts.query).toEqual({ masterid: 9 })
    expect(opts.body).toEqual(order)
  })

  it('trims the username/cid/sec but keeps the password byte-exact', async () => {
    // Trimming a password would silently break any account whose password has
    // leading/trailing whitespace — so only the non-secret slots are trimmed.
    bodyToReturn = { apiKey: ' alice ', secret: '  pw 1  ', cid: ' 1234 ', sec: ' sec-abc ', path: '/v1/account/list' }
    fetchMock.mockResolvedValueOnce({ accessToken: 'tv-token' })
    fetchMock.mockResolvedValueOnce([])

    await tradovate(fakeEvent())
    const sent = callArgs(0)[1].body as Record<string, unknown>
    expect(sent.name).toBe('alice')
    expect(sent.password).toBe('  pw 1  ')
    expect(sent.cid).toBe(1234)
    expect(sent.sec).toBe('sec-abc')
  })

  // The token cache and the derived deviceId are both process-wide; two different
  // logins must never collapse onto one token or one "device".
  it('mints per credential set — different users get different tokens and deviceIds', async () => {
    bodyToReturn = { ...TV_CREDS, path: '/v1/account/list' }
    fetchMock.mockResolvedValueOnce({ accessToken: 'tv-alice' })
    fetchMock.mockResolvedValueOnce([{ id: 1 }])
    await tradovate(fakeEvent())

    bodyToReturn = { apiKey: 'bob', secret: 'pw-2', cid: '9999', sec: 'sec-xyz', path: '/v1/account/list' }
    fetchMock.mockResolvedValueOnce({ accessToken: 'tv-bob' })
    fetchMock.mockResolvedValueOnce([{ id: 2 }])
    await tradovate(fakeEvent())

    expect(fetchMock).toHaveBeenCalledTimes(4) // a second mint, not a cache hit
    const alice = callArgs(0)[1].body as Record<string, unknown>
    const bob = callArgs(2)[1].body as Record<string, unknown>
    expect(bob.name).toBe('bob')
    expect(alice.deviceId).not.toBe(bob.deviceId)
    expect(headersOf(callArgs(1)[1]).Authorization).toBe('Bearer tv-alice')
    expect(headersOf(callArgs(3)[1]).Authorization).toBe('Bearer tv-bob')
  })

  it('never hands the minted access token back to the caller', async () => {
    bodyToReturn = { ...TV_CREDS, path: '/v1/position/list' }
    fetchMock.mockResolvedValueOnce({ accessToken: SENTINEL })
    fetchMock.mockResolvedValueOnce([{ id: 3, netPos: 1 }])

    const res = await tradovate(fakeEvent())
    expect(res).toEqual([{ id: 3, netPos: 1 }])
    expect(JSON.stringify(res)).not.toContain(SENTINEL)
    expect(callArgs(1)[0]).toBe('https://demo.tradovateapi.com/v1/position/list')
    expect(headersOf(callArgs(1)[1]).Authorization).toBe(`Bearer ${SENTINEL}`) // UP only
  })

  it('surfaces the HTTP-200 errorText rejection as a 401', async () => {
    bodyToReturn = { ...TV_CREDS, path: '/v1/account/list' }
    fetchMock.mockResolvedValueOnce({ errorText: 'Incorrect username or password.' })

    await expect(tradovate(fakeEvent())).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'Tradovate rejected these credentials: Incorrect username or password.'
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('surfaces the p-ticket time penalty as a 429 with the wait time', async () => {
    bodyToReturn = { ...TV_CREDS, path: '/v1/account/list' }
    fetchMock.mockResolvedValueOnce({ 'p-ticket': 'ticket-1', 'p-time': 30 })

    const err = await rejection(() => tradovate(fakeEvent()))
    expect(err).toMatchObject({ statusCode: 429 })
    expect((err as { statusMessage: string }).statusMessage).toContain('time penalty')
    expect((err as { statusMessage: string }).statusMessage).toContain('wait 30 seconds')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('502s when the token request answers without a token', async () => {
    bodyToReturn = { ...TV_CREDS, path: '/v1/account/list' }
    fetchMock.mockResolvedValueOnce({})

    await expect(tradovate(fakeEvent())).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'Tradovate did not return an access token'
    })
  })

  it('re-mints once and retries when the token expires mid-session (401)', async () => {
    bodyToReturn = { ...TV_CREDS, path: '/v1/cashBalance/getcashbalancesnapshot', method: 'POST', body: { accountId: 7 } }
    fetchMock.mockResolvedValueOnce({ accessToken: 'tv-old' })
    fetchMock.mockRejectedValueOnce({ status: 401 })
    fetchMock.mockResolvedValueOnce({ accessToken: 'tv-new' })
    fetchMock.mockResolvedValueOnce({ totalCashValue: 1 })

    expect(await tradovate(fakeEvent())).toEqual({ totalCashValue: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(headersOf(callArgs(1)[1]).Authorization).toBe('Bearer tv-old')
    expect(headersOf(callArgs(3)[1]).Authorization).toBe('Bearer tv-new')
  })

  it('re-mints exactly once — a retry that 401s again fails instead of looping', async () => {
    const unauthorized = { status: 401, data: { errorText: 'Access token expired' }, message: 'Unauthorized' }
    bodyToReturn = { ...TV_CREDS, path: '/v1/account/list' }
    fetchMock.mockResolvedValueOnce({ accessToken: 'tv-old' })
    fetchMock.mockRejectedValueOnce(unauthorized)
    fetchMock.mockResolvedValueOnce({ accessToken: 'tv-new' })
    fetchMock.mockRejectedValueOnce(unauthorized)

    await expect(tradovate(fakeEvent())).rejects.toMatchObject({ statusCode: 401, statusMessage: 'Unauthorized' })
    expect(fetchMock).toHaveBeenCalledTimes(4) // 2 mints + 2 calls, then it stops
  })

  it('refuses missing credentials, bad methods and out-of-allowlist paths before any fetch', async () => {
    const missingLogin = { statusCode: 400, statusMessage: 'Missing Tradovate username or password' }
    const missingKey = {
      statusCode: 400,
      statusMessage: 'Missing Tradovate API key CID or secret (create one under Tradovate → API Access)'
    }

    bodyToReturn = { secret: 'pw', cid: '1', sec: 's', path: '/v1/account/list' }
    await expect(tradovate(fakeEvent())).rejects.toMatchObject(missingLogin)

    bodyToReturn = { apiKey: 'alice', cid: '1', sec: 's', path: '/v1/account/list' }
    await expect(tradovate(fakeEvent())).rejects.toMatchObject(missingLogin)

    bodyToReturn = { apiKey: 'alice', secret: 'pw', sec: 's', path: '/v1/account/list' }
    await expect(tradovate(fakeEvent())).rejects.toMatchObject(missingKey)

    bodyToReturn = { apiKey: 'alice', secret: 'pw', cid: '  ', sec: '  ', path: '/v1/account/list' }
    await expect(tradovate(fakeEvent())).rejects.toMatchObject(missingKey)

    bodyToReturn = { ...TV_CREDS, path: '/v1/account/list', method: 'DELETE' }
    await expect(tradovate(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Unsupported method DELETE'
    })

    // The auth endpoint is minted internally and NOT reachable through the proxy.
    bodyToReturn = { ...TV_CREDS, path: '/v1/auth/accesstokenrequest', method: 'POST' }
    await expect(tradovate(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Tradovate path'
    })

    bodyToReturn = { ...TV_CREDS, path: '/v1/account/../auth/accesstokenrequest' }
    await expect(tradovate(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Tradovate path'
    })

    // A near-miss on an allowlisted prefix is still a miss (startsWith, not includes).
    bodyToReturn = { ...TV_CREDS, path: '/v1/accountsomething/list' }
    await expect(tradovate(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Tradovate path'
    })

    // An absolute URL is not a path — the host is chosen by `environment`, never by the caller.
    bodyToReturn = { ...TV_CREDS, path: 'https://evil.example/v1/account/list' }
    await expect(tradovate(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Tradovate path'
    })

    // An empty password is not a password.
    bodyToReturn = { apiKey: 'alice', secret: '', cid: '1', sec: 's', path: '/v1/account/list' }
    await expect(tradovate(fakeEvent())).rejects.toMatchObject(missingLogin)

    bodyToReturn = { ...TV_CREDS } // no path at all
    await expect(tradovate(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Tradovate path'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream API failure to the status it carries', async () => {
    bodyToReturn = { ...TV_CREDS, path: '/v1/contract/find', query: { name: 'ESZ5' } }
    fetchMock.mockResolvedValueOnce({ accessToken: 'tv-token' })
    fetchMock.mockRejectedValueOnce({ statusCode: 404, data: { errorText: 'not found' }, message: 'Not Found' })

    await expect(tradovate(fakeEvent())).rejects.toMatchObject({ statusCode: 404, statusMessage: 'Not Found' })
  })
})

// ---------------------------------------------------------------------------
// Saxo Bank
// ---------------------------------------------------------------------------

describe('POST /api/connections/saxo-bank', () => {
  it('forwards the caller bearer to the SIM gateway with the query string', async () => {
    bodyToReturn = {
      apiKey: '  saxo-token  ',
      path: '/port/v1/balances',
      query: { ClientKey: 'abc123', FieldGroups: 'CalculateCashForTrading' }
    }
    fetchMock.mockResolvedValueOnce({ TotalValue: 100 })

    const res = await saxo(fakeEvent())
    expect(res).toEqual({ TotalValue: 100 })

    const [url, opts] = callArgs(0)
    expect(url).toBe('https://gateway.saxobank.com/sim/openapi/port/v1/balances?ClientKey=abc123&FieldGroups=CalculateCashForTrading')
    expect(opts.method).toBe('GET')
    expect(opts.body).toBeUndefined()
    expect(headersOf(opts).Authorization).toBe('Bearer saxo-token') // trimmed
    expect(headersOf(opts).Accept).toBe('application/json')
  })

  it('routes live to the production gateway and forwards the order body', async () => {
    const order = { AccountKey: 'k', Uic: 21, BuySell: 'Buy', Amount: 1000, OrderType: 'Market', AssetType: 'FxSpot' }
    bodyToReturn = { apiKey: 'saxo-token', environment: 'live', path: '/trade/v2/orders', method: 'post', body: order }
    fetchMock.mockResolvedValueOnce({ OrderId: '1001' })

    expect(await saxo(fakeEvent())).toEqual({ OrderId: '1001' })
    const [url, opts] = callArgs(0)
    expect(url).toBe('https://gateway.saxobank.com/openapi/trade/v2/orders')
    expect(opts.method).toBe('POST')
    expect(opts.body).toEqual(order)
  })

  it('sends an empty object when a write carries no body', async () => {
    bodyToReturn = { apiKey: 'saxo-token', path: '/ref/v1/instruments', method: 'POST' }
    fetchMock.mockResolvedValueOnce({ Data: [] })

    await saxo(fakeEvent())
    expect(callArgs(0)[1].body).toEqual({})
  })

  // Only the exact string 'live' opens the production gateway. Anything else —
  // a typo, a mis-cased 'LIVE', nothing at all — must fail SAFE to SIM, because
  // the difference is a real order against real money.
  it('routes everything that is not exactly "live" to the SIM gateway', async () => {
    for (const environment of ['practice', 'LIVE', 'Live', 'production', '', undefined]) {
      fetchMock.mockReset()
      bodyToReturn = { apiKey: 'saxo-token', environment, path: '/trade/v2/orders', method: 'POST', body: { Uic: 21 } }
      fetchMock.mockResolvedValueOnce({ OrderId: '1' })

      await saxo(fakeEvent())
      expect(callArgs(0)[0]).toBe('https://gateway.saxobank.com/sim/openapi/trade/v2/orders')
    }
  })

  it('percent-encodes query values and stringifies numbers', async () => {
    bodyToReturn = {
      apiKey: 'saxo-token',
      path: '/chart/v3/charts',
      query: { Uic: 21, Horizon: 60, FieldGroups: 'Data&AccountKey=stolen' }
    }
    fetchMock.mockResolvedValueOnce({ Data: [] })

    await saxo(fakeEvent())
    const url = new URL(callArgs(0)[0])
    expect(`${url.origin}${url.pathname}`).toBe('https://gateway.saxobank.com/sim/openapi/chart/v3/charts')
    expect(url.searchParams.get('Uic')).toBe('21') // numbers stringified
    expect(url.searchParams.get('FieldGroups')).toBe('Data&AccountKey=stolen')
    expect(url.searchParams.get('AccountKey')).toBeNull() // NOT split into a second parameter
  })

  it('refuses a missing token, bad methods and out-of-allowlist paths before any fetch', async () => {
    const missing = { statusCode: 400, statusMessage: 'Missing Saxo access token' }

    bodyToReturn = { path: '/port/v1/balances' }
    await expect(saxo(fakeEvent())).rejects.toMatchObject(missing)

    bodyToReturn = { apiKey: '   ', path: '/port/v1/balances' }
    await expect(saxo(fakeEvent())).rejects.toMatchObject(missing)

    bodyToReturn = { apiKey: 'saxo-token', path: '/port/v1/balances', method: 'PUT' }
    await expect(saxo(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Unsupported method PUT' })

    bodyToReturn = { apiKey: 'saxo-token', path: '/root/v1/sessions/capabilities' }
    await expect(saxo(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid Saxo path' })

    bodyToReturn = { apiKey: 'saxo-token', path: '/port/v1/../../oauth2/token' }
    await expect(saxo(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid Saxo path' })

    // An absolute URL is not a path — the caller cannot repoint the gateway (and
    // with it, ship its own bearer token to a host of its choosing).
    bodyToReturn = { apiKey: 'saxo-token', path: 'https://evil.example/port/v1/balances' }
    await expect(saxo(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid Saxo path' })

    bodyToReturn = { apiKey: 'saxo-token', path: '//evil.example/port/v1/balances' }
    await expect(saxo(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid Saxo path' })

    bodyToReturn = { apiKey: 'saxo-token' } // no path at all
    await expect(saxo(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid Saxo path' })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('forwards a 429 untouched so the client poll loop can back off', async () => {
    bodyToReturn = { apiKey: 'saxo-token', path: '/chart/v3/charts', query: { Uic: 21, Horizon: 60 } }
    fetchMock.mockRejectedValueOnce({ statusCode: 429, data: { Message: 'Request limit reached' } })

    await expect(saxo(fakeEvent())).rejects.toMatchObject({ statusCode: 429, statusMessage: 'Request limit reached' })
  })

  it('reduces a multi-line venue body to one bounded line instead of passing it through', async () => {
    bodyToReturn = { apiKey: 'saxo-token', path: '/port/v1/positions' }
    fetchMock.mockRejectedValueOnce({
      statusCode: 401,
      data: { Message: `Unauthorized\n<html>${'x'.repeat(5000)}</html>`, ErrorInfo: { ErrorCode: 'Unauthorized' } }
    })

    const err = await rejection(() => saxo(fakeEvent()))
    const statusMessage = (err as { statusMessage: string }).statusMessage
    expect(statusMessage).toBe('Unauthorized')
    // The venue's payload is dropped, not re-exported to the caller.
    expect((err as { data?: unknown }).data).toBeUndefined()
    expect(dumpError(err)).not.toContain('<html>')
  })
})

// ---------------------------------------------------------------------------
// The invariant that makes these routes safe to expose: the caller's credential
// goes UP to the venue and never comes back down — not in a response, and not in
// a thrown error the browser will read.
// ---------------------------------------------------------------------------

const leakCases: { venue: string; forwarded: boolean; arrange: () => void; run: () => Promise<unknown> }[] = [
  {
    venue: 'charles-schwab',
    forwarded: true,
    arrange: () => {
      bodyToReturn = { apiKey: SENTINEL, secret: SENTINEL, refreshToken: SENTINEL, path: '/trader/v1/accounts' }
      fetchMock.mockResolvedValueOnce({ access_token: 'tok' })
      rawMock.mockRejectedValueOnce({ statusCode: 403, data: { message: 'Forbidden' } })
    },
    run: () => schwab(fakeEvent())
  },
  {
    venue: 'charles-schwab (token exchange rejected)',
    forwarded: true,
    arrange: () => {
      bodyToReturn = { apiKey: SENTINEL, secret: SENTINEL, refreshToken: SENTINEL, path: '/trader/v1/accounts' }
      fetchMock.mockRejectedValueOnce({ status: 401, data: { error: 'invalid_client' } })
    },
    run: () => schwab(fakeEvent())
  },
  {
    venue: 'robinhood',
    forwarded: true,
    arrange: () => {
      bodyToReturn = { apiKey: SENTINEL, secret: RH_SEED, path: '/api/v1/crypto/trading/accounts/' }
      fetchMock.mockRejectedValueOnce({ statusCode: 401, data: 'Unauthorized.' })
    },
    run: () => robinhood(fakeEvent())
  },
  {
    venue: 'robinhood (unusable private key)',
    forwarded: false,
    arrange: () => {
      bodyToReturn = { apiKey: 'k', secret: SENTINEL, path: '/api/v1/crypto/trading/accounts/' }
    },
    run: () => robinhood(fakeEvent())
  },
  {
    venue: 'tastytrade',
    forwarded: true,
    arrange: () => {
      bodyToReturn = { apiKey: SENTINEL, secret: SENTINEL, path: '/customers/me' }
      fetchMock.mockRejectedValueOnce({ statusCode: 401 })
    },
    run: () => tastytrade(fakeEvent())
  },
  {
    venue: 'tradovate',
    forwarded: true,
    arrange: () => {
      bodyToReturn = { apiKey: SENTINEL, secret: SENTINEL, cid: '1', sec: SENTINEL, path: '/v1/account/list' }
      fetchMock.mockResolvedValueOnce({ errorText: 'Incorrect username or password.' })
    },
    run: () => tradovate(fakeEvent())
  },
  {
    venue: 'saxo-bank',
    forwarded: true,
    arrange: () => {
      bodyToReturn = { apiKey: SENTINEL, path: '/port/v1/balances' }
      fetchMock.mockRejectedValueOnce({ statusCode: 401, data: { Message: 'Unauthorized' } })
    },
    run: () => saxo(fakeEvent())
  }
]

describe('credential containment', () => {
  for (const c of leakCases) {
    it(`${c.venue}: the credential never reaches the caller-facing error`, async () => {
      c.arrange()
      const err = await rejection(c.run)
      expect(dumpError(err)).not.toContain(SENTINEL)
      // …while the venue itself DID receive it — the credential travels UP only.
      // (`forwarded: false` = the route refused before any upstream call.)
      const outbound = JSON.stringify(fetchMock.mock.calls) + JSON.stringify(rawMock.mock.calls)
      expect(outbound.includes(SENTINEL)).toBe(c.forwarded)
    })
  }

  it('Schwab success bodies carry the venue payload only', async () => {
    bodyToReturn = {
      apiKey: SENTINEL,
      secret: SENTINEL,
      refreshToken: SENTINEL,
      path: '/trader/v1/accounts/ACC1/orders',
      method: 'POST',
      body: { quantity: 1 }
    }
    fetchMock.mockResolvedValueOnce({ access_token: SENTINEL }) // even a leaky venue token stays server-side
    rawMock.mockResolvedValueOnce({ _data: '', headers: new Headers({ location: '/trader/v1/accounts/ACC1/orders/5' }) })

    const res = await schwab(fakeEvent())
    expect(res).toEqual({ location: '/trader/v1/accounts/ACC1/orders/5' })
    expect(JSON.stringify(res)).not.toContain(SENTINEL)
  })
})
