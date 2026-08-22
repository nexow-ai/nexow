// @vitest-environment node
//
// Unit tests for the Binance REST proxy `server/api/connections/binance.post.ts`.
// Same harness as the OANDA proxy test: install the Nitro auto-imports on
// globalThis, then dynamically import the handler. `$fetch` is a stub whose call
// arguments (signed URL / method / headers) every test asserts. Signing runs for
// real (server/utils/binance.ts), so we assert the shape of the query string
// rather than an exact, time-dependent signature.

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
  const mod = await import('~~/server/api/connections/binance.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
  resetProxyCache()
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/binance', () => {
  it('signs a spot read to the testnet host and sets the API-key header', async () => {
    bodyToReturn = {
      apiKey: '  key-1  ',
      secret: 'sec',
      market: 'spot',
      environment: 'practice',
      path: '/api/v3/account'
    }
    fetchMock.mockResolvedValue({ balances: [] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ balances: [] })

    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toMatch(/^https:\/\/testnet\.binance\.vision\/api\/v3\/account\?/)
    expect(url).toMatch(/(^|[?&])timestamp=\d+/)
    expect(url).toMatch(/(^|[?&])recvWindow=5000/)
    expect(url).toMatch(/(^|[?&])signature=[0-9a-f]{64}/)
    expect(opts.method).toBe('GET')
    // The API key is trimmed before being put in the header.
    expect((opts.headers as Record<string, string>)['X-MBX-APIKEY']).toBe('key-1')
  })

  it('routes a live spot read to the GCP host (CloudFront-safe) and futures to fapi', async () => {
    bodyToReturn = {
      apiKey: 'k',
      secret: 's',
      market: 'spot',
      environment: 'live',
      path: '/api/v3/account'
    }
    fetchMock.mockResolvedValue({ balances: [] })
    await handler(fakeEvent())
    expect((fetchMock.mock.calls[0] as [string])[0]).toMatch(
      /^https:\/\/api-gcp\.binance\.com\/api\/v3\/account\?/
    )

    fetchMock.mockReset()
    bodyToReturn = {
      apiKey: 'k',
      secret: 's',
      market: 'futures',
      environment: 'live',
      path: '/fapi/v1/order',
      method: 'POST',
      query: { symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: 0.01 }
    }
    fetchMock.mockResolvedValue({ orderId: 1 })

    await handler(fakeEvent())
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toMatch(/^https:\/\/fapi\.binance\.com\/fapi\/v1\/order\?/)
    expect(url).toContain('symbol=BTCUSDT')
    expect(url).toContain('quantity=0.01')
    expect(opts.method).toBe('POST')
  })

  it('maps a CloudFront HTML 403 on futures to a readable 503 (not a DOCTYPE blob)', async () => {
    bodyToReturn = {
      apiKey: 'k',
      secret: 's',
      market: 'futures',
      environment: 'live',
      path: '/fapi/v2/account'
    }
    fetchMock.mockRejectedValue({
      statusCode: 403,
      data: '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN"><HTML><H1>403 ERROR</H1>'
    })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 503,
      statusMessage: expect.stringMatching(/Futures is unreachable/i)
    })
  })

  it('rejects missing credentials and a path that does not match the market', async () => {
    bodyToReturn = { market: 'spot', path: '/api/v3/account' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Binance API key'
    })

    bodyToReturn = { apiKey: 'k', market: 'spot', path: '/api/v3/account' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Binance secret key'
    })

    // A /fapi path on a spot-market request is rejected before any upstream call.
    bodyToReturn = { apiKey: 'k', secret: 's', market: 'spot', path: '/fapi/v1/order' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Binance path'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream Binance error to its code/msg', async () => {
    bodyToReturn = { apiKey: 'k', secret: 's', market: 'spot', path: '/api/v3/account' }
    fetchMock.mockRejectedValue({
      statusCode: 401,
      data: { code: -2015, msg: 'Invalid API-key, IP, or permissions for action.' }
    })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'Invalid API-key, IP, or permissions for action.'
    })
  })
})
