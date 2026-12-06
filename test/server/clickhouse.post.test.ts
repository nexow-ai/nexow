// @vitest-environment node
//
// Unit tests for the ClickHouse HTTP proxy `server/api/connections/clickhouse.post.ts`.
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
  const mod = await import('~~/server/api/connections/clickhouse.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/connections/clickhouse', () => {
  it('forwards a SELECT: POSTs the SQL with auth headers + read-only settings', async () => {
    bodyToReturn = {
      baseUrl: 'https://abc.clickhouse.cloud:8443',
      username: 'reader',
      password: 'pw',
      database: 'analytics',
      sql: 'SELECT 1'
    }
    fetchMock.mockResolvedValueOnce({ meta: [{ name: '1' }], data: [{ '1': 1 }], rows: 1 })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ meta: [{ name: '1' }], data: [{ '1': 1 }], rows: 1 })

    const [url, opts] = fetchMock.mock.calls[0] as [string, { method: string; headers: Record<string, string>; body: string }]
    expect(url.startsWith('https://abc.clickhouse.cloud:8443/?')).toBe(true)
    const qs = new URLSearchParams(url.split('?')[1])
    expect(qs.get('default_format')).toBe('JSON')
    expect(qs.get('readonly')).toBe('2')
    expect(qs.get('database')).toBe('analytics')
    expect(qs.get('max_result_rows')).toBe('50000')
    expect(opts.method).toBe('POST')
    expect(opts.headers['X-ClickHouse-User']).toBe('reader')
    expect(opts.headers['X-ClickHouse-Key']).toBe('pw')
    expect(opts.body).toBe('SELECT 1')
  })

  it('defaults the username to `default` and omits database when absent', async () => {
    bodyToReturn = { baseUrl: 'http://db.example.com:8123', password: '', sql: 'SHOW TABLES' }
    fetchMock.mockResolvedValueOnce({ data: [] })
    await handler(fakeEvent())
    const [url, opts] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string> }]
    expect(opts.headers['X-ClickHouse-User']).toBe('default')
    expect(new URLSearchParams(url.split('?')[1]).has('database')).toBe(false)
  })

  it('clamps the requested limit to the hard ceiling', async () => {
    bodyToReturn = { baseUrl: 'http://h:8123', password: 'p', sql: 'SELECT 1', limit: 999999 }
    fetchMock.mockResolvedValueOnce({ data: [] })
    await handler(fakeEvent())
    const [url] = fetchMock.mock.calls[0] as [string]
    expect(new URLSearchParams(url.split('?')[1]).get('max_result_rows')).toBe('50000')
  })

  it('refuses a private or local endpoint before any request (our own network in production)', async () => {
    for (const baseUrl of ['http://localhost:8123', 'http://127.0.0.1:8123', 'https://10.1.2.3:8443', 'http://[::1]:8123']) {
      bodyToReturn = { baseUrl, password: 'p', sql: 'SELECT 1' }
      await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: expect.stringContaining('not reachable') })
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a non-read-only statement before any network call', async () => {
    bodyToReturn = { baseUrl: 'http://h:8123', password: 'p', sql: 'DROP TABLE t' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects an empty query and a malformed endpoint', async () => {
    bodyToReturn = { baseUrl: 'http://h:8123', password: 'p', sql: '   ' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    bodyToReturn = { baseUrl: 'not-a-url', password: 'p', sql: 'SELECT 1' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('surfaces an upstream ClickHouse error (first line of the text body)', async () => {
    bodyToReturn = { baseUrl: 'http://h:8123', password: 'p', sql: 'SELECT bad' }
    fetchMock.mockRejectedValueOnce({
      statusCode: 404,
      data: "Code: 47. DB::Exception: Unknown identifier: bad.\n(UNKNOWN_IDENTIFIER)"
    })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 404,
      statusMessage: 'Code: 47. DB::Exception: Unknown identifier: bad.'
    })
  })
})
