// @vitest-environment node
//
// Unit tests for the Weaviate REST/GraphQL proxy
// `server/api/connections/weaviate.post.ts`. Like the other connector proxies
// it's a Nitro h3 handler depending on auto-imported globals
// (`defineEventHandler`, `readBody`, `createError`, `$fetch`), installed on
// `globalThis` before the handler is dynamically imported.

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
  const mod = await import('~~/server/api/connections/weaviate.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/weaviate', () => {
  it('forwards a GraphQL POST with the Bearer header + JSON body', async () => {
    bodyToReturn = {
      url: 'https://my-cluster.weaviate.network',
      apiKey: 'secret-key',
      method: 'POST',
      path: '/v1/graphql',
      body: { query: '{ Get { Doc { _additional { id } } } }' }
    }
    fetchMock.mockResolvedValueOnce({ data: { Get: { Doc: [] } } })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ data: { Get: { Doc: [] } } })

    const [url, opts] = fetchMock.mock.calls[0] as [
      string,
      { method: string; headers: Record<string, string>; body: unknown }
    ]
    expect(url).toBe('https://my-cluster.weaviate.network/v1/graphql')
    expect(opts.method).toBe('POST')
    expect(opts.headers['Authorization']).toBe('Bearer secret-key')
    expect(opts.headers['Content-Type']).toBe('application/json')
    expect(opts.body).toEqual({ query: '{ Get { Doc { _additional { id } } } }' })
  })

  it('omits the auth header and the body for a keyless GET, keeping the query string', async () => {
    bodyToReturn = { url: 'http://localhost:8080', method: 'GET', path: '/v1/objects?class=Doc&limit=2&after=uuid-1' }
    fetchMock.mockResolvedValueOnce({ objects: [] })
    await handler(fakeEvent())
    const [url, opts] = fetchMock.mock.calls[0] as [string, { method: string; headers: Record<string, string>; body: unknown }]
    expect(url).toBe('http://localhost:8080/v1/objects?class=Doc&limit=2&after=uuid-1')
    expect(opts.method).toBe('GET')
    expect('Authorization' in opts.headers).toBe(false)
    expect(opts.body).toBeUndefined()
  })

  it('forwards the JSON body on the batch DELETE (filter delete), but none on a per-object DELETE', async () => {
    bodyToReturn = {
      url: 'http://localhost:8080',
      method: 'DELETE',
      path: '/v1/batch/objects',
      body: { match: { class: 'Doc', where: { operator: 'Like', path: ['title'], valueText: 'a*' } }, output: 'minimal' }
    }
    fetchMock.mockResolvedValueOnce({ results: { failed: 0, successful: 1 } })
    await handler(fakeEvent())
    let [url, opts] = fetchMock.mock.calls[0] as [string, { method: string; headers: Record<string, string>; body: unknown }]
    expect(url).toBe('http://localhost:8080/v1/batch/objects')
    expect(opts.method).toBe('DELETE')
    expect(opts.body).toMatchObject({ output: 'minimal' })

    bodyToReturn = { url: 'http://localhost:8080', method: 'DELETE', path: '/v1/objects/Doc/uuid-1' }
    fetchMock.mockResolvedValueOnce('')
    await handler(fakeEvent())
    ;[url, opts] = fetchMock.mock.calls[1] as [string, { method: string; headers: Record<string, string>; body: unknown }]
    expect(url).toBe('http://localhost:8080/v1/objects/Doc/uuid-1')
    expect(opts.body).toBeUndefined()
    expect('Content-Type' in opts.headers).toBe(false)
  })

  it('rejects a disallowed method (PATCH) before any network call', async () => {
    bodyToReturn = { url: 'http://localhost:8080', method: 'PATCH', path: '/v1/objects/Doc/uuid-1' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects the class-drop DELETE and paths outside the surface', async () => {
    bodyToReturn = { url: 'http://localhost:8080', method: 'DELETE', path: '/v1/schema/Doc' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    bodyToReturn = { url: 'http://localhost:8080', method: 'GET', path: '/v1/nodes' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a malformed / non-http endpoint', async () => {
    bodyToReturn = { url: 'not-a-url', method: 'GET', path: '/v1/schema' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    bodyToReturn = { url: 'file:///etc/passwd', method: 'GET', path: '/v1/schema' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('surfaces an upstream Weaviate error message', async () => {
    bodyToReturn = { url: 'http://localhost:8080', method: 'POST', path: '/v1/objects', body: { class: 'Doc', id: 'uuid-1' } }
    fetchMock.mockRejectedValueOnce({ statusCode: 422, data: { error: [{ message: "id 'uuid-1' already exists" }] } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 422,
      statusMessage: "id 'uuid-1' already exists"
    })
  })
})
