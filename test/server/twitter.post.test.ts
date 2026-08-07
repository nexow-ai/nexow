// @vitest-environment node
//
// Unit tests for the X (Twitter) API v2 proxy
// `server/api/connections/twitter.post.ts`. Same pattern as the other connector
// proxy tests: install Nitro auto-imports on globalThis, stub $fetch, and assert
// the upstream URL, the Bearer header, the path allow-list, and error mapping.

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
  const mod = await import('~~/server/api/connections/twitter.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/twitter', () => {
  it('forwards an allow-listed path as a GET with a Bearer header and params', async () => {
    bodyToReturn = {
      apiKey: '  TOKEN123  ',
      path: '/tweets/search/recent',
      params: { query: 'nexow', max_results: 10 }
    }
    fetchMock.mockResolvedValue({ data: [] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ data: [] })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, Record<string, string>>]
    expect(url).toContain('https://api.twitter.com/2/tweets/search/recent?')
    expect(url).toContain('query=nexow')
    expect(url).toContain('max_results=10')
    expect(opts.method).toBe('GET')
    // The trimmed token is attached server-side as the Bearer credential.
    expect(opts.headers!.Authorization).toBe('Bearer TOKEN123')
  })

  it('rejects a missing token with 400 and never calls upstream', async () => {
    bodyToReturn = { path: '/users/by/username/TwitterDev' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing X bearer token'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a path outside the allow-list or with traversal', async () => {
    bodyToReturn = { apiKey: 'k', path: '/dm/conversations' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid X path'
    })

    bodyToReturn = { apiKey: 'k', path: '/users/../secrets' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid X path'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream failure to the code/message it carries', async () => {
    bodyToReturn = { apiKey: 'k', path: '/users/by/username/TwitterDev' }
    fetchMock.mockRejectedValue({ statusCode: 401, data: { message: 'Unauthorized' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401, statusMessage: 'Unauthorized' })
  })
})
