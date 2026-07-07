// @vitest-environment node
//
// Unit tests for the Kraken REST proxy `server/api/connections/kraken.post.ts`.
// Same harness as the other connector proxy tests: install the Nitro auto-imports
// on globalThis, then dynamically import the handler. `$fetch` is a stub whose call
// arguments (URL / method / headers / body) every test asserts. Signing runs for
// real (server/utils/kraken.ts), so we assert the shape of the signed request
// rather than an exact, nonce-dependent signature.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { resetProxyCache } from '~~/server/utils/proxyCache'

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
let handler: Handler

beforeAll(async () => {
  const mod = await import('~~/server/api/connections/kraken.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
  resetProxyCache()
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/kraken', () => {
  it('reads public OHLC unsigned via GET and unwraps result', async () => {
    bodyToReturn = { path: '/0/public/OHLC', query: { pair: 'XBTUSD', interval: 60 }, signed: false }
    fetchMock.mockResolvedValue({ error: [], result: { XXBTZUSD: [[1, '1', '2', '0', '1', '1', '1', 1]], last: 1 } })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ XXBTZUSD: [[1, '1', '2', '0', '1', '1', '1', 1]], last: 1 })

    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown> | undefined]
    expect(url).toBe('https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=60')
    // A public GET carries no method override / credentials.
    expect(opts).toBeUndefined()
  })

  it('signs a private call: POST, nonce in the body, API-Key + API-Sign headers', async () => {
    bodyToReturn = { apiKey: '  pub-key  ', secret: 'c2VjcmV0', path: '/0/private/Balance' }
    fetchMock.mockResolvedValue({ error: [], result: { ZUSD: '100.0' } })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ ZUSD: '100.0' })

    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('https://api.kraken.com/0/private/Balance')
    expect(opts.method).toBe('POST')
    expect(String(opts.body)).toMatch(/(^|&)nonce=\d+/)
    const headers = opts.headers as Record<string, string>
    expect(headers['API-Key']).toBe('pub-key') // trimmed
    expect(headers['API-Sign']).toMatch(/.+/)
    expect(headers['Content-Type']).toBe('application/x-www-form-urlencoded')
  })

  it('rejects bad paths and missing credentials before calling upstream', async () => {
    bodyToReturn = { path: '/0/private/Balance/../../etc', signed: false }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid Kraken path' })

    bodyToReturn = { path: '/0/other/Thing', signed: false }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid Kraken path' })

    // Signed call missing the key.
    bodyToReturn = { secret: 'c2VjcmV0', path: '/0/private/Balance' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Missing Kraken API key' })

    // A signed flag pointed at a public path is refused.
    bodyToReturn = { apiKey: 'k', secret: 'c2VjcmV0', path: '/0/public/OHLC' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Signed Kraken calls must target /0/private/'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('turns a non-empty Kraken error array into a thrown error', async () => {
    bodyToReturn = { apiKey: 'k', secret: 'c2VjcmV0', path: '/0/private/Balance' }
    fetchMock.mockResolvedValue({ error: ['EAPI:Invalid key'], result: {} })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'EAPI:Invalid key' })
  })
})

describe('POST /api/connections/kraken (futures)', () => {
  it('reads public charts unsigned via GET on the live host', async () => {
    bodyToReturn = { market: 'futures', path: '/api/charts/v1/trade/PF_XBTUSD/1h', query: { from: 1, to: 2 }, signed: false }
    fetchMock.mockResolvedValue({ candles: [{ time: 1000 }] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ candles: [{ time: 1000 }] })

    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown> | undefined]
    expect(url).toBe('https://futures.kraken.com/api/charts/v1/trade/PF_XBTUSD/1h?from=1&to=2')
    expect(opts).toBeUndefined()
  })

  it('signs a private POST with APIKey/Nonce/Authent headers and routes demo to the demo host', async () => {
    bodyToReturn = {
      market: 'futures',
      environment: 'demo',
      apiKey: '  fk  ',
      secret: 'c2VjcmV0',
      path: '/derivatives/api/v3/sendorder',
      method: 'POST',
      query: { orderType: 'mkt', symbol: 'PF_XBTUSD', side: 'buy', size: 1 }
    }
    fetchMock.mockResolvedValue({ result: 'success', sendStatus: { order_id: 'x' } })

    await handler(fakeEvent())
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('https://demo-futures.kraken.com/derivatives/api/v3/sendorder')
    expect(opts.method).toBe('POST')
    expect(String(opts.body)).toBe('orderType=mkt&symbol=PF_XBTUSD&side=buy&size=1')
    const headers = opts.headers as Record<string, string>
    expect(headers.APIKey).toBe('fk') // trimmed
    expect(headers.Nonce).toMatch(/^\d+$/)
    expect(headers.Authent).toMatch(/.+/)
  })

  it('rejects a signed futures call outside /derivatives and maps result:error', async () => {
    bodyToReturn = { market: 'futures', apiKey: 'k', secret: 'c2VjcmV0', path: '/api/charts/v1/trade/PF_XBTUSD/1h' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Signed Kraken Futures calls must target /derivatives/api/v3/'
    })

    bodyToReturn = { market: 'futures', apiKey: 'k', secret: 'c2VjcmV0', path: '/derivatives/api/v3/accounts' }
    fetchMock.mockResolvedValue({ result: 'error', error: 'apiLimitExceeded' })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'apiLimitExceeded' })
  })
})
