// @vitest-environment node
//
// Pure-logic tests for the MongoDB connector: the server-side helpers in
// server/utils/mongodb.ts (the JSON command-DSL parser/validator, the read-only
// pipeline guard, URI checker, document→row normalizer, error mapper) and the
// browser-safe adapter shape + transport in app/connections/providers/mongodb.ts.
// Registry / catalog / direct wiring is merged by the orchestrator and asserted
// elsewhere. The live `mongodb` driver path is covered by the proxy test;
// everything deterministic lives here.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MONGO_MAX_DOCS,
  assertReadOnlyPipeline,
  cappedPipeline,
  mapMongoRows,
  mongoError,
  mongoUri,
  parseMongoCommand,
  mongoUriHosts
} from '~~/server/utils/mongodb'
import { mongodb } from '~/connections/providers/mongodb'

describe('parseMongoCommand', () => {
  it('parses a full find command, defaulting filter and clamping limit', () => {
    const cmd = parseMongoCommand(
      JSON.stringify({
        collection: 'trades',
        op: 'find',
        filter: { symbol: 'BTCUSD' },
        projection: { _id: 0 },
        sort: { ts: -1 },
        limit: 100
      })
    )
    expect(cmd).toMatchObject({
      op: 'find',
      collection: 'trades',
      filter: { symbol: 'BTCUSD' },
      projection: { _id: 0 },
      sort: { ts: -1 },
      limit: 100
    })
  })

  it('defaults a missing filter/limit and clamps an oversized limit to the cap', () => {
    const cmd = parseMongoCommand('{"collection":"t","op":"find","limit":9999999}')
    expect(cmd.limit).toBe(MONGO_MAX_DOCS)
    const defaulted = parseMongoCommand('{"collection":"t","op":"find"}')
    expect(defaulted.filter).toEqual({})
    expect(defaulted.limit).toBe(MONGO_MAX_DOCS)
  })

  it('honours a tighter external cap (the proxy body limit)', () => {
    expect(parseMongoCommand('{"collection":"t","op":"find"}', 50).limit).toBe(50)
    expect(parseMongoCommand('{"collection":"t","op":"find","limit":10}', 50).limit).toBe(10)
  })

  it('rejects non-JSON, non-object and unknown-op commands with the DSL hint', () => {
    expect(() => parseMongoCommand('SELECT 1')).toThrow(/JSON command/i)
    expect(() => parseMongoCommand('[1,2]')).toThrow(/JSON object/i)
    expect(() => parseMongoCommand('{"collection":"t","op":"insertOne"}')).toThrow(/find \| aggregate/i)
    expect(() => parseMongoCommand('{"collection":"t","op":"deleteMany"}')).toThrow()
    expect(() => parseMongoCommand('{"collection":"t"}')).toThrow(/op/i)
  })

  it('requires a collection for everything except ping', () => {
    expect(() => parseMongoCommand('{"op":"find"}')).toThrow(/collection/i)
    expect(parseMongoCommand('{"op":"ping"}').op).toBe('ping')
  })

  it('requires aggregate pipelines to be arrays of stage objects', () => {
    expect(() => parseMongoCommand('{"collection":"t","op":"aggregate"}')).toThrow(/pipeline/i)
    expect(() => parseMongoCommand('{"collection":"t","op":"aggregate","pipeline":[1]}')).toThrow(/pipeline/i)
    const cmd = parseMongoCommand('{"collection":"t","op":"aggregate","pipeline":[{"$match":{}}]}')
    expect(cmd.pipeline).toEqual([{ $match: {} }])
  })

  it('requires distinct to name a key', () => {
    expect(() => parseMongoCommand('{"collection":"t","op":"distinct"}')).toThrow(/key/i)
    expect(parseMongoCommand('{"collection":"t","op":"distinct","key":"symbol"}').key).toBe('symbol')
  })

  it('rejects non-object filter/projection/sort', () => {
    expect(() => parseMongoCommand('{"collection":"t","op":"find","filter":[1]}')).toThrow(/filter/i)
    expect(() => parseMongoCommand('{"collection":"t","op":"find","sort":"ts"}')).toThrow(/sort/i)
  })
})

