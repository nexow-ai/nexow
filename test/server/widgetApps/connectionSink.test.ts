// @vitest-environment node
//
// Unit tests for the connection DATABASE sink (`server/utils/widgetApps/connectionSink.ts`) — the one place
// a stored credential is used to WRITE rather than read. The interesting surface is
// what reaches the database:
//   * the table identifier is the only caller-influenced fragment of the SQL, so
//     every rejection path matters more than the happy one;
//   * signal payloads must arrive as BOUND values, never as SQL text;
//   * the write must not inherit the widget proxies' read-only session settings.
//
// `pg` is mocked (as in postgres.post.test.ts) and `$fetch` is a global stub, so
// nothing here touches a network or a database.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'

const { connectMock, queryMock, endMock, ClientMock, getLastConfig } = vi.hoisted(() => {
  const connectMock = vi.fn(async () => {})
  const queryMock = vi.fn(async (..._args: any[]) => ({ rows: [] }))
  const endMock = vi.fn(async () => {})
  let lastConfig: Record<string, unknown> | undefined
  const ClientMock = vi.fn(function (config: Record<string, unknown>) {
    lastConfig = config
    return { connect: connectMock, query: queryMock, end: endMock }
  })
  return { connectMock, queryMock, endMock, ClientMock, getLastConfig: () => lastConfig }
})

vi.mock('pg', () => ({ Client: ClientMock, default: { Client: ClientMock } }))

const fetchMock = vi.fn<(...args: any[]) => any>()

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).$fetch = fetchMock
})

type SinkModule = typeof import('~~/server/utils/widgetApps/connectionSink')
let sink: SinkModule

beforeAll(async () => {
  sink = await import('~~/server/utils/widgetApps/connectionSink')
})

beforeEach(() => {
  fetchMock.mockReset()
  connectMock.mockClear()
  queryMock.mockClear()
  queryMock.mockResolvedValue({ rows: [] })
  endMock.mockClear()
  ClientMock.mockClear()
})

const ROWS = [
  { bot_id: 'b1', topic: 'alert', fired_at: '2026-07-26T10:00:00.000Z', payload: '{"close":42}' },
  { bot_id: 'b1', topic: 'alert', fired_at: '2026-07-26T10:00:00.000Z', payload: '{"close":43}' }
]

const PG_CREDS = { host: 'db.internal', port: '5432', database: 'trading', user: 'writer', apiKey: 'pw', sslmode: 'require' }
const CH_CREDS = { baseUrl: 'https://abc.clickhouse.cloud:8443', username: 'writer', apiKey: 'pw', database: 'analytics' }

describe('table identifiers', () => {
  it('accepts a bare or qualified identifier', () => {
    expect(sink.sinkTableParts('bot_signals')).toEqual(['bot_signals'])
    expect(sink.sinkTableParts('analytics.bot_signals')).toEqual(['analytics', 'bot_signals'])
  })

  it('rejects anything that could break out of the identifier', () => {
    for (const bad of [
      'bot signals',
      'bot_signals; drop table users',
      'bot_signals"',
      '"bot_signals"',
      'a.b.c',
      '1signals',
      '',
      'bot_signals--',
      "bot_signals') , ('x"
    ]) {
      expect(() => sink.sinkTableParts(bad), bad).toThrow()
    }
  })

  it('quotes per dialect', () => {
    expect(sink.qualifiedTable(['analytics', 'sig'], 'pg')).toBe('"analytics"."sig"')
    expect(sink.qualifiedTable(['analytics', 'sig'], 'clickhouse')).toBe('`analytics`.`sig`')
  })
})

describe('statement building', () => {
  it('emits one placeholder tuple per row, in column order', () => {
    expect(sink.buildPgInsert(['sig'], 2)).toBe(
      'insert into "sig" ("bot_id", "topic", "fired_at", "payload") values ($1, $2, $3, $4), ($5, $6, $7, $8)'
    )
  })

  it('flattens values to match the placeholders', () => {
    expect(sink.pgInsertValues(ROWS)).toEqual([
      'b1', 'alert', '2026-07-26T10:00:00.000Z', '{"close":42}',
      'b1', 'alert', '2026-07-26T10:00:00.000Z', '{"close":43}'
    ])
  })

  it('serializes ClickHouse rows as JSONEachRow (one object per line)', () => {
    const lines = sink.clickhouseInsertBody(ROWS).split('\n')
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[0]!)).toEqual(ROWS[0])
  })
})

