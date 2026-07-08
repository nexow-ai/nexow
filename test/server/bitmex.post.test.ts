// @vitest-environment node
//
// Unit tests for the BitMEX REST proxy `server/api/connections/bitmex.post.ts`.
// Same harness as the Binance proxy test: install the Nitro auto-imports on
// globalThis, then dynamically import the handler. `$fetch` is a stub whose call
// arguments (URL / method / headers / body) every test asserts. Signing runs for
// real (server/utils/bitmex.ts), so we assert the signed-request SHAPE (headers
// present, hex signature) rather than an exact, time-dependent signature.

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
  const mod = await import('~~/server/api/connections/bitmex.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
  resetProxyCache()
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/bitmex', () => {
  it('fetches public market data unsigned from the live host (no auth headers)', async () => {
    bodyToReturn = {
      environment: 'live',
      path: '/api/v1/trade/bucketed',
      query: { binSize: '1m', symbol: 'XBTUSD', count: 10, reverse: 'true' },
      signed: false
    }
    fetchMock.mockResolvedValue([{ timestamp: '2024-01-01T00:01:00.000Z' }])

    const res = await handler(fakeEvent())
    expect(res).toEqual([{ timestamp: '2024-01-01T00:01:00.000Z' }])

    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toMatch(/^https:\/\/www\.bitmex\.com\/api\/v1\/trade\/bucketed\?/)
    expect(url).toContain('symbol=XBTUSD')
    expect(opts.method).toBe('GET')
    const headers = opts.headers as Record<string, string>
    expect(headers['api-key']).toBeUndefined()
    expect(headers['api-signature']).toBeUndefined()
  })

  it('signs a private read to the testnet host with api-key/expires/signature', async () => {
    bodyToReturn = {
      apiKey: '  key-1  ',
      secret: 'sec',
      environment: 'practice',
      path: '/api/v1/user/margin'
    }
    fetchMock.mockResolvedValue({ account: 1, walletBalance: 0 })

    await handler(fakeEvent())
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('https://testnet.bitmex.com/api/v1/user/margin')
    expect(opts.method).toBe('GET')
    const headers = opts.headers as Record<string, string>
    expect(headers['api-key']).toBe('key-1') // trimmed
    expect(headers['api-expires']).toMatch(/^\d+$/)
    expect(headers['api-signature']).toMatch(/^[0-9a-f]{64}$/)
  })

  it('serializes a signed order body once and sends it verbatim', async () => {
    const order = { symbol: 'XBTUSD', orderQty: 100, ordType: 'Market' }
    bodyToReturn = {
      apiKey: 'k',
      secret: 's',
      environment: 'live',
      method: 'POST',
      path: '/api/v1/order',
      body: order
    }
    fetchMock.mockResolvedValue({ orderID: 'x' })

    await handler(fakeEvent())
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('https://www.bitmex.com/api/v1/order')
    expect(opts.method).toBe('POST')
    expect(opts.body).toBe(JSON.stringify(order))
    const headers = opts.headers as Record<string, string>
    expect(headers['Content-Type']).toBe('application/json')
    expect(headers['api-signature']).toMatch(/^[0-9a-f]{64}$/)
  })

  it('rejects bad methods, paths, and missing signed credentials before any call', async () => {
    bodyToReturn = { apiKey: 'k', secret: 's', path: '/api/v1/order', method: 'PUT' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Unsupported method PUT' })

    bodyToReturn = { apiKey: 'k', secret: 's', path: '/v1/order' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid BitMEX path' })

    bodyToReturn = { path: '/api/v1/user/margin' } // signed by default, no creds
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing BitMEX API key or secret'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream BitMEX error to its code/message', async () => {
    bodyToReturn = { apiKey: 'k', secret: 's', path: '/api/v1/user/margin' }
    fetchMock.mockRejectedValue({ statusCode: 401, data: { error: { message: 'Signature not valid.' } } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401, statusMessage: 'Signature not valid.' })
  })
})
