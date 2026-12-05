// @vitest-environment node
//
// Unit tests for the MongoDB proxy `server/api/connections/mongodb.post.ts`.
//
// The route drives the official `mongodb` driver (imported lazily inside the
// handler — vi.mock intercepts the dynamic import all the same), so we mock
// MongoClient with a fake db/collection and assert: the request guards (URI
// scheme, JSON-DSL validity, read-only ops, $out/$merge rejection), the per-op
// dispatch (find/aggregate/countDocuments/distinct/ping), result normalization,
// the appended $limit cap, and that the one-shot client is always closed. The
// driver is never allowed to touch the network.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'

const {
  MongoClientMock,
  connectMock,
  closeMock,
  commandMock,
  findMock,
  aggregateMock,
  countMock,
  distinctMock,
  toArrayMock,
  getLastUri,
  getLastOptions,
  getLastDbName
} = vi.hoisted(() => {
  const toArrayMock = vi.fn(async () => [] as unknown[])
  const findMock = vi.fn(() => ({ toArray: toArrayMock }))
  const aggregateMock = vi.fn(() => ({ toArray: toArrayMock }))
  const countMock = vi.fn(async () => 0)
  const distinctMock = vi.fn(async () => [] as unknown[])
  const commandMock = vi.fn(async () => ({ ok: 1 }))
  const connectMock = vi.fn(async () => {})
  const closeMock = vi.fn(async () => {})
  let lastUri: string | undefined
  let lastOptions: Record<string, unknown> | undefined
  let lastDbName: string | undefined
  const collection = { find: findMock, aggregate: aggregateMock, countDocuments: countMock, distinct: distinctMock }
  const MongoClientMock = vi.fn(function (uri: string, options: Record<string, unknown>) {
    lastUri = uri
    lastOptions = options
    return {
      connect: connectMock,
      close: closeMock,
      db: (name?: string) => {
        lastDbName = name
        return { command: commandMock, collection: () => collection }
      }
    }
  })
  return {
    MongoClientMock,
    connectMock,
    closeMock,
    commandMock,
    findMock,
    aggregateMock,
    countMock,
    distinctMock,
    toArrayMock,
    getLastUri: () => lastUri,
    getLastOptions: () => lastOptions,
    getLastDbName: () => lastDbName
  }
})

vi.mock('mongodb', () => ({ MongoClient: MongoClientMock }))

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
  const mod = await import('~~/server/api/connections/mongodb.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  MongoClientMock.mockClear()
  connectMock.mockClear()
  closeMock.mockClear()
  commandMock.mockClear()
  findMock.mockClear()
  aggregateMock.mockClear()
  countMock.mockClear()
  distinctMock.mockClear()
  toArrayMock.mockReset()
  toArrayMock.mockResolvedValue([])
  bodyToReturn = undefined
})

const fakeEvent = () => ({}) as unknown
const validBody = (over: Record<string, unknown> = {}) => ({
  uri: 'mongodb://db.example.com:27017',
  database: 'mkt',
  command: '{"collection":"trades","op":"find","filter":{"sym":"BTCUSD"},"limit":100}',
  ...over
})

