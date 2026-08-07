// @vitest-environment node
//
// Unit tests for the Massive (ex Polygon.io) REST proxy
// `server/api/connections/massive.post.ts`.
//
// Same pattern as the Intrinio / Alpha Vantage proxy tests: install Nitro
// auto-imports on globalThis, stub $fetch, and assert the upstream URL, the
// path allow-list, and error mapping.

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
  const mod = await import('~~/server/api/connections/massive.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/massive', () => {
  it('forwards an aggregates GET with the trimmed key appended as apiKey', async () => {
    bodyToReturn = {
      apiKey: '  massive-key  ',
      path: '/v2/aggs/ticker/AAPL/range/1/day/1000/2000',
      params: { adjusted: 'true', sort: 'desc', limit: 300 }
    }
    fetchMock.mockResolvedValue({ status: 'OK', results: [{ t: 1, c: 2 }] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ status: 'OK', results: [{ t: 1, c: 2 }] })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toContain('https://api.massive.com/v2/aggs/ticker/AAPL/range/1/day/1000/2000?')
    expect(url).toContain('adjusted=true')
    expect(url).toContain('sort=desc')
    expect(url).toContain('limit=300')
    expect(url).toContain('apiKey=massive-key')
    expect(opts.method).toBe('GET')
  })

  it('strips a user-supplied apiKey/apikey from params so the real key wins', async () => {
    bodyToReturn = {
      apiKey: 'real',
      path: '/v2/aggs/ticker/AAPL/prev',
      params: { adjusted: 'true', apiKey: 'evil', apikey: 'evil2' }
    }
    fetchMock.mockResolvedValue({ status: 'OK' })

    await handler(fakeEvent())
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('apiKey=real')
    expect(url).not.toContain('evil')
  })

  it('allows the futures aggregates and /fed economy paths', async () => {
    fetchMock.mockResolvedValue({ status: 'OK', results: [] })

    bodyToReturn = { apiKey: 'k', path: '/futures/v1/aggs/GCJ5', params: { resolution: '1session' } }
    await handler(fakeEvent())
    expect((fetchMock.mock.calls[0] as [string])[0]).toContain('https://api.massive.com/futures/v1/aggs/GCJ5?')

    bodyToReturn = { apiKey: 'k', path: '/fed/v1/treasury-yields', params: { 'date.gte': '2026-01-01' } }
    await handler(fakeEvent())
    expect((fetchMock.mock.calls[1] as [string])[0]).toContain('https://api.massive.com/fed/v1/treasury-yields?')
  })

  it('allows the options-contracts reference path', async () => {
    bodyToReturn = {
      apiKey: 'k',
      path: '/v3/reference/options/contracts',
      params: { underlying_ticker: 'AAPL', limit: 1000 }
    }
    fetchMock.mockResolvedValue({ status: 'OK', results: [] })

    await handler(fakeEvent())
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('https://api.massive.com/v3/reference/options/contracts?')
    expect(url).toContain('underlying_ticker=AAPL')
  })

  it('rejects a missing API key with 400 and never calls upstream', async () => {
    bodyToReturn = { path: '/v2/aggs/ticker/AAPL/prev' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Massive API key'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('allows the wider read families opened for venueGet (news, reference, financials)', async () => {
    fetchMock.mockResolvedValue({ status: 'OK', results: [] })
    for (const path of ['/v2/reference/news', '/v3/reference/tickers', '/stocks/financials/v1/balance-sheets']) {
      bodyToReturn = { apiKey: 'k', path }
      await handler(fakeEvent())
    }
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('rejects a path outside the allow-list or with traversal', async () => {
    bodyToReturn = { apiKey: 'k', path: '/dashboard/api-keys' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid Massive path' })

    bodyToReturn = { apiKey: 'k', path: '/v2/aggs/../secrets' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Invalid Massive path' })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream failure to the code/message it carries', async () => {
    bodyToReturn = { apiKey: 'k', path: '/v2/aggs/ticker/AAPL/prev' }
    fetchMock.mockRejectedValue({ statusCode: 401, data: { message: 'Unknown API Key' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401, statusMessage: 'Unknown API Key' })
  })

  it('defaults to 502 when the upstream error has no status', async () => {
    bodyToReturn = { apiKey: 'k', path: '/v2/aggs/ticker/AAPL/prev' }
    fetchMock.mockRejectedValue(new Error('network down'))
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 502, statusMessage: 'network down' })
  })
})
