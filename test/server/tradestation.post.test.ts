// @vitest-environment node
//
// Unit tests for the TradeStation REST proxy `server/api/connections/tradestation.post.ts`.
//
// Like the OANDA/Deribit proxies this is a Nitro h3 handler depending on
// auto-imported globals (`defineEventHandler`, `readBody`, `createError`,
// `$fetch`), installed on `globalThis` before the handler is dynamically imported.
// Every authenticated call makes TWO upstream requests: (1) mint an access token
// from the refresh token, (2) call the v3 endpoint with that bearer token — so the
// `$fetch` stub is sequenced with mockResolvedValueOnce.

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
  const mod = await import('~~/server/api/connections/tradestation.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

const creds = { apiKey: '  client-id  ', secret: '  client-secret  ', refreshToken: '  refresh-tok  ' }

describe('POST /api/connections/tradestation', () => {
  it('mints a token then forwards a GET read to the simulator host with the bearer + query', async () => {
    bodyToReturn = {
      ...creds,
      environment: 'practice',
      path: '/v3/marketdata/barcharts/MSFT',
      query: { interval: 60, unit: 'Minute', barsback: 50 }
    }
    fetchMock.mockResolvedValueOnce({ access_token: 'access-123' }) // token mint
    fetchMock.mockResolvedValueOnce({ Bars: [{ Close: '1' }] }) // API call

    const res = await handler(fakeEvent())
    expect(res).toEqual({ Bars: [{ Close: '1' }] })

    expect(fetchMock).toHaveBeenCalledTimes(2)

    // 1) token request: trimmed credentials, form-urlencoded refresh grant.
    const [tokenUrl, tokenOpts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(tokenUrl).toBe('https://signin.tradestation.com/oauth/token')
    expect(tokenOpts.method).toBe('POST')
    expect((tokenOpts.headers as Record<string, string>)['Content-Type']).toBe('application/x-www-form-urlencoded')
    const form = new URLSearchParams(String(tokenOpts.body))
    expect(form.get('grant_type')).toBe('refresh_token')
    expect(form.get('client_id')).toBe('client-id')
    expect(form.get('client_secret')).toBe('client-secret')
    expect(form.get('refresh_token')).toBe('refresh-tok')

    // 2) API call: simulator host, query string, bearer token, no body on GET.
    const [url, opts] = fetchMock.mock.calls[1] as [string, Record<string, unknown>]
    expect(url).toBe('https://sim-api.tradestation.com/v3/marketdata/barcharts/MSFT?interval=60&unit=Minute&barsback=50')
    expect(opts.method).toBe('GET')
    expect(opts.body).toBeUndefined()
    expect((opts.headers as Record<string, string>).Authorization).toBe('Bearer access-123')
  })

  it('routes to the live host and forwards the body for write methods', async () => {
    bodyToReturn = {
      ...creds,
      environment: 'live',
      path: '/v3/orderexecution/orders',
      method: 'post',
      body: { AccountID: 'ACC1', Symbol: 'MSFT', Quantity: '10' }
    }
    fetchMock.mockResolvedValueOnce({ access_token: 'access-live' })
    fetchMock.mockResolvedValueOnce({ Orders: [{ OrderID: '9' }] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ Orders: [{ OrderID: '9' }] })

    const [url, opts] = fetchMock.mock.calls[1] as [string, Record<string, unknown>]
    expect(url).toBe('https://api.tradestation.com/v3/orderexecution/orders')
    expect(opts.method).toBe('POST')
    expect(opts.body).toEqual({ AccountID: 'ACC1', Symbol: 'MSFT', Quantity: '10' })
  })

  it('rejects missing credentials with 400 and never calls upstream', async () => {
    bodyToReturn = { apiKey: 'id', path: '/v3/brokerage/accounts' } // no secret / refresh token
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing TradeStation credentials'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects unsupported methods and path traversal / non-/v3 paths', async () => {
    bodyToReturn = { ...creds, path: '/v3/brokerage/accounts', method: 'PATCH' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Unsupported method PATCH'
    })

    bodyToReturn = { ...creds, path: '/v3/../secrets' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid TradeStation path' })

    bodyToReturn = { ...creds, path: '/v2/accounts' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid TradeStation path' })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('surfaces an OAuth token failure with its message and never calls the API', async () => {
    bodyToReturn = { ...creds, path: '/v3/brokerage/accounts' }
    fetchMock.mockRejectedValueOnce({ statusCode: 401, data: { error_description: 'invalid_grant' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401, statusMessage: 'invalid_grant' })
    // Only the token request fired; the API call never happened.
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('errors when the token endpoint returns no access_token', async () => {
    bodyToReturn = { ...creds, path: '/v3/brokerage/accounts' }
    fetchMock.mockResolvedValueOnce({})
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'TradeStation did not return an access token'
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('maps an upstream API failure to the code/message it carries', async () => {
    bodyToReturn = { ...creds, path: '/v3/brokerage/accounts/x/balances' }
    fetchMock.mockResolvedValueOnce({ access_token: 'tok' })
    fetchMock.mockRejectedValueOnce({ statusCode: 404, data: { Message: 'Account not found' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 404, statusMessage: 'Account not found' })
  })

  it('defaults to 502 when the upstream error has no status', async () => {
    bodyToReturn = { ...creds, path: '/v3/brokerage/accounts' }
    fetchMock.mockResolvedValueOnce({ access_token: 'tok' })
    fetchMock.mockRejectedValueOnce(new Error('network down'))
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 502, statusMessage: 'network down' })
  })
})
