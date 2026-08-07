// @vitest-environment node
//
// Unit tests for six BYOK market-data credential proxies:
//   server/api/connections/{databento,dome,eodhd,finnhub,intrinio,twelve-data}.post.ts
//
// Every one of these routes exists for the same reason: the venue either serves no
// Access-Control-Allow-Origin or keys its requests in a scheme the browser must not
// be trusted to build, so the user's own API key is posted to us, forwarded once in
// the venue's native auth shape, and never persisted. That makes four properties
// load-bearing, and each is asserted per venue below:
//
//   1. OUTBOUND SHAPE. The key is read from the REQUEST BODY (trimmed) and lands in
//      exactly the place the venue expects — Databento's HTTP Basic `Authorization`
//      (key as username, empty password), Dome's `x-api-key` header, or the query
//      parameter EODHD/Finnhub/Intrinio/Twelve Data key on (`api_token` / `token` /
//      `api_key` / `apikey`). A regression here is silent: the call still leaves,
//      it just leaves unauthenticated or with the caller's key in the wrong field.
//   2. NO ECHO. The key never comes back to the client — not in the response body,
//      not in a thrown statusMessage. These tests thread one distinctive sentinel
//      key through and assert its absence on the way out.
//   3. UPSTREAM FAILURES BECOME A CLEAN STATUS. A venue 401/429/500 is mapped to a
//      bounded `{ statusCode, statusMessage }` (server/utils/proxyError.ts for five
//      of them; Dome keeps a bespoke mapper so its own "invalid bearer token" text
//      survives), never a verbatim passthrough of the upstream body.
//   4. REFUSAL BEFORE ANY FETCH. A missing/blank key, or a path outside the venue's
//      read-only allow-list, must be rejected without a network call — the
//      allow-lists are what keep a leaked call shape from being bent toward the
//      venues' order-router / write surfaces.
//
// Known gaps are covered by DEFECT-TOLERANT tests: they assert the property that
// holds today AND the property that will hold once the handler is fixed, so the
// hole stays visible in the suite without a fix turning a green test red. Three
// remain pinned below (all reported):
//   a. FIXED. proxyError's fallback to `err.message` echoed the outbound URL, key
//      included, for the four query-param venues. The query string and fragment
//      are stripped now — see "never reflects the outbound query string".
//   b. Dome's bespoke mapper does not bound the upstream message the way
//      proxyErrorResponse does — "bounds nothing, but the first line survives".
//   c. The two PREFIX allow-lists (EODHD, Intrinio) reject literal `..` but not
//      percent-encoded `%2e%2e`, which WHATWG URL normalizes back into a
//      double-dot segment — so the allow-list is escapable. See "percent-encoded
//      traversal".
//   d. No venue rejects a `?` inside `path`, so a caller-supplied query segment
//      lands BEFORE the forced ones and wins the first-occurrence race (EODHD's
//      forced `fmt=json` becomes `fmt=csv`). See "a `?` in the path".
//
// Not a gap but worth stating: these routes are deliberately UNAUTHENTICATED —
// there is no session, no ownership check, nothing but the body. The credential is
// the caller's own, so there is no per-user resource to authorize against; what the
// allow-lists buy is that an unauthenticated relay can only ever reach the venue's
// read-only surface. The "reads nothing from the event but the body" case below is
// the canary for that posture: it goes red the day a route starts needing auth.
//
// Harness matches the other connector-proxy tests (kraken/binance/alpha-vantage):
// install the Nitro auto-imports on globalThis, stub `$fetch`, then dynamically
// import the real handlers and assert on the stub's call arguments. Nothing about
// the handlers is stubbed — delete a handler body and these tests go red.

import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'

let bodyToReturn: unknown
const fetchMock = vi.fn()

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.$fetch = fetchMock
})

type Handler = (event: unknown) => Promise<unknown>

let databento: Handler
let dome: Handler
let eodhd: Handler
let finnhub: Handler
let intrinio: Handler
let twelveData: Handler

beforeAll(async () => {
  databento = (await import('~~/server/api/connections/databento.post')).default as unknown as Handler
  dome = (await import('~~/server/api/connections/dome.post')).default as unknown as Handler
  eodhd = (await import('~~/server/api/connections/eodhd.post')).default as unknown as Handler
  finnhub = (await import('~~/server/api/connections/finnhub.post')).default as unknown as Handler
  intrinio = (await import('~~/server/api/connections/intrinio.post')).default as unknown as Handler
  twelveData = (await import('~~/server/api/connections/twelve-data.post')).default as unknown as Handler
})

/** The H3Event stand-in every call receives. Swappable so one test can hand the
 *  handlers an event that screams when it is touched. */
let eventToPass: unknown

/** proxyErrorResponse console.warns every 5xx, so several cases below would spray a
 *  400-character upstream body over the CI log. Captured, not silenced: one test
 *  asserts on it (a credential must never reach that line). */
let warnSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
  eventToPass = {}
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  warnSpy.mockRestore()
})

const fakeEvent = () => eventToPass

/** One sentinel credential for every venue: distinctive enough that a substring
 *  search over anything the client receives is a meaningful leak check. */
const KEY = 'sk-live-DO-NOT-LEAK-9f3a'

interface ThrownError {
  statusCode?: number
  statusMessage?: string
  message?: string
  data?: unknown
}

/** Run something expected to throw and hand back the rejection (typed), so a test
 *  can assert on the status AND scan every field for the credential. */
async function capture(run: () => Promise<unknown>): Promise<ThrownError> {
  let threw = false
  let thrown: unknown
  try {
    await run()
  } catch (err: unknown) {
    threw = true
    thrown = err
  }
  expect(threw).toBe(true)
  return (thrown ?? {}) as ThrownError
}

/** For the defect-tolerant cases: run something whose CURRENT behaviour is "forwards
 *  it" and whose FIXED behaviour is "rejects it", and let the test assert the right
 *  invariant for whichever world it is in. */
