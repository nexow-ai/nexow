// @vitest-environment node
//
// Unit tests for the OANDA REST proxy `server/api/connections/oanda.post.ts`.
//
// Like the codegen route, this is a Nitro h3 handler that depends on
// auto-imported globals (`defineEventHandler`, `readBody`, `createError`,
// `$fetch`). We install them on `globalThis` before dynamically importing the
// handler:
//   - `defineEventHandler` / `createError` come from `h3` for authentic error
//     shapes.
//   - `readBody` supplies the per-test request body.
//   - `$fetch` is a vi.fn() stub: every test asserts the upstream URL / method /
//     headers / body it was called with and controls what it returns or throws.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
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
let handler: Handler

beforeAll(async () => {
  const mod = await import('~~/server/api/connections/oanda.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/oanda', () => {
  it('forwards a GET read to the practice host with auth headers and query string', async () => {
    bodyToReturn = {
      apiKey: '  tok-123  ',
      environment: 'practice',
      path: '/v3/accounts/abc/candles',
      query: { granularity: 'H1', count: 50 }
    }
    fetchMock.mockResolvedValue({ candles: [{ o: 1 }] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ candles: [{ o: 1 }] })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe(
      'https://api-fxpractice.oanda.com/v3/accounts/abc/candles?granularity=H1&count=50'
    )
    expect(opts.method).toBe('GET')
    // GET carries no body.
    expect(opts.body).toBeUndefined()
    // API key is trimmed before being put in the bearer header.
    expect((opts.headers as Record<string, string>).Authorization).toBe('Bearer tok-123')
    expect((opts.headers as Record<string, string>)['Accept-Datetime-Format']).toBe('RFC3339')
  })

  it('routes to the live host and forwards the body for write methods', async () => {
    bodyToReturn = {
      apiKey: 'tok-live',
      environment: 'live',
      path: '/v3/accounts/abc/orders',
      method: 'post',
      body: { order: { units: '100', instrument: 'EUR_USD' } }
    }
    fetchMock.mockResolvedValue({ orderFillTransaction: { id: '9' } })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ orderFillTransaction: { id: '9' } })

    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('https://api-fxtrade.oanda.com/v3/accounts/abc/orders')
    // method is upper-cased.
    expect(opts.method).toBe('POST')
    expect(opts.body).toEqual({ order: { units: '100', instrument: 'EUR_USD' } })
  })

  it('rejects a missing API key with 400 and never calls upstream', async () => {
    bodyToReturn = { path: '/v3/accounts', environment: 'practice' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing OANDA API key'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects unsupported methods and path traversal / non-/v3 paths', async () => {
    bodyToReturn = { apiKey: 't', path: '/v3/accounts', method: 'DELETE' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Unsupported method DELETE'
    })

    bodyToReturn = { apiKey: 't', path: '/v3/../secrets' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid OANDA path'
    })

    bodyToReturn = { apiKey: 't', path: '/v2/accounts' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid OANDA path'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream failure to the error code/message it carries', async () => {
    bodyToReturn = { apiKey: 't', path: '/v3/accounts/x' }
    fetchMock.mockRejectedValue({
      statusCode: 401,
      data: { errorMessage: 'Insufficient authorization' }
    })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'Insufficient authorization'
    })
  })

  it('defaults to 502 when the upstream error has no status', async () => {
    bodyToReturn = { apiKey: 't', path: '/v3/accounts/x' }
    fetchMock.mockRejectedValue(new Error('network down'))
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'network down'
    })
  })
})