describe('assertReadOnlyPipeline', () => {
  it('allows ordinary read stages', () => {
    expect(() =>
      assertReadOnlyPipeline([{ $match: { a: 1 } }, { $group: { _id: '$sym', n: { $sum: 1 } } }, { $sort: { n: -1 } }])
    ).not.toThrow()
  })

  it('rejects $out and $merge at the top level', () => {
    expect(() => assertReadOnlyPipeline([{ $match: {} }, { $out: 'stolen' }])).toThrow(/\$out/)
    expect(() => assertReadOnlyPipeline([{ $merge: { into: 'other' } }])).toThrow(/\$merge/)
  })

  it('rejects $out/$merge nested inside $facet / $lookup sub-pipelines', () => {
    expect(() => assertReadOnlyPipeline([{ $facet: { a: [{ $out: 'x' }] } }])).toThrow(/\$out/)
    expect(() =>
      assertReadOnlyPipeline([{ $lookup: { from: 'b', pipeline: [{ $merge: { into: 'x' } }], as: 'j' } }])
    ).toThrow(/\$merge/)
  })
})

describe('cappedPipeline', () => {
  it('appends a $limit cap after the user stages', () => {
    expect(cappedPipeline([{ $match: {} }], 100)).toEqual([{ $match: {} }, { $limit: 100 }])
  })
})

describe('mongoUri', () => {
  it('accepts mongodb:// and mongodb+srv:// URIs verbatim (trimmed)', () => {
    expect(mongoUri(' mongodb://localhost:27017 ')).toBe('mongodb://localhost:27017')
    expect(mongoUri('mongodb+srv://u:p@cluster.mongodb.net/db?retryWrites=true')).toBe(
      'mongodb+srv://u:p@cluster.mongodb.net/db?retryWrites=true'
    )
  })

  it('rejects empty and non-mongodb schemes', () => {
    expect(() => mongoUri('')).toThrow(/required/i)
    expect(() => mongoUri('http://host')).toThrow(/mongodb/)
    expect(() => mongoUri('postgres://host')).toThrow(/mongodb/)
  })
})

describe('mapMongoRows', () => {
  it('unions top-level keys into columns in first-seen order', () => {
    const res = mapMongoRows([
      { _id: '1', symbol: 'BTCUSD' },
      { _id: '2', px: 42 }
    ])
    expect(res.columns).toEqual(['_id', 'symbol', 'px'])
    expect(res.rowCount).toBe(2)
  })

  it('caps rows to maxRows and handles empty input', () => {
    const res = mapMongoRows(
      Array.from({ length: 5 }, (_, i) => ({ n: i })),
      3
    )
    expect(res.rows).toHaveLength(3)
    expect(res.rowCount).toBe(3)
    expect(mapMongoRows([])).toEqual({ columns: [], rows: [], rowCount: 0 })
  })
})

describe('mongoError', () => {
  it('maps unreachable clusters and bad URIs to a friendly 400', () => {
    expect(mongoError({ name: 'MongoServerSelectionError', message: 'x' }).statusCode).toBe(400)
    expect(mongoError({ name: 'MongoNetworkError', message: 'x' }).statusCode).toBe(400)
    expect(mongoError({ name: 'MongoParseError', message: 'x' }).statusMessage).toContain('URI')
  })

  it('maps auth failures (code 18 / AuthenticationFailed) to 400', () => {
    expect(mongoError({ code: 18, message: 'Authentication failed.' }).statusCode).toBe(400)
    expect(mongoError({ codeName: 'AuthenticationFailed', message: 'x' }).statusMessage).toContain('authentication')
  })

  it('maps authorization failures (code 13) to 400 and defaults the rest to 502', () => {
    expect(mongoError({ code: 13, message: 'not authorized' }).statusCode).toBe(400)
    expect(mongoError(new Error('boom\nstack'))).toEqual({ statusCode: 502, statusMessage: 'boom' })
  })
})

