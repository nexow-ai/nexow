// @vitest-environment node
//
// Unit tests for the Deribit private JSON-RPC proxy
// `server/api/connections/deribit.post.ts`.
//
// Like the other connector proxies this is a Nitro h3 handler that depends on
// auto-imported globals (`defineEventHandler`, `readBody`, `createError`,
// `$fetch`), installed on `globalThis` before importing the handler. `$fetch` is a
// vi.fn() stub: the handler calls it TWICE per request (1: public/auth to mint a
// token, 2: the private method), so tests queue two `mockResolvedValueOnce`s and
// assert on both upstream calls.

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
  const mod = await import('~~/server/api/connections/deribit.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/deribit', () => {
  it('mints a token then calls the private method on the live host, returning result', async () => {
    bodyToReturn = {
      apiKey: '  client-1  ',
      secret: '  secret-1  ',
      environment: 'live',
      method: 'private/get_account_summary',
      params: { currency: 'BTC' }
    }
    fetchMock
      .mockResolvedValueOnce({ result: { access_token: 'tok-abc' } })
      .mockResolvedValueOnce({ result: { equity: 1.5, currency: 'BTC' } })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ equity: 1.5, currency: 'BTC' })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    // 1) auth: trimmed credentials in the client_credentials grant.
    const [authUrl, authOpts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(authUrl).toBe('https://www.deribit.com/api/v2/public/auth')
    expect((authOpts.body as { params: Record<string, string> }).params).toEqual({
      grant_type: 'client_credentials',
      client_id: 'client-1',
      client_secret: 'secret-1'
    })
    // 2) method call: bearer token + JSON-RPC envelope for the requested method.
    const [callUrl, callOpts] = fetchMock.mock.calls[1] as [string, Record<string, unknown>]
    expect(callUrl).toBe('https://www.deribit.com/api/v2/private/get_account_summary')
    expect((callOpts.headers as Record<string, string>).Authorization).toBe('Bearer tok-abc')
    expect(callOpts.body).toMatchObject({ method: 'private/get_account_summary', params: { currency: 'BTC' } })
  })

  it('routes to the testnet host for the practice environment', async () => {
    bodyToReturn = { apiKey: 'c', secret: 's', environment: 'practice', method: 'private/get_positions', params: {} }
    fetchMock
      .mockResolvedValueOnce({ result: { access_token: 'tok' } })
      .mockResolvedValueOnce({ result: [] })

    await handler(fakeEvent())
    expect((fetchMock.mock.calls[0] as [string, unknown])[0]).toBe('https://test.deribit.com/api/v2/public/auth')
    expect((fetchMock.mock.calls[1] as [string, unknown])[0]).toBe(
      'https://test.deribit.com/api/v2/private/get_positions'
    )
  })

  it('rejects missing credentials with 400 and never calls upstream', async () => {
    bodyToReturn = { method: 'private/get_account_summary' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Deribit client id or secret'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects non-private methods and path traversal before authenticating', async () => {
    bodyToReturn = { apiKey: 'c', secret: 's', method: 'public/ticker' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Deribit method'
    })

    bodyToReturn = { apiKey: 'c', secret: 's', method: 'private/../public/auth' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Deribit method'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('surfaces an auth failure (bad credentials) and never calls the method', async () => {
    bodyToReturn = { apiKey: 'c', secret: 'bad', method: 'private/get_account_summary' }
    // Deribit replies HTTP 400 with the JSON-RPC error envelope in the body.
    fetchMock.mockRejectedValueOnce({
      statusCode: 400,
      data: { error: { code: 13004, message: 'invalid_credentials' } }
    })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'invalid_credentials'
    })
    // Only the auth call was attempted.
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('surfaces a method-level JSON-RPC error with its reason appended', async () => {
    bodyToReturn = { apiKey: 'c', secret: 's', method: 'private/buy', params: { instrument_name: 'BTC-PERPETUAL' } }
    fetchMock
      .mockResolvedValueOnce({ result: { access_token: 'tok' } })
      .mockRejectedValueOnce({
        statusCode: 400,
        data: { error: { code: 10009, message: 'not_enough_funds', data: { reason: 'insufficient balance' } } }
      })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'not_enough_funds (insufficient balance)'
    })
  })

  it('defaults to 502 when the upstream failure carries no status or body', async () => {
    bodyToReturn = { apiKey: 'c', secret: 's', method: 'private/get_positions' }
    fetchMock.mockRejectedValueOnce(new Error('network down'))
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: 'network down'
    })
  })
})
