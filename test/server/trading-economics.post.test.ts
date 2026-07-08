// @vitest-environment node
//
// Unit tests for the Trading Economics REST proxy
// `server/api/connections/trading-economics.post.ts`.
//
// Same pattern as the Polygon / Intrinio proxy tests: install Nitro auto-imports
// on globalThis, stub $fetch, and assert the upstream URL, the path allow-list,
// and error mapping.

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
  const mod = await import('~~/server/api/connections/trading-economics.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/trading-economics', () => {
  it('forwards a markets GET with the trimmed key appended as c', async () => {
    bodyToReturn = {
      apiKey: '  client:secret  ',
      path: '/markets/historical/aapl:us',
      params: { d1: '2024-01-01', d2: '2024-01-10', f: 'json' }
    }
    fetchMock.mockResolvedValue([{ Symbol: 'AAPL:US', Date: '2024-01-02', Close: 2 }])

    const res = await handler(fakeEvent())
    expect(res).toEqual([{ Symbol: 'AAPL:US', Date: '2024-01-02', Close: 2 }])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toContain('https://api.tradingeconomics.com/markets/historical/aapl:us?')
    expect(url).toContain('d1=2024-01-01')
    expect(url).toContain('d2=2024-01-10')
    expect(url).toContain('f=json')
    // The key is appended as c (URL-encoded colon).
    expect(url).toContain('c=client%3Asecret')
    expect(opts.method).toBe('GET')
  })

  it('strips a user-supplied c from params so the real key wins', async () => {
    bodyToReturn = {
      apiKey: 'real:key',
      path: '/markets/intraday/aapl:us',
      params: { agr: '15m', c: 'evil:key' }
    }
    fetchMock.mockResolvedValue([])

    await handler(fakeEvent())
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('c=real%3Akey')
    expect(url).not.toContain('evil')
  })

  it('rejects a missing API key with 400 and never calls upstream', async () => {
    bodyToReturn = { path: '/markets/symbol/aapl:us' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing Trading Economics API key'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a path outside the allow-list or with traversal', async () => {
    bodyToReturn = { apiKey: 'k', path: '/country/mexico' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Trading Economics path'
    })

    bodyToReturn = { apiKey: 'k', path: '/markets/../secrets' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid Trading Economics path'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream failure to the code/message it carries', async () => {
    bodyToReturn = { apiKey: 'k', path: '/markets/symbol/aapl:us' }
    fetchMock.mockRejectedValue({ statusCode: 401, data: { message: 'Invalid API key' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401, statusMessage: 'Invalid API key' })
  })

  it('defaults to 502 when the upstream error has no status', async () => {
    bodyToReturn = { apiKey: 'k', path: '/markets/symbol/aapl:us' }
    fetchMock.mockRejectedValue(new Error('network down'))
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 502, statusMessage: 'network down' })
  })
})