describe('mongodb adapter shape', () => {
  it('is a query-capable database venue whose description documents the JSON DSL', () => {
    expect(mongodb.id).toBe('mongodb')
    expect(mongodb.requiresKey).toBe(true)
    expect(mongodb.scopes).toEqual(['data'])
    expect(typeof mongodb.query).toBe('function')
    // Codegen reads the description — the DSL contract must be spelled out there.
    expect(mongodb.description).toContain('JSON')
    expect(mongodb.description).toContain('"find"')
    expect(mongodb.description).toContain('aggregate')
    expect(mongodb.description).toContain('countDocuments')
    expect(mongodb.description).toContain('distinct')
  })

  it('is not a candle feed — fetchHistory throws and subscribe reports a terminal error', () => {
    expect(() => mongodb.fetchHistory({ symbol: 'x' }, null)).toThrow(/database/i)
    const onError = vi.fn()
    const unsub = mongodb.subscribe({ symbol: 'x' }, null, () => {}, onError)
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/ctx\.data\.query/))
    expect(typeof unsub).toBe('function')
    expect(() => unsub()).not.toThrow()
  })
})

describe('mongodb adapter transport', () => {
  const realFetch = (globalThis as Record<string, unknown>).$fetch
  afterEach(() => {
    ;(globalThis as Record<string, unknown>).$fetch = realFetch
  })

  it('validate() requires the URI before any network call, then pings', async () => {
    const fetchMock = vi.fn(async () => ({ columns: ['ok'], rows: [{ ok: 1 }], rowCount: 1 }))
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    await expect(mongodb.validate!({ apiKey: '', meta: {} })).rejects.toThrow(/URI/i)
    expect(fetchMock).not.toHaveBeenCalled()

    await mongodb.validate!({ apiKey: '', meta: { uri: 'mongodb://localhost:27017', database: 'mkt' } })
    const [url, opts] = fetchMock.mock.calls[0] as unknown as [string, { body: Record<string, unknown> }]
    expect(url).toBe('/api/connections/mongodb')
    expect(opts.body).toMatchObject({ uri: 'mongodb://localhost:27017', database: 'mkt', command: '{"op":"ping"}' })
  })

  it('query() forwards the URI from meta (with the sealed apiKey slot as fallback)', async () => {
    const fetchMock = vi.fn(async () => ({ columns: [], rows: [], rowCount: 0 }))
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    const command = '{"collection":"trades","op":"find","limit":5}'
    await mongodb.query!({ sql: command, limit: 5 }, { providerId: 'mongodb', apiKey: '', meta: { uri: 'mongodb://h:27017', database: 'db' } })
    let [, opts] = fetchMock.mock.calls[0] as unknown as [string, { body: Record<string, unknown> }]
    expect(opts.body).toMatchObject({ uri: 'mongodb://h:27017', database: 'db', command, limit: 5 })

    await mongodb.query!({ sql: command }, { providerId: 'mongodb', apiKey: 'mongodb://sealed:27017', meta: {} })
    ;[, opts] = fetchMock.mock.calls[1] as unknown as [string, { body: Record<string, unknown> }]
    expect(opts.body).toMatchObject({ uri: 'mongodb://sealed:27017' })
  })

  it('query() rejects when the venue is not connected', () => {
    expect(() => mongodb.query!({ sql: '{"op":"ping"}' }, null)).toThrow(/connect/i)
  })
})

describe('mongoUriHosts', () => {
  it.each([
    ['mongodb://localhost:27017', ['localhost']],
    ['mongodb+srv://u:p@cluster0.abc.mongodb.net/db?retryWrites=true', ['cluster0.abc.mongodb.net']],
    ['mongodb://u:p%40x@h1:27017,h2,[::1]:27018/db', ['h1', 'h2', '[::1]']],
    ['mongodb://db.example.com', ['db.example.com']]
  ])('%s → %j', (uri, hosts) => {
    expect(mongoUriHosts(uri)).toEqual(hosts)
  })
})
