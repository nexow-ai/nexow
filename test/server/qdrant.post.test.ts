// @vitest-environment node
//
// Unit tests for the Qdrant REST proxy `server/api/connections/qdrant.post.ts`.
// Like the other connector proxies it's a Nitro h3 handler depending on
// auto-imported globals (`defineEventHandler`, `readBody`, `createError`, `$fetch`),
// installed on `globalThis` before the handler is dynamically imported.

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
  const mod = await import('~~/server/api/connections/qdrant.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/qdrant', () => {
  it('forwards a search POST with the api-key header + JSON body', async () => {
    bodyToReturn = {
      url: 'https://xyz.cloud.qdrant.io:6333',
      apiKey: 'secret-key',
      method: 'POST',
      path: '/collections/docs/points/search',
      body: { vector: [0.1, 0.2], limit: 5 }
    }
    fetchMock.mockResolvedValueOnce({ result: [{ id: 1, score: 0.9 }], status: 'ok', time: 0.001 })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ result: [{ id: 1, score: 0.9 }], status: 'ok', time: 0.001 })

    const [url, opts] = fetchMock.mock.calls[0] as [
      string,
      { method: string; headers: Record<string, string>; body: unknown }
    ]
    expect(url).toBe('https://xyz.cloud.qdrant.io:6333/collections/docs/points/search')
    expect(opts.method).toBe('POST')
    expect(opts.headers['api-key']).toBe('secret-key')
    expect(opts.headers['Content-Type']).toBe('application/json')
    expect(opts.body).toEqual({ vector: [0.1, 0.2], limit: 5 })
  })

  it('omits the api-key header and the body for a keyless GET', async () => {
    bodyToReturn = { url: 'http://localhost:6333', method: 'GET', path: '/collections' }
    fetchMock.mockResolvedValueOnce({ result: { collections: [] } })
    await handler(fakeEvent())
    const [url, opts] = fetchMock.mock.calls[0] as [string, { method: string; headers: Record<string, string>; body: unknown }]
    expect(url).toBe('http://localhost:6333/collections')
    expect(opts.method).toBe('GET')
    expect('api-key' in opts.headers).toBe(false)
    expect(opts.body).toBeUndefined()
  })

  it('preserves a query string on the path (e.g. ?wait=true) for upserts', async () => {
    bodyToReturn = {
      url: 'http://localhost:6333',
      method: 'PUT',
      path: '/collections/docs/points?wait=true',
      body: { points: [{ id: 1, vector: [0.1] }] }
    }
    fetchMock.mockResolvedValueOnce({ result: { operation_id: 1, status: 'completed' } })
    await handler(fakeEvent())
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toBe('http://localhost:6333/collections/docs/points?wait=true')
  })

  it('rejects a disallowed method (DELETE) before any network call', async () => {
    bodyToReturn = { url: 'http://localhost:6333', method: 'DELETE', path: '/collections/docs' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a path outside the collections surface', async () => {
    bodyToReturn = { url: 'http://localhost:6333', method: 'GET', path: '/cluster' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a malformed / non-http endpoint', async () => {
    bodyToReturn = { url: 'not-a-url', method: 'GET', path: '/collections' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    bodyToReturn = { url: 'file:///etc/passwd', method: 'GET', path: '/collections' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('surfaces an upstream Qdrant error message', async () => {
    bodyToReturn = { url: 'http://localhost:6333', method: 'POST', path: '/collections/missing/points/search', body: {} }
    fetchMock.mockRejectedValueOnce({ statusCode: 404, data: { status: { error: "Collection `missing` doesn't exist" } } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 404,
      statusMessage: "Collection `missing` doesn't exist"
    })
  })
})
