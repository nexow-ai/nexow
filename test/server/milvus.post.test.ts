// @vitest-environment node
//
// Unit tests for the Milvus RESTful-v2 proxy
// `server/api/connections/milvus.post.ts`. Like the other connector proxies it's
// a Nitro h3 handler depending on auto-imported globals (`defineEventHandler`,
// `readBody`, `createError`, `$fetch`), installed on `globalThis` before the
// handler is dynamically imported.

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
  const mod = await import('~~/server/api/connections/milvus.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/milvus', () => {
  it('forwards a search POST with the Bearer header + JSON body', async () => {
    bodyToReturn = {
      url: 'https://in01-xyz.aws-us-west-2.vectordb.zillizcloud.com:19538',
      apiKey: 'zilliz-api-key',
      method: 'POST',
      path: '/v2/vectordb/entities/search',
      body: { collectionName: 'docs', data: [[0.1, 0.2]], limit: 5, outputFields: ['*'] }
    }
    fetchMock.mockResolvedValueOnce({ code: 0, cost: 0, data: [{ distance: 1, id: 1, title: 'alpha' }] })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ code: 0, cost: 0, data: [{ distance: 1, id: 1, title: 'alpha' }] })

    const [url, opts] = fetchMock.mock.calls[0] as [
      string,
      { method: string; headers: Record<string, string>; body: unknown }
    ]
    expect(url).toBe('https://in01-xyz.aws-us-west-2.vectordb.zillizcloud.com:19538/v2/vectordb/entities/search')
    expect(opts.method).toBe('POST')
    expect(opts.headers['Authorization']).toBe('Bearer zilliz-api-key')
    expect(opts.headers['Content-Type']).toBe('application/json')
    expect(opts.body).toEqual({ collectionName: 'docs', data: [[0.1, 0.2]], limit: 5, outputFields: ['*'] })
  })

  it('omits the auth header for a tokenless local instance and defaults the body', async () => {
    bodyToReturn = { url: 'http://localhost:19530', method: 'POST', path: '/v2/vectordb/collections/list' }
    fetchMock.mockResolvedValueOnce({ code: 0, data: [] })
    await handler(fakeEvent())
    const [url, opts] = fetchMock.mock.calls[0] as [string, { method: string; headers: Record<string, string>; body: unknown }]
    expect(url).toBe('http://localhost:19530/v2/vectordb/collections/list')
    expect('Authorization' in opts.headers).toBe(false)
    expect(opts.body).toEqual({})
  })

  it('passes the Milvus error envelope through verbatim (HTTP 200, code != 0)', async () => {
    bodyToReturn = { url: 'http://localhost:19530', method: 'POST', path: '/v2/vectordb/collections/describe', body: { collectionName: 'nope' } }
    fetchMock.mockResolvedValueOnce({ code: 100, message: "can't find collection[database=default][collection=nope]" })
    const res = await handler(fakeEvent())
    expect(res).toEqual({ code: 100, message: "can't find collection[database=default][collection=nope]" })
  })

  it('rejects a disallowed method (GET) before any network call', async () => {
    bodyToReturn = { url: 'http://localhost:19530', method: 'GET', path: '/v2/vectordb/collections/list' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects the collection-drop path and everything outside the surface', async () => {
    bodyToReturn = { url: 'http://localhost:19530', method: 'POST', path: '/v2/vectordb/collections/drop', body: { collectionName: 'docs' } }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    bodyToReturn = { url: 'http://localhost:19530', method: 'POST', path: '/v2/vectordb/users/create' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a malformed / non-http endpoint', async () => {
    bodyToReturn = { url: 'not-a-url', method: 'POST', path: '/v2/vectordb/collections/list' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    bodyToReturn = { url: 'file:///etc/passwd', method: 'POST', path: '/v2/vectordb/collections/list' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('surfaces an upstream transport error message', async () => {
    bodyToReturn = { url: 'http://localhost:19530', method: 'POST', path: '/v2/vectordb/collections/list', body: {} }
    fetchMock.mockRejectedValueOnce({ statusCode: 401, data: { message: 'auth check failure: user not authenticated' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 401,
      statusMessage: 'auth check failure: user not authenticated'
    })
  })
})
