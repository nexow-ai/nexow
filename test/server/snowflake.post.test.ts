// @vitest-environment node
//
// Unit tests for the Snowflake SQL REST API v2 proxy
// `server/api/connections/snowflake.post.ts`. Like the other fetch-based
// connector proxies it's a Nitro h3 handler depending on auto-imported globals
// (`defineEventHandler`, `readBody`, `createError`, `$fetch`), installed on
// `globalThis` before the handler is dynamically imported. No driver — every
// upstream call is a mocked $fetch.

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
  const mod = await import('~~/server/api/connections/snowflake.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  fetchMock.mockReset()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown
const validBody = (over: Record<string, unknown> = {}) => ({
  account: 'myorg-myaccount',
  user: 'ANALYST',
  token: 'pat-token',
  warehouse: 'COMPUTE_WH',
  database: 'MARKET',
  sql: 'SELECT 1',
  ...over
})

const completedResponse = {
  resultSetMetaData: { rowType: [{ name: 'N', type: 'fixed' }] },
  data: [['1']],
  statementHandle: 'h-1'
}

describe('POST /api/connections/snowflake', () => {
  it('POSTs the statement with PAT auth headers and maps the result', async () => {
    bodyToReturn = validBody()
    fetchMock.mockResolvedValueOnce(completedResponse)

    const res = await handler(fakeEvent())
    expect(res).toEqual({ columns: ['N'], rows: [{ N: 1 }], rowCount: 1 })

    const [url, opts] = fetchMock.mock.calls[0] as [
      string,
      { method: string; headers: Record<string, string>; body: Record<string, unknown> }
    ]
    expect(url).toBe('https://myorg-myaccount.snowflakecomputing.com/api/v2/statements')
    expect(opts.method).toBe('POST')
    expect(opts.headers.Authorization).toBe('Bearer pat-token')
    expect(opts.headers['X-Snowflake-Authorization-Token-Type']).toBe('PROGRAMMATIC_ACCESS_TOKEN')
    expect(opts.body).toMatchObject({
      statement: 'SELECT 1',
      warehouse: 'COMPUTE_WH',
      database: 'MARKET'
    })
    expect(opts.body.timeout).toBeGreaterThan(0)
  })

  it('omits warehouse/database when absent', async () => {
    bodyToReturn = validBody({ warehouse: '', database: '' })
    fetchMock.mockResolvedValueOnce(completedResponse)
    await handler(fakeEvent())
    const [, opts] = fetchMock.mock.calls[0] as [string, { body: Record<string, unknown> }]
    expect('warehouse' in opts.body).toBe(false)
    expect('database' in opts.body).toBe(false)
  })

  it('polls the statementHandle when the statement is still executing (202 body)', async () => {
    bodyToReturn = validBody()
    // First response: async — a handle but no result set yet. Second: complete.
    fetchMock.mockResolvedValueOnce({ statementHandle: 'abc-123' })
    fetchMock.mockResolvedValueOnce(completedResponse)

    const res = await handler(fakeEvent())
    expect(res).toEqual({ columns: ['N'], rows: [{ N: 1 }], rowCount: 1 })
    const [pollUrl, pollOpts] = fetchMock.mock.calls[1] as [string, { headers: Record<string, string> }]
    expect(pollUrl).toBe('https://myorg-myaccount.snowflakecomputing.com/api/v2/statements/abc-123')
    expect(pollOpts.headers.Authorization).toBe('Bearer pat-token')
  }, 15_000)

  it('rejects a missing token / sql, a write, and a bad account before any network call', async () => {
    for (const over of [
      { token: '' },
      { sql: '' },
      { sql: 'DROP TABLE t' },
      { sql: 'SELECT 1; DELETE FROM t' },
      { account: 'evil.com/path' }
    ]) {
      bodyToReturn = validBody(over)
      await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('caps rows to the requested limit', async () => {
    bodyToReturn = validBody({ limit: 2 })
    fetchMock.mockResolvedValueOnce({
      resultSetMetaData: { rowType: [{ name: 'N', type: 'fixed' }] },
      data: [['1'], ['2'], ['3'], ['4']],
      statementHandle: 'h-1'
    })
    const res = (await handler(fakeEvent())) as { rowCount: number }
    expect(res.rowCount).toBe(2)
  })

  it('maps a 401 to the explicit PAT message (passwords do not work on the REST API)', async () => {
    bodyToReturn = validBody()
    fetchMock.mockRejectedValueOnce({ statusCode: 401, data: { message: 'Unauthorized' } })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('programmatic access token')
    })
  })

  it('maps the wildcard-DNS 404 HTML page to "check the account identifier"', async () => {
    bodyToReturn = validBody()
    fetchMock.mockRejectedValueOnce({ statusCode: 404, data: '<!DOCTYPE html><title>File not Found</title>' })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('account identifier')
    })
  })

  it('surfaces an upstream SQL error message as a 400', async () => {
    bodyToReturn = validBody({ sql: 'SELECT bad' })
    fetchMock.mockRejectedValueOnce({
      statusCode: 422,
      data: { message: "SQL compilation error: invalid identifier 'BAD'", code: '090105' }
    })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('SQL compilation error')
    })
  })
})
