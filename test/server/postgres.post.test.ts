// @vitest-environment node
//
// Unit tests for the PostgreSQL wire-protocol proxy
// `server/api/connections/postgres.post.ts`.
//
// Unlike the HTTP-interface proxies (Polygon/ClickHouse) this route drives the `pg`
// driver, so we vi.mock('pg') with a fake Client and assert: the request guards
// (host/database/sql/read-only/port), the read-only session config handed to the
// Client, result normalization, and error mapping. The Client is never allowed to
// touch the network.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'

// Hoisted so the vi.mock factory below can reference the fake Client safely.
const { connectMock, queryMock, endMock, ClientMock, getLastConfig } = vi.hoisted(() => {
  const connectMock = vi.fn(async () => {})
  const queryMock = vi.fn()
  const endMock = vi.fn(async () => {})
  let lastConfig: Record<string, unknown> | undefined
  // A real function (not an arrow) so `new Client(config)` works and returns this object.
  const ClientMock = vi.fn(function (config: Record<string, unknown>) {
    lastConfig = config
    return { connect: connectMock, query: queryMock, end: endMock }
  })
  return { connectMock, queryMock, endMock, ClientMock, getLastConfig: () => lastConfig }
})

vi.mock('pg', () => ({ Client: ClientMock, default: { Client: ClientMock } }))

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
  const mod = await import('~~/server/api/connections/postgres.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  connectMock.mockClear()
  queryMock.mockReset()
  endMock.mockClear()
  ClientMock.mockClear()
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown
const validBody = (over: Record<string, unknown> = {}) => ({
  host: 'db.example.com',
  port: '5432',
  database: 'mydb',
  user: 'reader',
  password: 'pw',
  sslmode: 'disable',
  sql: 'SELECT 1',
  ...over
})

describe('POST /api/connections/postgres', () => {
  it('runs a read-only query and normalizes the pg result', async () => {
    bodyToReturn = validBody({ sql: 'SELECT n FROM t' })
    queryMock.mockResolvedValue({
      fields: [{ name: 'n' }],
      rows: [{ n: 1 }, { n: 2 }],
      rowCount: 2,
      command: 'SELECT'
    })

    const res = await handler(fakeEvent())
    expect(res).toEqual({ columns: ['n'], rows: [{ n: 1 }, { n: 2 }], rowCount: 2 })

    // Connected once, queried the raw SQL, and always closed the socket.
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(queryMock).toHaveBeenCalledWith('SELECT n FROM t')
    expect(endMock).toHaveBeenCalledTimes(1)
  })

  it('opens the session read-only and applies a statement timeout + ssl mode', async () => {
    bodyToReturn = validBody({ sslmode: 'require', port: '6000' })
    queryMock.mockResolvedValue({ fields: [], rows: [] })

    await handler(fakeEvent())
    const config = getLastConfig()!
    expect(config.options).toContain('default_transaction_read_only=on')
    expect(config.statement_timeout).toBeGreaterThan(0)
    expect(config.port).toBe(6000)
    expect(config.ssl).toEqual({ rejectUnauthorized: false })
    expect(config.user).toBe('reader')
    expect(config.database).toBe('mydb')
  })

  it('caps the returned rows to the requested limit', async () => {
    bodyToReturn = validBody({ limit: 2 })
    queryMock.mockResolvedValue({
      fields: [{ name: 'n' }],
      rows: [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]
    })
    const res = (await handler(fakeEvent())) as { rowCount: number; rows: unknown[] }
    expect(res.rowCount).toBe(2)
    expect(res.rows).toHaveLength(2)
  })

  it('rejects a missing host / database / sql with 400 and never connects', async () => {
    for (const over of [{ host: '' }, { database: '' }, { sql: '' }]) {
      bodyToReturn = validBody(over)
      await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(ClientMock).not.toHaveBeenCalled()
    expect(connectMock).not.toHaveBeenCalled()
  })

  it('refuses a private or local host before connecting (our own network in production)', async () => {
    for (const host of [{ host: 'localhost' }, { host: '127.0.0.1' }, { host: '10.0.0.5' }, { host: '169.254.169.254' }, { host: '/var/run/postgresql' }]) {
      bodyToReturn = validBody(host)
      await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: expect.stringContaining('not reachable') })
    }
    expect(connectMock).not.toHaveBeenCalled()
  })

  it('rejects a non-read-only statement before opening a connection', async () => {
    bodyToReturn = validBody({ sql: 'DROP TABLE t' })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('read-only')
    })
    expect(connectMock).not.toHaveBeenCalled()
  })

  it('rejects an invalid port with 400', async () => {
    bodyToReturn = validBody({ port: 'not-a-port' })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(connectMock).not.toHaveBeenCalled()
  })

  it('maps an auth failure to a friendly 400 and still closes the socket', async () => {
    bodyToReturn = validBody()
    queryMock.mockRejectedValue(Object.assign(new Error('password authentication failed'), { code: '28P01' }))
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('authentication failed')
    })
    expect(endMock).toHaveBeenCalledTimes(1)
  })

  it('maps a refused connection to a friendly 400', async () => {
    bodyToReturn = validBody()
    connectMock.mockRejectedValueOnce(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('refused')
    })
  })
})