describe('toSinkRows', () => {
  it('stamps every row with the run instant and serializes the payload', () => {
    const rows = sink.toSinkRows('bot-9', [{ topic: 'dip', payload: { pct: -5 } }], '2026-07-26T10:00:00.000Z')
    expect(rows).toEqual([{ bot_id: 'bot-9', topic: 'dip', fired_at: '2026-07-26T10:00:00.000Z', payload: '{"pct":-5}' }])
  })

  it('caps a runaway processor at MAX_SINK_ROWS', () => {
    const many = Array.from({ length: sink.MAX_SINK_ROWS + 50 }, () => ({ topic: 't', payload: {} }))
    expect(sink.toSinkRows('b', many, 'now')).toHaveLength(sink.MAX_SINK_ROWS)
  })
})

describe('writeSinkRows — postgres', () => {
  it('binds every value and never opens a read-only session', async () => {
    const written = await sink.writeSinkRows({ providerId: 'postgres', credentials: PG_CREDS, table: 'sig', rows: ROWS })

    expect(written).toBe(2)
    const [sql, values] = queryMock.mock.calls[0]!
    expect(sql).toBe('insert into "sig" ("bot_id", "topic", "fired_at", "payload") values ($1, $2, $3, $4), ($5, $6, $7, $8)')
    // The payload only ever travels as a bound parameter.
    expect(sql).not.toContain('close')
    expect(values).toHaveLength(8)

    const config = getLastConfig()!
    expect(config.options).toBeUndefined()
    expect(config.port).toBe(5432)
    expect(config.ssl).toEqual({ rejectUnauthorized: false })
    expect(endMock).toHaveBeenCalled()
  })

  it('refuses a hostile table name before connecting', async () => {
    await expect(
      sink.writeSinkRows({ providerId: 'postgres', credentials: PG_CREDS, table: 'sig; drop table users', rows: ROWS })
    ).rejects.toThrow(/not a valid table name/)
    expect(ClientMock).not.toHaveBeenCalled()
  })

  it('surfaces a driver failure as a readable message and still closes the client', async () => {
    queryMock.mockRejectedValueOnce(Object.assign(new Error('relation "sig" does not exist'), { code: '42P01' }))
    await expect(
      sink.writeSinkRows({ providerId: 'postgres', credentials: PG_CREDS, table: 'sig', rows: ROWS })
    ).rejects.toThrow(/does not exist/)
    expect(endMock).toHaveBeenCalled()
  })
})

describe('writeSinkRows — clickhouse', () => {
  it('POSTs an INSERT … FORMAT JSONEachRow with credentials in headers', async () => {
    fetchMock.mockResolvedValueOnce('')
    const written = await sink.writeSinkRows({ providerId: 'clickhouse', credentials: CH_CREDS, table: 'sig', rows: ROWS })

    expect(written).toBe(2)
    const [url, opts] = fetchMock.mock.calls[0]! as [string, Record<string, unknown>]
    expect(url.startsWith('https://abc.clickhouse.cloud:8443/?')).toBe(true)
    const params = new URLSearchParams(url.split('?')[1])
    expect(params.get('query')).toBe('INSERT INTO `sig` FORMAT JSONEachRow')
    expect(params.get('database')).toBe('analytics')
    // ISO-8601 instants only parse into DateTime64 with best_effort.
    expect(params.get('date_time_input_format')).toBe('best_effort')
    // The write path must not carry the query proxy's readonly setting.
    expect(params.get('readonly')).toBeNull()
    expect((opts.headers as Record<string, string>)['X-ClickHouse-Key']).toBe('pw')
    expect(opts.body).toBe(sink.clickhouseInsertBody(ROWS))
  })

  it('rejects a non-http endpoint', async () => {
    await expect(
      sink.writeSinkRows({ providerId: 'clickhouse', credentials: { ...CH_CREDS, baseUrl: 'file:///etc/passwd' }, table: 'sig', rows: ROWS })
    ).rejects.toThrow(/http/)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('writeSinkRows — guards', () => {
  it('is a no-op with nothing to write', async () => {
    expect(await sink.writeSinkRows({ providerId: 'postgres', credentials: PG_CREDS, table: 'sig', rows: [] })).toBe(0)
    expect(ClientMock).not.toHaveBeenCalled()
  })

  it('refuses a venue that is not a database sink', async () => {
    await expect(
      sink.writeSinkRows({ providerId: 'qdrant', credentials: {}, table: 'sig', rows: ROWS })
    ).rejects.toThrow(/can't be used as a database sink/)
  })
})
