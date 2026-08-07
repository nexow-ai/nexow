// @vitest-environment node
//
// Wiring test for server/api/connections/openaq.post.ts — the venue that
// actually needed a dedicated proxy (header-only auth). Core proxy behaviour
// is covered once in test/server/simpleKeyedProxy.test.ts.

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
  const mod = await import('~~/server/api/connections/openaq.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/openaq', () => {
  it('sends the key as X-API-Key, never in the query string', async () => {
    bodyToReturn = { apiKey: 'mykey', path: '/v3/locations', params: { limit: 1 } }
    fetchMock.mockResolvedValue({ results: [] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ results: [] })
    const [url, opts] = fetchMock.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('https://api.openaq.org/v3/locations?limit=1')
    expect(url).not.toContain('mykey')
    expect((opts.headers as Record<string, string>)['X-API-Key']).toBe('mykey')
  })

  it('rejects a path outside /v3/', async () => {
    bodyToReturn = { apiKey: 'k', path: '/v2/locations' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