describe('POST /api/connections/mongodb', () => {
  it('runs a find and normalizes documents into columns/rows/rowCount', async () => {
    bodyToReturn = validBody()
    toArrayMock.mockResolvedValueOnce([
      { _id: '1', sym: 'BTCUSD', px: 100 },
      { _id: '2', sym: 'BTCUSD' }
    ])
    const res = await handler(fakeEvent())
    expect(res).toEqual({
      columns: ['_id', 'sym', 'px'],
      rows: [
        { _id: '1', sym: 'BTCUSD', px: 100 },
        { _id: '2', sym: 'BTCUSD' }
      ],
      rowCount: 2
    })
    expect(getLastUri()).toBe('mongodb://db.example.com:27017')
    expect(getLastDbName()).toBe('mkt')
    expect(getLastOptions()!.serverSelectionTimeoutMS).toBeGreaterThan(0)
    const [filter, opts] = findMock.mock.calls[0] as unknown as [Record<string, unknown>, Record<string, unknown>]
    expect(filter).toEqual({ sym: 'BTCUSD' })
    expect(opts.limit).toBe(100)
    expect(opts.maxTimeMS).toBeGreaterThan(0)
    expect(connectMock).toHaveBeenCalledTimes(1)
    expect(closeMock).toHaveBeenCalledTimes(1)
  })

  it('runs an aggregate with the $limit cap appended after the user stages', async () => {
    bodyToReturn = validBody({
      command: '{"collection":"trades","op":"aggregate","pipeline":[{"$match":{}}],"limit":50}'
    })
    toArrayMock.mockResolvedValueOnce([{ n: 1 }])
    await handler(fakeEvent())
    const [pipeline] = aggregateMock.mock.calls[0] as unknown as [Record<string, unknown>[]]
    expect(pipeline).toEqual([{ $match: {} }, { $limit: 50 }])
  })

  it('runs countDocuments and distinct into single-column results', async () => {
    bodyToReturn = validBody({ command: '{"collection":"trades","op":"countDocuments","filter":{}}' })
    countMock.mockResolvedValueOnce(42)
    expect(await handler(fakeEvent())).toEqual({ columns: ['count'], rows: [{ count: 42 }], rowCount: 1 })

    bodyToReturn = validBody({ command: '{"collection":"trades","op":"distinct","key":"sym"}' })
    distinctMock.mockResolvedValueOnce(['BTCUSD', 'ETHUSD'])
    expect(await handler(fakeEvent())).toEqual({
      columns: ['sym'],
      rows: [{ sym: 'BTCUSD' }, { sym: 'ETHUSD' }],
      rowCount: 2
    })
  })

  it('answers ping via db.command (validate()’s connectivity check)', async () => {
    bodyToReturn = validBody({ command: '{"op":"ping"}' })
    expect(await handler(fakeEvent())).toEqual({ columns: ['ok'], rows: [{ ok: 1 }], rowCount: 1 })
    expect(commandMock).toHaveBeenCalledWith({ ping: 1 })
  })

  it('rejects a bad URI, malformed JSON, write ops and $out/$merge before any connect', async () => {
    for (const over of [
      { uri: 'http://not-mongo' },
      { command: 'SELECT 1' },
      { command: '{"collection":"t","op":"insertOne"}' },
      { command: '{"collection":"t","op":"aggregate","pipeline":[{"$out":"x"}]}' },
      { command: '{"collection":"t","op":"aggregate","pipeline":[{"$facet":{"a":[{"$merge":{"into":"x"}}]}}]}' }
    ]) {
      bodyToReturn = validBody(over)
      await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(MongoClientMock).not.toHaveBeenCalled()
    expect(connectMock).not.toHaveBeenCalled()
  })

  it('refuses a private or local host before connecting (our own network in production)', async () => {
    for (const host of [{ uri: 'mongodb://localhost:27017' }, { uri: 'mongodb://u:p@db.example.com:27017,10.0.0.7:27017/x' }, { uri: 'mongodb://[::1]:27017' }, { uri: 'mongodb+srv://cluster.internal' }]) {
      bodyToReturn = validBody(host)
      await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400, statusMessage: expect.stringContaining('not reachable') })
    }
    expect(MongoClientMock).not.toHaveBeenCalled()
  })

  it('clamps the command limit by the body limit (host clamp wins when tighter)', async () => {
    bodyToReturn = validBody({
      limit: 10,
      command: '{"collection":"trades","op":"find","limit":5000}'
    })
    toArrayMock.mockResolvedValueOnce([])
    await handler(fakeEvent())
    const [, opts] = findMock.mock.calls[0] as unknown as [unknown, Record<string, unknown>]
    expect(opts.limit).toBe(10)
  })

  it('maps an auth failure to a friendly 400 and still closes the client', async () => {
    bodyToReturn = validBody()
    toArrayMock.mockRejectedValueOnce(Object.assign(new Error('Authentication failed.'), { code: 18 }))
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('authentication failed')
    })
    expect(closeMock).toHaveBeenCalledTimes(1)
  })

  it('maps an unreachable cluster to a friendly 400', async () => {
    bodyToReturn = validBody()
    connectMock.mockRejectedValueOnce(Object.assign(new Error('getaddrinfo ENOTFOUND'), { name: 'MongoServerSelectionError' }))
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: expect.stringContaining('reach MongoDB')
    })
    expect(closeMock).toHaveBeenCalledTimes(1)
  })
})
