// @vitest-environment node
//
// Unit tests for the Pinecone data-plane proxy
// `server/api/connections/pinecone.post.ts`. Like the other connector proxies
// it's a Nitro h3 handler depending on auto-imported globals
// (`defineEventHandler`, `readBody`, `createError`, `$fetch`), installed on
// `globalThis` before the handler is dynamically imported.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { PINECONE_API_VERSION } from '~~/server/utils/pinecone'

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
  const mod = await import('~~/server/api/connections/pinecone.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/pinecone', () => {
  it('forwards a query POST with the Api-Key + pinned version headers', async () => {
    bodyToReturn = {
      url: 'https://my-index-abc123.svc.us-east-1.pinecone.io',
      apiKey: 'secret-key',
      method: 'POST',
      path: '/query',
      body: { vector: [0.1, 0.2], topK: 5, includeMetadata: true }
    }
    fetchMock.mockResolvedValueOnce({ matches: [{ id: 'vec1', score: 0.9 }], namespace: '' })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ matches: [{ id: 'vec1', score: 0.9 }], namespace: '' })

    const [url, opts] = fetchMock.mock.calls[0] as [
      string,
      { method: string; headers: Record<string, string>; body: unknown }
    ]
    expect(url).toBe('https://my-index-abc123.svc.us-east-1.pinecone.io/query')
    expect(opts.method).toBe('POST')
    expect(opts.headers['Api-Key']).toBe('secret-key')
    expect(opts.headers['X-Pinecone-API-Version']).toBe(PINECONE_API_VERSION)
    expect(opts.headers['Content-Type']).toBe('application/json')
    expect(opts.body).toEqual({ vector: [0.1, 0.2], topK: 5, includeMetadata: true })
  })

  it('upgrades a bare console host to https and keeps the GET query string, without a body', async () => {
    bodyToReturn = { url: 'my-index-abc123.svc.us-east-1.pinecone.io', apiKey: 'k', method: 'GET', path: '/vectors/list?namespace=ns&limit=50' }
    fetchMock.mockResolvedValueOnce({ vectors: [], pagination: {} })
    await handler(fakeEvent())
    const [url, opts] = fetchMock.mock.calls[0] as [string, { method: string; headers: Record<string, string>; body: unknown }]
    expect(url).toBe('https://my-index-abc123.svc.us-east-1.pinecone.io/vectors/list?namespace=ns&limit=50')
    expect(opts.method).toBe('GET')
    expect(opts.body).toBeUndefined()
  })

  it('requires the API key before any network call', async () => {
    bodyToReturn = { url: 'https://my-index.svc.us-east-1.pinecone.io', method: 'POST', path: '/query', body: {} }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a disallowed method (DELETE) before any network call', async () => {
    bodyToReturn = { url: 'https://my-index.svc.us-east-1.pinecone.io', apiKey: 'k', method: 'DELETE', path: '/vectors/delete' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a path outside the data plane (control-plane endpoints stay unreachable)', async () => {
    bodyToReturn = { url: 'https://api.pinecone.io', apiKey: 'k', method: 'POST', path: '/indexes' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a malformed / non-http endpoint', async () => {
    bodyToReturn = { url: 'ftp://host', apiKey: 'k', method: 'POST', path: '/query' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('surfaces an upstream Pinecone error message', async () => {
    bodyToReturn = { url: 'https://my-index.svc.us-east-1.pinecone.io', apiKey: 'bad', method: 'POST', path: '/query', body: {} }
    fetchMock.mockRejectedValueOnce({ statusCode: 401, data: { error: { code: 'UNAUTHENTICATED', message: 'Invalid API key' }, status: 401 } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'Invalid API key'
    })
  })
})