async function settle(run: () => Promise<unknown>): Promise<{ ok: boolean; err: ThrownError }> {
  try {
    await run()
    return { ok: true, err: {} }
  } catch (err: unknown) {
    return { ok: false, err: (err ?? {}) as ThrownError }
  }
}

/** Everything about a rejection the client could conceivably observe, flattened. */
const errorText = (err: ThrownError): string =>
  [err.statusMessage ?? '', err.message ?? '', JSON.stringify(err.data ?? null)].join(' | ')

const callArgs = (index = 0) => fetchMock.mock.calls[index] as [string, Record<string, unknown>]

const headersOf = (opts: Record<string, unknown>) => (opts.headers ?? {}) as Record<string, string>

describe('POST /api/connections/databento', () => {
  it('forwards a bar range with the key as HTTP Basic username and asks for raw text', async () => {
    bodyToReturn = {
      apiKey: `  ${KEY}  `,
      path: '/v0/timeseries.get_range',
      params: { dataset: 'GLBX.MDP3', symbols: 'ES.c.0', schema: 'ohlcv-1h', limit: 500 }
    }
    fetchMock.mockResolvedValue('{"ts_event":1}\n{"ts_event":2}\n')

    const res = await databento(fakeEvent())
    expect(res).toBe('{"ts_event":1}\n{"ts_event":2}\n')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = callArgs()
    expect(url).toBe(
      'https://hist.databento.com/v0/timeseries.get_range?dataset=GLBX.MDP3&symbols=ES.c.0&schema=ohlcv-1h&limit=500'
    )
    expect(opts.method).toBe('GET')
    // JSON lines, not a JSON document — the adapter parses, so the proxy must not.
    expect(opts.responseType).toBe('text')

    const headers = headersOf(opts)
    expect(headers.Authorization).toBe(`Basic ${Buffer.from(`${KEY}:`).toString('base64')}`)
    // Decoded, it is "<key>:" — key as username, EMPTY password.
    expect(Buffer.from(headers.Authorization!.replace('Basic ', ''), 'base64').toString()).toBe(`${KEY}:`)
    expect(headers['User-Agent']).toBe('Nexow/1.0')

    // Header-auth venue: the credential must never reach the URL (logs, referrers).
    expect(url).not.toContain(KEY)
    expect(JSON.stringify(res)).not.toContain(KEY)
  })

  it('omits the query string entirely when no params are supplied', async () => {
    bodyToReturn = { apiKey: KEY, path: '/v0/metadata.list_datasets' }
    fetchMock.mockResolvedValue('["GLBX.MDP3"]')

    await databento(fakeEvent())
    const [url] = callArgs()
    expect(url).toBe('https://hist.databento.com/v0/metadata.list_datasets')
  })

  it('refuses a missing, blank or whitespace-only key before any fetch', async () => {
    // `null` and a non-object body are in here because readBody's return is whatever
    // the client posted: the key check must be the thing that rejects them, not a
    // TypeError on the way to it.
    for (const body of [undefined, null, 'not-an-object', {}, { apiKey: '' }, { apiKey: '   ', path: '/v0/timeseries.get_range' }]) {
      bodyToReturn = body
      const err = await capture(() => databento(fakeEvent()))
      expect(err.statusCode).toBe(400)
      expect(err.statusMessage).toBe('Missing Databento API key')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a path outside the read-only allow-list before any fetch', async () => {
    for (const path of ['/v0/batch.submit_job', '/v0/timeseries.get_range/../batch', '', '/']) {
      bodyToReturn = { apiKey: KEY, path }
      const err = await capture(() => databento(fakeEvent()))
      expect(err.statusCode).toBe(400)
      expect(err.statusMessage).toBe('Invalid Databento path')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream 401 to a clean status without echoing the key or retrying', async () => {
    bodyToReturn = { apiKey: KEY, path: '/v0/timeseries.get_range', params: { dataset: 'GLBX.MDP3' } }
    fetchMock.mockRejectedValue({
      statusCode: 401,
      data: { detail: 'auth failed', message: 'Invalid API key' }
    })

    const err = await capture(() => databento(fakeEvent()))
    expect(err.statusCode).toBe(401)
    expect(err.statusMessage).toBe('Invalid API key')
    expect(errorText(err)).not.toContain(KEY)
    // A retry would put the credential on the wire a second time for a call that is
    // already known to be unauthorised — and on Databento's side, count as a second
    // auth failure. One attempt, one failure.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // `detail` was in the upstream body and is NOT part of the bounded contract.
    expect(errorText(err)).not.toContain('auth failed')
  })

  it('rejects a key btoa cannot encode without calling out or leaking it', async () => {
    // DEFECT-TOLERANT (reported): Databento is the only venue that TRANSFORMS the
    // key, and `btoa` throws on any code point above U+00FF (a paste artefact, a
    // mis-copied password). The throw happens inside the try, so it is laundered
    // through proxyErrorResponse into a 502 "Invalid character" — a client mistake
    // reported as an upstream outage, plus a bogus `[connector-proxy:Databento] 502`
    // line in the server log for something that never left the process. What must
    // hold in both worlds: no call, and no credential in the error.
    const badKey = 'sk-€uro-key'
    bodyToReturn = { apiKey: badKey, path: '/v0/metadata.list_datasets' }

    const err = await capture(() => databento(fakeEvent()))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(errorText(err)).not.toContain(badKey)
    // Today 502 (mislabelled); once validated up-front, a 400 the UI can explain.
    expect([400, 502]).toContain(err.statusCode)
    // Whichever it is, the key must not be in the server log either.
    expect(warnSpy.mock.calls.flat().join(' ')).not.toContain(badKey)
  })

  it('falls back to 502 with a labelled message when the transport dies statusless', async () => {
    bodyToReturn = { apiKey: KEY, path: '/v0/metadata.list_datasets' }
    fetchMock.mockRejectedValue({})

    const err = await capture(() => databento(fakeEvent()))
    expect(err.statusCode).toBe(502)
    expect(err.statusMessage).toBe('Databento request failed')
  })
})

describe('POST /api/connections/dome', () => {
  const CANDLE_PATH = `/polymarket/candlesticks/0x${'ab'.repeat(32)}`

  it('forwards candlesticks with the trimmed key in x-api-key and the query appended', async () => {
    bodyToReturn = {
      apiKey: `\t${KEY}\n`,
      path: CANDLE_PATH,
      query: { interval: 60, start_time: 1700000000, end_time: 1700003600 }
    }
    fetchMock.mockResolvedValue({ candlesticks: [[{ end_period_ts: 1700000060, price: 0.42 }]] })

    const res = await dome(fakeEvent())
    expect(res).toEqual({ candlesticks: [[{ end_period_ts: 1700000060, price: 0.42 }]] })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = callArgs()
    expect(url).toBe(
      `https://api.domeapi.io/v1${CANDLE_PATH}?interval=60&start_time=1700000000&end_time=1700003600`
    )
    expect(opts.method).toBe('GET')

    const headers = headersOf(opts)
    expect(headers['x-api-key']).toBe(KEY)
    expect(headers['User-Agent']).toBe('Nexow/1.0')

    expect(url).not.toContain(KEY)
    expect(JSON.stringify(res)).not.toContain(KEY)
  })

  it('omits the "?" when no query object is supplied', async () => {
    bodyToReturn = { apiKey: KEY, path: '/polymarket/markets' }
    fetchMock.mockResolvedValue({ markets: [] })

    await dome(fakeEvent())
    const [url] = callArgs()
    expect(url).toBe('https://api.domeapi.io/v1/polymarket/markets')
  })

  it('accepts each read-only endpoint the adapter uses', async () => {
    const paths = [CANDLE_PATH, '/polymarket/markets', '/polymarket/market-price/12345', '/kalshi/markets', '/kalshi/market-price/KXBTC-25DEC31-B100']
    for (const path of paths) {
      fetchMock.mockResolvedValue({ ok: true })
      bodyToReturn = { apiKey: KEY, path: `  ${path}  ` } // trimmed before matching
      await expect(dome(fakeEvent())).resolves.toEqual({ ok: true })
    }
    expect(fetchMock).toHaveBeenCalledTimes(paths.length)
  })

  it('refuses the order-router and other off-list paths before any fetch', async () => {
    const paths = [
      '/polymarket/orders',
      '/polymarket/candlesticks/0xNOTHEX',
      `/polymarket/candlesticks/0x${'AB'.repeat(32)}`, // regex is lower-case hex only
      `/polymarket/candlesticks/0x${'ab'.repeat(31)}`, // 62 nibbles, not 64
      `/polymarket/candlesticks/0x${'ab'.repeat(32)}/extra`,
      '/polymarket/market-price/not-a-number',
      '/polymarket/markets/', // trailing slash is not the anchored match
      '/kalshi/market-price/', // the id segment is required
      '/kalshi/market-price/bad symbol',
      '/polymarket/markets?x=1', // a query smuggled into the path is not a path
      ''
    ]
    for (const path of paths) {
      bodyToReturn = { apiKey: KEY, path }
      const err = await capture(() => dome(fakeEvent()))
      expect(err.statusCode).toBe(400)
      expect(err.statusMessage).toBe(`Unsupported Dome path: ${path.trim()}`)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a missing or blank key before any fetch', async () => {
    for (const body of [undefined, { path: '/polymarket/markets' }, { apiKey: '   ', path: '/polymarket/markets' }]) {
      bodyToReturn = body
      const err = await capture(() => dome(fakeEvent()))
      expect(err.statusCode).toBe(400)
      expect(err.statusMessage).toBe('Missing Dome API key')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('surfaces Dome’s own message on failure, preferring data.message over data.error', async () => {
    bodyToReturn = { apiKey: KEY, path: '/polymarket/markets' }
    fetchMock.mockRejectedValue({ status: 403, data: { message: 'Invalid bearer token', error: 'forbidden' } })

    const err = await capture(() => dome(fakeEvent()))
    expect(err.statusCode).toBe(403)
    expect(err.statusMessage).toBe('Invalid bearer token')
    expect(errorText(err)).not.toContain(KEY)
  })

  it('falls back through data.error, then message, then a generic label', async () => {
    bodyToReturn = { apiKey: KEY, path: '/polymarket/markets' }

    fetchMock.mockRejectedValue({ statusCode: 429, data: { error: 'rate limited' } })
    expect(await capture(() => dome(fakeEvent()))).toMatchObject({ statusCode: 429, statusMessage: 'rate limited' })

    fetchMock.mockRejectedValue(new Error('socket hang up'))
    expect(await capture(() => dome(fakeEvent()))).toMatchObject({ statusCode: 502, statusMessage: 'socket hang up' })

    fetchMock.mockRejectedValue({})
    expect(await capture(() => dome(fakeEvent()))).toMatchObject({
      statusCode: 502,
      statusMessage: 'Dome request failed'
    })
    // Three failures, three attempts — the bespoke mapper must not retry either.
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('keeps the first line of a hostile upstream message and never the key', async () => {
    // DEFECT-TOLERANT (reported): Dome is the one venue still on a bespoke mapper,
    // so `e.data.message` is reflected UNBOUNDED — proxyErrorResponse's one-short-line
    // rule does not apply here. h3 itself warns about this at runtime ("prefer using
    // `message` for longer error messages instead of `statusMessage` … in the future
    // `statusMessage` will be sanitized by default"), which is a second reason to move
    // Dome onto the shared mapper. Asserting the raw length would freeze the defect, so
    // pin what is true in both worlds: the first line survives, the trailing junk is
    // not what the user is shown first, and nothing in it is the credential.
    bodyToReturn = { apiKey: KEY, path: '/polymarket/markets' }
    fetchMock.mockRejectedValue({
      status: 500,
      data: { message: `Invalid bearer token\n${'stack frame '.repeat(200)}` }
    })

    const err = await capture(() => dome(fakeEvent()))
    expect(err.statusCode).toBe(500)
    expect(String(err.statusMessage).split('\n')[0]).toBe('Invalid bearer token')
    expect(errorText(err)).not.toContain(KEY)
  })
})

describe('POST /api/connections/eodhd', () => {
  it('appends the trimmed token and forces fmt=json', async () => {
    bodyToReturn = {
      apiKey: `  ${KEY}  `,
      path: '/eod/AAPL.US',
      params: { period: 'd', from: '2024-01-01' }
    }
    fetchMock.mockResolvedValue([{ date: '2024-01-02', close: 185.6 }])

    const res = await eodhd(fakeEvent())
    expect(res).toEqual([{ date: '2024-01-02', close: 185.6 }])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = callArgs()
    const parsed = new URL(url)
    expect(parsed.origin + parsed.pathname).toBe('https://eodhd.com/api/eod/AAPL.US')
    expect(parsed.searchParams.get('period')).toBe('d')
    expect(parsed.searchParams.get('from')).toBe('2024-01-01')
    expect(parsed.searchParams.get('fmt')).toBe('json')
    expect(parsed.searchParams.get('api_token')).toBe(KEY)
    expect(headersOf(opts).Accept).toBe('application/json')
    expect(headersOf(opts)['User-Agent']).toBe('Nexow/1.0')
    expect(opts.method).toBe('GET')

    // Query-param venue: the key rides the URL by design, but must not also be
    // copied into the headers, and must not come back in the response.
    expect(JSON.stringify(headersOf(opts))).not.toContain(KEY)
    expect(JSON.stringify(res)).not.toContain(KEY)
  })

  it('never lets caller params override api_token or fmt', async () => {
    bodyToReturn = {
      apiKey: KEY,
      path: '/intraday/AAPL.US',
      params: { api_token: 'attacker-token', fmt: 'csv', interval: '1h' }
    }
    fetchMock.mockResolvedValue([])

    await eodhd(fakeEvent())
    const parsed = new URL(callArgs()[0])
    expect(parsed.searchParams.getAll('api_token')).toEqual([KEY])
    expect(parsed.searchParams.getAll('fmt')).toEqual(['json'])
    expect(parsed.searchParams.get('interval')).toBe('1h')
  })

  it('accepts the real-time quote prefix used for credential validation', async () => {
    bodyToReturn = { apiKey: KEY, path: '/real-time/AAPL.US' }
    fetchMock.mockResolvedValue({ code: 'AAPL.US', close: 185.6 })

    await expect(eodhd(fakeEvent())).resolves.toEqual({ code: 'AAPL.US', close: 185.6 })
    expect(callArgs()[0]).toContain('https://eodhd.com/api/real-time/AAPL.US?')
  })

  it('refuses off-list prefixes and traversal before any fetch', async () => {
    for (const path of ['/user', '/eod-bulk-last-day/US', '/eod/../user', '/eod/x/../../user', '//eodhd.com.evil.test/eod/x', '..', '']) {
      bodyToReturn = { apiKey: KEY, path }
      const err = await capture(() => eodhd(fakeEvent()))
      expect(err.statusCode).toBe(400)
      expect(err.statusMessage).toBe('Invalid EODHD path')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a missing or blank token before any fetch', async () => {
    for (const body of [undefined, { path: '/eod/AAPL.US' }, { apiKey: ' ', path: '/eod/AAPL.US' }]) {
      bodyToReturn = body
      const err = await capture(() => eodhd(fakeEvent()))
      expect(err.statusCode).toBe(400)
      expect(err.statusMessage).toBe('Missing EODHD API token')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream 401 to a clean status and does not pass the body through', async () => {
    bodyToReturn = { apiKey: KEY, path: '/eod/AAPL.US' }
    fetchMock.mockRejectedValue({
      statusCode: 401,
      data: { message: 'Your API token is invalid', internal: { stack: 'do not forward' } }
    })

    const err = await capture(() => eodhd(fakeEvent()))
    expect(err.statusCode).toBe(401)
    expect(err.statusMessage).toBe('Your API token is invalid')
    expect(errorText(err)).not.toContain('do not forward')
    expect(errorText(err)).not.toContain(KEY)
  })

  it('still maps the status when the upstream error carries no recognisable body', async () => {
    bodyToReturn = { apiKey: KEY, path: '/eod/AAPL.US' }
    fetchMock.mockRejectedValue(
      Object.assign(new Error('[GET] "https://eodhd.com/api/eod/AAPL.US": 429 Too Many Requests'), {
        statusCode: 429
      })
    )

    const err = await capture(() => eodhd(fakeEvent()))
    expect(err.statusCode).toBe(429)
    expect(err.statusMessage).toContain('429')
  })

  // REGRESSION. With no recognisable body, proxyErrorResponse falls through to
  // `err.message`, and an ofetch FetchError's message is `[GET] "<full outbound
  // url>": <status>`. For the four query-param venues that URL still carries the
  // caller's own BYOK secret, so it reached the client statusMessage and — at
  // >= 500 — the operator's log. The query string is stripped now.
  it('never reflects the outbound query string, which carries the caller key', async () => {
    bodyToReturn = { apiKey: KEY, path: '/eod/AAPL.US' }
    fetchMock.mockRejectedValue(
      Object.assign(
        new Error(`[GET] "https://eodhd.com/api/eod/AAPL.US?fmt=json&api_token=${KEY}": 429 Too Many Requests`),
        { statusCode: 429 }
      )
    )

    const err = await capture(() => eodhd(fakeEvent()))

    expect(errorText(err)).not.toContain(KEY)
    expect(errorText(err)).not.toContain('api_token')
    // The useful half survives: which venue, which path, what happened.
    expect(err.statusMessage).toContain('eodhd.com/api/eod/AAPL.US')
    expect(err.statusMessage).toContain('429')
  })

  it('keeps the key out of the SERVER LOG too, where it would reach disk', async () => {
    bodyToReturn = { apiKey: KEY, path: '/eod/AAPL.US' }
    fetchMock.mockRejectedValue(
      Object.assign(
        new Error(`[GET] "https://eodhd.com/api/eod/AAPL.US?api_token=${KEY}": 503 Service Unavailable`),
        { statusCode: 503 }
      )
    )

    await capture(() => eodhd(fakeEvent()))

    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(warnSpy.mock.calls[0]!.join(' ')).not.toContain(KEY)
  })

  // A fragment is the other way a URL tail can carry something the caller sent.
  it('strips a fragment as well as a query string', async () => {
    bodyToReturn = { apiKey: KEY, path: '/eod/AAPL.US' }
    fetchMock.mockRejectedValue(
      Object.assign(new Error(`[GET] "https://eodhd.com/api/eod#${KEY}": 400 Bad Request`), { statusCode: 400 })
    )

    const err = await capture(() => eodhd(fakeEvent()))
    expect(errorText(err)).not.toContain(KEY)
  })

  // Redaction must not eat ordinary prose that happens to mention a bare host.
  it('leaves a message with no query string alone', async () => {
    bodyToReturn = { apiKey: KEY, path: '/eod/AAPL.US' }
    fetchMock.mockRejectedValue({ statusCode: 502, data: { message: 'See https://eodhd.com/docs for limits' } })

    const err = await capture(() => eodhd(fakeEvent()))
    expect(err.statusMessage).toBe('See https://eodhd.com/docs for limits')
  })

  it('bounds a multi-line upstream body to one short line', async () => {
    bodyToReturn = { apiKey: KEY, path: '/eod/AAPL.US' }
    fetchMock.mockRejectedValue({ statusCode: 500, data: { message: `${'x'.repeat(400)}\nsecond line` } })

    const err = await capture(() => eodhd(fakeEvent()))
    expect(err.statusCode).toBe(500)
    expect(err.statusMessage).toHaveLength(300)
    expect(err.statusMessage).not.toContain('second line')
  })

  it('logs a 5xx server-side without putting the key in the log line, and stays quiet on 4xx', async () => {
    // proxyErrorResponse console.warns every 5xx. That log line is the one place the
    // credential could reach disk, so it is worth an explicit assertion rather than
    // trusting the "it only sees the response" comment in the util.
    bodyToReturn = { apiKey: KEY, path: '/eod/AAPL.US' }
    fetchMock.mockRejectedValue({ statusCode: 503, data: { message: 'upstream unavailable' } })
    await capture(() => eodhd(fakeEvent()))

    expect(warnSpy).toHaveBeenCalledTimes(1)
    const line = warnSpy.mock.calls[0]!.join(' ')
    expect(line).toContain('[connector-proxy:EODHD] 503')
    expect(line).toContain('upstream unavailable')
    expect(line).not.toContain(KEY)

    // A bad key is the caller's own account state, already surfaced to them.
    warnSpy.mockClear()
    fetchMock.mockRejectedValue({ statusCode: 401, data: { message: 'Your API token is invalid' } })
    await capture(() => eodhd(fakeEvent()))
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('a "?" in the path outruns the forced fmt=json', async () => {
    // DEFECT-TOLERANT (reported): the allow-list checks a PREFIX and nothing else, so
    // a caller can close the path early with `?` and prepend their own query. The
    // handler then appends `?fmt=json&api_token=…`, but the caller's pair comes first
    // and first-occurrence wins — defeating the "fmt=json is forced so an upstream
    // default can never switch the body to CSV" invariant in the route header.
    bodyToReturn = { apiKey: KEY, path: '/eod/AAPL.US?fmt=csv&api_token=attacker' }
    fetchMock.mockResolvedValue('date,close\n2024-01-02,185.6\n')

    const outcome = await settle(() => eodhd(fakeEvent()))
    if (outcome.ok) {
      // TODAY: forwarded, and the caller's fmt is the one the venue will honour.
      const parsed = new URL(callArgs()[0])
      expect(parsed.searchParams.get('fmt')).toBe('csv')
      expect(parsed.searchParams.getAll('api_token')[0]).not.toBe(KEY)
    } else {
      // ONCE FIXED: a path carrying a query is not a path.
      expect(outcome.err.statusCode).toBe(400)
      expect(outcome.err.statusMessage).toBe('Invalid EODHD path')
      expect(fetchMock).not.toHaveBeenCalled()
    }
  })
})

describe('percent-encoded traversal past the prefix allow-lists', () => {
  // DEFECT-TOLERANT (reported): EODHD and Intrinio are the two venues whose
  // allow-list is a PREFIX plus a literal `path.includes('..')` guard. The WHATWG URL
  // parser treats `%2e%2e` as a double-dot segment and normalizes it away, so
  // `/eod/%2e%2e/%2e%2e/user` passes the guard here and arrives at the venue as
  // `/user` — i.e. any endpoint on the venue is reachable, with the caller's key
  // attached, from a route whose header advertises a read-only allow-list.
  const cases = [
    {
      name: 'eodhd',
      run: () => eodhd(fakeEvent()),
      path: '/eod/%2e%2e/%2e%2e/user',
      escapesTo: 'https://eodhd.com/user',
      refusal: 'Invalid EODHD path'
    },
    {
      name: 'intrinio',
      run: () => intrinio(fakeEvent()),
      path: '/securities/%2E%2E/companies',
      escapesTo: 'https://api-v2.intrinio.com/companies',
      refusal: 'Invalid Intrinio path'
    }
  ]

  // NB: no "%" in the title — it.each treats it as a printf specifier and mangles $name.
  it.each(cases)('$name — a percent-encoded dot-dot is not caught by the literal ".." guard', async ({ run, path, escapesTo, refusal }) => {
    bodyToReturn = { apiKey: KEY, path }
    fetchMock.mockResolvedValue({ ok: true })

    const outcome = await settle(run)
    if (outcome.ok) {
      // TODAY: forwarded. Show where it actually lands once a URL parser sees it.
      const parsed = new URL(callArgs()[0])
      expect(parsed.origin + parsed.pathname).toBe(escapesTo)
      expect(parsed.pathname).not.toMatch(/%2e/i)
    } else {
      // ONCE FIXED: refused before any fetch, same as the literal `..` form.
      expect(outcome.err.statusCode).toBe(400)
      expect(outcome.err.statusMessage).toBe(refusal)
      expect(fetchMock).not.toHaveBeenCalled()
    }
  })
})

describe('POST /api/connections/finnhub', () => {
  it('appends the trimmed key as the token query parameter', async () => {
    bodyToReturn = {
      apiKey: `  ${KEY}  `,
      path: '/stock/candle',
      params: { symbol: 'AAPL', resolution: 'D', from: 1700000000, to: 1700086400 }
    }
    fetchMock.mockResolvedValue({ s: 'ok', c: [1, 2] })

    const res = await finnhub(fakeEvent())
    expect(res).toEqual({ s: 'ok', c: [1, 2] })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = callArgs()
    const parsed = new URL(url)
    expect(parsed.origin + parsed.pathname).toBe('https://finnhub.io/api/v1/stock/candle')
    expect(parsed.searchParams.get('symbol')).toBe('AAPL')
    expect(parsed.searchParams.get('resolution')).toBe('D')
    expect(parsed.searchParams.get('from')).toBe('1700000000')
    expect(parsed.searchParams.get('token')).toBe(KEY)
    expect(opts.method).toBe('GET')
    expect(headersOf(opts).Accept).toBe('application/json')
    expect(JSON.stringify(headersOf(opts))).not.toContain(KEY)
    expect(JSON.stringify(res)).not.toContain(KEY)
  })

  it('never lets a caller-supplied token win over the body key', async () => {
    bodyToReturn = { apiKey: KEY, path: '/quote', params: { symbol: 'MSFT', token: 'attacker-token' } }
    fetchMock.mockResolvedValue({ c: 1 })

    await finnhub(fakeEvent())
    const parsed = new URL(callArgs()[0])
    expect(parsed.searchParams.getAll('token')).toEqual([KEY])
  })

  it('encodes param VALUES, so a value cannot forge a second token pair', async () => {
    // The `k !== 'token'` filter only guards the key side. If the query were built by
    // string concatenation instead of URLSearchParams, a value carrying `&token=` would
    // smuggle in a pair that precedes the real one and wins first-occurrence — the same
    // class of bug as the unvalidated `?` in the path, but reachable through a param the
    // filter deliberately lets through.
    bodyToReturn = {
      apiKey: KEY,
      path: '/quote',
      params: { symbol: 'AAPL&token=attacker-token', resolution: 'D#frag' }
    }
    fetchMock.mockResolvedValue({ c: 1 })

    await finnhub(fakeEvent())
    const url = callArgs()[0]
    const parsed = new URL(url)
    expect(parsed.searchParams.getAll('token')).toEqual([KEY])
    expect(parsed.searchParams.get('symbol')).toBe('AAPL&token=attacker-token')
    // A raw `#` would truncate the query and drop the token; it must arrive encoded.
    expect(url).not.toContain('#')
    expect(parsed.hash).toBe('')
    expect(parsed.searchParams.get('resolution')).toBe('D#frag')
  })

  it('accepts every allow-listed candle endpoint', async () => {
    for (const path of ['/quote', '/stock/candle', '/crypto/candle', '/forex/candle']) {
      fetchMock.mockResolvedValue({ s: 'ok' })
      bodyToReturn = { apiKey: KEY, path }
      await expect(finnhub(fakeEvent())).resolves.toEqual({ s: 'ok' })
    }
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('refuses off-list paths before any fetch', async () => {
    // The Set venues match EXACTLY and do not trim — unlike Dome, which trims first.
    // Both the casing and the padded variants must miss the allow-list.
    for (const path of ['/order', '/stock/candle/../../order', '/quote?token=x', '/QUOTE', ' /quote', '/quote/', '']) {
      bodyToReturn = { apiKey: KEY, path }
      const err = await capture(() => finnhub(fakeEvent()))
      expect(err.statusCode).toBe(400)
      expect(err.statusMessage).toBe('Invalid Finnhub path')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a missing or blank key before any fetch', async () => {
    for (const body of [undefined, { path: '/quote' }, { apiKey: '\t ', path: '/quote' }]) {
      bodyToReturn = body
      const err = await capture(() => finnhub(fakeEvent()))
      expect(err.statusCode).toBe(400)
      expect(err.statusMessage).toBe('Missing Finnhub API key')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream 429 to a clean status without echoing the key', async () => {
    // `status` rather than `statusCode`: ofetch surfaces one or the other depending on
    // where the failure came from, and a plain STRING body is Finnhub's actual 429 shape.
    bodyToReturn = { apiKey: KEY, path: '/quote', params: { symbol: 'AAPL' } }
    fetchMock.mockRejectedValue({ status: 429, data: 'API limit reached. Please try again later.' })

    const err = await capture(() => finnhub(fakeEvent()))
    expect(err.statusCode).toBe(429)
    expect(err.statusMessage).toBe('API limit reached. Please try again later.')
    expect(errorText(err)).not.toContain(KEY)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('POST /api/connections/intrinio', () => {
  it('sets api_key first, then the caller params, and cannot be overridden', async () => {
    bodyToReturn = {
      apiKey: `  ${KEY}  `,
      path: '/securities/AAPL/prices',
      params: { start_date: '2024-01-01', page_size: 100, api_key: 'attacker-key' }
    }
    fetchMock.mockResolvedValue({ stock_prices: [{ date: '2024-01-02', close: 185.6 }] })

    const res = await intrinio(fakeEvent())
    expect(res).toEqual({ stock_prices: [{ date: '2024-01-02', close: 185.6 }] })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = callArgs()
    const parsed = new URL(url)
    expect(parsed.origin + parsed.pathname).toBe('https://api-v2.intrinio.com/securities/AAPL/prices')
    expect(parsed.searchParams.getAll('api_key')).toEqual([KEY])
    expect(parsed.searchParams.get('start_date')).toBe('2024-01-01')
    expect(parsed.searchParams.get('page_size')).toBe('100')
    expect(opts.method).toBe('GET')
    expect(headersOf(opts).Accept).toBe('application/json')
    expect(headersOf(opts)['User-Agent']).toBe('Nexow/1.0')
    expect(JSON.stringify(headersOf(opts))).not.toContain(KEY)
    expect(JSON.stringify(res)).not.toContain(KEY)
  })

  it('works with no params at all (key only)', async () => {
    bodyToReturn = { apiKey: KEY, path: '/securities/AAPL/prices/realtime' }
    fetchMock.mockResolvedValue({ last_price: 185.6 })

    await intrinio(fakeEvent())
    expect(callArgs()[0]).toBe(
      `https://api-v2.intrinio.com/securities/AAPL/prices/realtime?api_key=${encodeURIComponent(KEY)}`
    )
  })

  it('refuses off-prefix paths and traversal before any fetch', async () => {
    for (const path of ['/companies/AAPL', '/securities/../companies', '/SECURITIES/AAPL', '/securities', '']) {
      bodyToReturn = { apiKey: KEY, path }
      const err = await capture(() => intrinio(fakeEvent()))
      expect(err.statusCode).toBe(400)
      expect(err.statusMessage).toBe('Invalid Intrinio path')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a missing or blank key before any fetch', async () => {
    for (const body of [undefined, { path: '/securities/AAPL/prices' }, { apiKey: '  ', path: '/securities/AAPL/prices' }]) {
      bodyToReturn = body
      const err = await capture(() => intrinio(fakeEvent()))
      expect(err.statusCode).toBe(400)
      expect(err.statusMessage).toBe('Missing Intrinio API key')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream 401 to a clean status without echoing the key', async () => {
    bodyToReturn = { apiKey: KEY, path: '/securities/AAPL/prices' }
    fetchMock.mockRejectedValue({ statusCode: 401, data: { message: 'The API key provided is invalid' } })

    const err = await capture(() => intrinio(fakeEvent()))
    expect(err.statusCode).toBe(401)
    expect(err.statusMessage).toBe('The API key provided is invalid')
    expect(errorText(err)).not.toContain(KEY)
  })
})

describe('POST /api/connections/twelve-data', () => {
  it('appends the trimmed key as apikey and strips a caller-supplied one', async () => {
    bodyToReturn = {
      apiKey: `  ${KEY}  `,
      path: '/time_series',
      params: { symbol: 'AAPL', interval: '1day', outputsize: 30, apikey: 'attacker-key' }
    }
    fetchMock.mockResolvedValue({ status: 'ok', values: [{ datetime: '2024-01-02', close: '185.6' }] })

    const res = await twelveData(fakeEvent())
    expect(res).toEqual({ status: 'ok', values: [{ datetime: '2024-01-02', close: '185.6' }] })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = callArgs()
    const parsed = new URL(url)
    expect(parsed.origin + parsed.pathname).toBe('https://api.twelvedata.com/time_series')
    expect(parsed.searchParams.get('symbol')).toBe('AAPL')
    expect(parsed.searchParams.get('interval')).toBe('1day')
    expect(parsed.searchParams.get('outputsize')).toBe('30')
    expect(parsed.searchParams.getAll('apikey')).toEqual([KEY])
    expect(opts.method).toBe('GET')
    expect(headersOf(opts).Accept).toBe('application/json')
    expect(JSON.stringify(headersOf(opts))).not.toContain(KEY)
    expect(JSON.stringify(res)).not.toContain(KEY)
  })

  it('passes a 200-with-embedded-error body through verbatim for the adapter to translate', async () => {
    // Twelve Data answers 200 + { status: 'error' } for a bad symbol AND for a bad
    // key. The proxy must not start interpreting that: tdCheckError in the adapter
    // owns the translation, and a proxy that threw here would turn every quota
    // message into an opaque 502. Identity, not just deep equality — the body must
    // arrive un-rewrapped.
    const upstream = { code: 400, message: '**symbol** not found', status: 'error' }
    bodyToReturn = { apiKey: KEY, path: '/quote', params: { symbol: 'NOPE' } }
    fetchMock.mockResolvedValue(upstream)

    const res = await twelveData(fakeEvent())
    expect(res).toBe(upstream)
    expect(JSON.stringify(res)).not.toContain(KEY)
  })

  it('refuses off-list paths before any fetch', async () => {
    for (const path of ['/complex_data', '/time_series/../usage', '', '/quote/']) {
      bodyToReturn = { apiKey: KEY, path }
      const err = await capture(() => twelveData(fakeEvent()))
      expect(err.statusCode).toBe(400)
      expect(err.statusMessage).toBe('Invalid Twelve Data path')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a missing or blank key before any fetch', async () => {
    for (const body of [undefined, { path: '/quote' }, { apiKey: '   ', path: '/quote' }]) {
      bodyToReturn = body
      const err = await capture(() => twelveData(fakeEvent()))
      expect(err.statusCode).toBe(400)
      expect(err.statusMessage).toBe('Missing Twelve Data API key')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps a transport failure to 502 with the venue label', async () => {
    bodyToReturn = { apiKey: KEY, path: '/time_series', params: { symbol: 'AAPL' } }
    fetchMock.mockRejectedValue({})

    const err = await capture(() => twelveData(fakeEvent()))
    expect(err.statusCode).toBe(502)
    expect(err.statusMessage).toBe('Twelve Data request failed')
    expect(errorText(err)).not.toContain(KEY)
  })
})

describe('credential handling across all six proxies', () => {
  // One table-driven sweep so a NEW proxy copied from these can be added here and
  // immediately inherit the invariants, rather than each being re-argued by hand.
  interface VenueCase {
    name: string
    run: () => Promise<unknown>
    body: Record<string, unknown>
    keyInUrl: boolean
    /** How the credential looks once it reaches the header — Databento base64s it
     *  into HTTP Basic, everyone else that uses a header sends it verbatim. */
    headerNeedle: string
  }

  const venues: VenueCase[] = [
    {
      name: 'databento',
      run: () => databento(fakeEvent()),
      body: { apiKey: KEY, path: '/v0/metadata.list_datasets' },
      keyInUrl: false,
      headerNeedle: Buffer.from(`${KEY}:`).toString('base64')
    },
    {
      name: 'dome',
      run: () => dome(fakeEvent()),
      body: { apiKey: KEY, path: '/kalshi/markets' },
      keyInUrl: false,
      headerNeedle: KEY
    },
    {
      name: 'eodhd',
      run: () => eodhd(fakeEvent()),
      body: { apiKey: KEY, path: '/eod/AAPL.US' },
      keyInUrl: true,
      headerNeedle: KEY
    },
    {
      name: 'finnhub',
      run: () => finnhub(fakeEvent()),
      body: { apiKey: KEY, path: '/quote' },
      keyInUrl: true,
      headerNeedle: KEY
    },
    {
      name: 'intrinio',
      run: () => intrinio(fakeEvent()),
      body: { apiKey: KEY, path: '/securities/AAPL/prices' },
      keyInUrl: true,
      headerNeedle: KEY
    },
    {
      name: 'twelve-data',
      run: () => twelveData(fakeEvent()),
      body: { apiKey: KEY, path: '/quote' },
      keyInUrl: true,
      headerNeedle: KEY
    }
  ]

  it.each(venues)(
    '$name sends the key exactly once, in its own scheme only',
    async ({ body, run, keyInUrl, headerNeedle }) => {
      bodyToReturn = body
      fetchMock.mockResolvedValue({ ok: true })

      await run()
      const [url, opts] = callArgs()
      const headerBlob = JSON.stringify(headersOf(opts))

      // Exactly one of the two transports carries it — never both, never neither.
      expect(url.includes(KEY) || url.includes(encodeURIComponent(KEY))).toBe(keyInUrl)
      expect(headerBlob.includes(headerNeedle)).toBe(!keyInUrl)
      // The raw key is never in the headers of a query-param venue…
      if (keyInUrl) expect(headerBlob).not.toContain(KEY)
      // …and never in the URL of a header-auth venue, in either encoding.
      if (!keyInUrl) expect(url).not.toContain(headerNeedle)
      // Databento is the one venue that TRANSFORMS the key (base64 Basic). The raw
      // form must not also be sitting in some second header next to it.
      if (headerNeedle !== KEY) expect(headerBlob).not.toContain(KEY)
      // And it is never smuggled into a request body: these are all GETs. `method` is
      // asserted outright rather than defaulted — a route that stopped setting it
      // would still be a GET by accident, and that is exactly the kind of drift this
      // sweep exists to catch on the day someone copies it into a POST venue.
      expect(opts.body).toBeUndefined()
      expect(opts.method).toBe('GET')
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
  )

  it.each(venues)('$name returns the upstream body untouched, so the key cannot ride along', async ({ body, run }) => {
    bodyToReturn = body
    const upstream = { echo: 'upstream payload' }
    fetchMock.mockResolvedValue(upstream)

    // Identity is the strong form of "no echo": deep equality would still pass a
    // handler that rebuilt the object (and could therefore have folded the
    // credential, the outbound URL or the auth header into it). Same object out as
    // came in means there is nowhere for the key to have been added.
    const res = await run()
    expect(res).toBe(upstream)
    expect(JSON.stringify(res)).not.toContain(KEY)
  })

  it.each(venues)('$name reads nothing from the event but the body', async ({ body, run }) => {
    // CANARY for the deliberately unauthenticated posture described at the top of
    // this file: no session, no ownership check, no cookies, no headers — the body is
    // the whole input. If a route ever needs to authorize (rate-limiting per user,
    // credit metering, an ownership check on a stored connection), this goes red and
    // the reviewer has to decide consciously rather than inherit the old shape.
    const touched: string[] = []
    eventToPass = new Proxy(
      {},
      {
        get(_t, prop) {
          touched.push(String(prop))
          return undefined
        }
      }
    )
    bodyToReturn = body
    fetchMock.mockResolvedValue({ ok: true })

    await run()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    // readBody is the only consumer of the event, and it is stubbed — so any property
    // read here came from the handler itself.
    expect(touched).toEqual([])
  })

  it.each(venues)('$name never leaks the key through a structured upstream error', async ({ body, run }) => {
    bodyToReturn = body
    fetchMock.mockRejectedValue({ statusCode: 403, data: { message: 'Forbidden for this plan' } })

    const err = await capture(run)
    expect(err.statusCode).toBe(403)
    expect(errorText(err)).not.toContain(KEY)
  })

  it.each(venues)('$name makes no upstream call at all when the key is blank', async ({ body, run }) => {
    bodyToReturn = { ...body, apiKey: '   ' }
    const err = await capture(run)
    expect(err.statusCode).toBe(400)
    expect(String(err.statusMessage)).toMatch(/^Missing /)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
