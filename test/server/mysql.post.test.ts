// @vitest-environment node
//
// Unit tests for the MySQL wire-protocol proxy
// `server/api/connections/mysql.post.ts`.
//
// Like the Postgres proxy this route drives a driver (`mysql2/promise`, imported
// lazily inside the handler — vi.mock intercepts the dynamic import all the
// same), so we mock it with a fake connection and assert: the request guards
// (host/database/sql/read-only/port), the read-only session statement, the config
// handed to createConnection, result normalization, and error mapping. The driver
// is never allowed to touch the network.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'

// Hoisted so the vi.mock factory below can reference the fakes safely.
const { createConnectionMock, queryMock, endMock, destroyMock, getLastConfig } = vi.hoisted(() => {
  const queryMock = vi.fn()
  const endMock = vi.fn(async () => {})
  const destroyMock = vi.fn()
  let lastConfig: Record<string, unknown> | undefined
  const createConnectionMock = vi.fn(async (config: Record<string, unknown>) => {
    lastConfig = config
    return { query: queryMock, end: endMock, destroy: destroyMock }
  })
  return { createConnectionMock, queryMock, endMock, destroyMock, getLastConfig: () => lastConfig }
})

vi.mock('mysql2/promise', () => ({
  createConnection: createConnectionMock,
  default: { createConnection: createConnectionMock }
}))

let bodyToReturn: unknown

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
})

type Handler = (event: unknown) => Promise<unknown>
let handler: Handler

beforeAll(async () => {
  const mod = await import('~~/server/api/connections/mysql.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  createConnectionMock.mockClear()
  queryMock.mockReset()
  // The route always runs SET SESSION TRANSACTION READ ONLY first; make that
  // succeed by default so each test only scripts the user query.
  queryMock.mockResolvedValue([[], []])
  endMock.mockClear()
  destroyMock.mockClear()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown
const validBody = (over: Record<string, unknown> = {}) => ({
  host: 'db.example.com',
  port: '3306',
  database: 'mydb',
  user: 'reader',
  password: 'pw',
  ssl: 'disable',
  sql: 'SELECT 1',
  ...over
})

describe('POST /api/connections/mysql', () => {
  it('runs a read-only query and normalizes the mysql2 result', async () => {
    bodyToReturn = validBody({ sql: 'SELECT n FROM t' })
    queryMock.mockResolvedValueOnce([[], []]) // SET SESSION TRANSACTION READ ONLY
    queryMock.mockResolvedValueOnce([[{ n: 1 }, { n: 2 }], [{ name: 'n' }]])

    const res = await handler(fakeEvent())
    expect(res).toEqual({ columns: ['n'], rows: [{ n: 1 }, { n: 2 }], rowCount: 2 })

    // Connected once, opened the session read-only BEFORE the user SQL, and
    // always closed the socket.
    expect(createConnectionMock).toHaveBeenCalledTimes(1)
    expect(queryMock).toHaveBeenNthCalledWith(1, 'SET SESSION TRANSACTION READ ONLY')
    expect(queryMock).toHaveBeenNthCalledWith(2, 'SELECT n FROM t')
    expect(endMock).toHaveBeenCalledTimes(1)
  })

  it('hands the driver the connection config: port, ssl mode, timeouts, no stacking', async () => {
    bodyToReturn = validBody({ ssl: 'require', port: '6000' })
    await handler(fakeEvent())
    const config = getLastConfig()!
    expect(config.port).toBe(6000)
    expect(config.ssl).toEqual({ rejectUnauthorized: false })
    expect(config.user).toBe('reader')
    expect(config.database).toBe('mydb')
    expect(config.connectTimeout).toBeGreaterThan(0)
    expect(config.multipleStatements).toBe(false)
  })

  it('caps the returned rows to the requested limit', async () => {
    bodyToReturn = validBody({ limit: 2 })
    queryMock.mockResolvedValueOnce([[], []])
    queryMock.mockResolvedValueOnce([[{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }], [{ name: 'n' }]])
    const res = (await handler(fakeEvent())) as { rowCount: number; rows: unknown[] }
    expect(res.rowCount).toBe(2)
    expect(res.rows).toHaveLength(2)
  })

  it('refuses a private or local host before connecting (our own network in production)', async () => {
    for (const host of [{ host: 'localhost' }, { host: '127.0.0.1' }, { host: '192.168.1.10' }, { host: 'db.internal' }]) {
      bodyToReturn = validBody(host)
      await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: expect.stringContaining('not reachable') })
    }
    expect(createConnectionMock).not.toHaveBeenCalled()
  })

  it('rejects a missing host / database / sql with 400 and never connects', async () => {
    for (const over of [{ host: '' }, { database: '' }, { sql: '' }]) {
      bodyToReturn = validBody(over)
      await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(createConnectionMock).not.toHaveBeenCalled()
  })

  it('rejects a non-read-only statement before opening a connection', async () => {
    bodyToReturn = validBody({ sql: 'DROP TABLE t' })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('read-only')
    })
    expect(createConnectionMock).not.toHaveBeenCalled()
  })

  it('rejects an invalid port with 400', async () => {
    bodyToReturn = validBody({ port: 'not-a-port' })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(createConnectionMock).not.toHaveBeenCalled()
  })

  it('maps an auth failure to a friendly 400 and still closes the socket', async () => {
    bodyToReturn = validBody()
    queryMock.mockReset()
    queryMock.mockRejectedValue(Object.assign(new Error('Access denied for user'), { code: 'ER_ACCESS_DENIED_ERROR' }))
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('authentication failed')
    })
    expect(endMock).toHaveBeenCalledTimes(1)
  })

  it('maps a refused connection to a friendly 400', async () => {
    bodyToReturn = validBody()
    createConnectionMock.mockRejectedValueOnce(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('refused')
    })
  })
})
