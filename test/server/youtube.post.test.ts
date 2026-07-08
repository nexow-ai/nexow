// @vitest-environment node
//
// Unit tests for the YouTube Data API v3 proxy
// `server/api/connections/youtube.post.ts`. Same pattern as the other connector
// proxy tests: install Nitro auto-imports on globalThis, stub $fetch, and assert
// the upstream URL, the key handling, the path allow-list, and error mapping.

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
  const mod = await import('~~/server/api/connections/youtube.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/youtube', () => {
  it('forwards an allow-listed path as a GET to the Data API with the key appended', async () => {
    bodyToReturn = { apiKey: '  KEY123  ', path: '/search', params: { part: 'snippet', q: 'nexow' } }
    fetchMock.mockResolvedValue({ items: [] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ items: [] })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toContain('https://www.googleapis.com/youtube/v3/search?')
    expect(url).toContain('q=nexow')
    expect(url).toContain('key=KEY123')
    expect(opts.method).toBe('GET')
  })

  it('strips a user-supplied key from params so the real key wins', async () => {
    bodyToReturn = { apiKey: 'REAL', path: '/videos', params: { key: 'SPOOF', part: 'id' } }
    fetchMock.mockResolvedValue({ items: [] })

    await handler(fakeEvent())
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toContain('key=REAL')
    expect(url).not.toContain('SPOOF')
  })

  it('rejects a missing key with 400 and never calls upstream', async () => {
    bodyToReturn = { path: '/search' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing YouTube API key'
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a path outside the allow-list or containing a traversal', async () => {
    bodyToReturn = { apiKey: 'k', path: '/private' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid YouTube path'
    })

    bodyToReturn = { apiKey: 'k', path: '/videos/../secret' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Invalid YouTube path'
    })

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps an upstream 403 to the code/message it carries', async () => {
    bodyToReturn = { apiKey: 'k', path: '/search' }
    fetchMock.mockRejectedValue({ statusCode: 403, data: { message: 'Forbidden' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 403, statusMessage: 'Forbidden' })
  })
})
