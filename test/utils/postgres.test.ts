// @vitest-environment node
//
// Pure-logic tests for the PostgreSQL connector: the server-side helpers in
// server/utils/postgres.ts (read-only SQL guard, port/ssl mappers, result
// normalizer, error mapper) and the browser-safe adapter shape + transport in
// app/connectors/providers/postgres.ts, plus the catalog / registry / direct
// wiring. The live `pg` network path is covered by the proxy test; everything
// deterministic lives here. No Nuxt environment needed — the `~`/`~~` aliases still
// resolve (vitest.config).

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PG_MAX_ROWS,
  isReadOnlyPgSql,
  mapPgResult,
  parsePgPort,
  pgError,
  pgSslConfig
} from '~~/server/utils/postgres'
import { postgres } from '~/connections/providers/postgres'
import { PROVIDERS, DIRECT_BLOCKED_VENUES } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

describe('isReadOnlySql', () => {
  it('accepts the read-only leaders (any case / leading whitespace)', () => {
    for (const sql of [
      'SELECT 1',
      '  select * from t',
      'WITH x AS (SELECT 1) SELECT * FROM x',
      'show server_version',
      'TABLE my_table',
      'VALUES (1),(2)',
      'EXPLAIN SELECT * FROM t',
      'select 1;' // a single trailing semicolon is fine
    ]) {
      expect(isReadOnlyPgSql(sql), sql).toBe(true)
    }
  })

  it('rejects writes, DDL and other non-read statements', () => {
    for (const sql of [
      'INSERT INTO t VALUES (1)',
      'update t set a = 1',
      'DELETE FROM t',
      'DROP TABLE t',
      'CREATE TABLE t (a int)',
      'TRUNCATE t',
      'ALTER TABLE t ADD COLUMN a int',
      'GRANT ALL ON t TO bob',
      'COPY t FROM stdin',
      'CALL proc()',
      'DO $$ BEGIN END $$',
      'SET search_path = x'
    ]) {
      expect(isReadOnlyPgSql(sql), sql).toBe(false)
    }
  })

  it('rejects empty input and stacked statements (write riders)', () => {
    expect(isReadOnlyPgSql('')).toBe(false)
    expect(isReadOnlyPgSql('   ')).toBe(false)
    expect(isReadOnlyPgSql('SELECT 1; DROP TABLE t')).toBe(false)
    expect(isReadOnlyPgSql('SELECT 1; SELECT 2')).toBe(false)
  })

  it('sees past leading comments so a commented-out leader cannot hide a write', () => {
    expect(isReadOnlyPgSql('-- harmless\nDROP TABLE t')).toBe(false)
    expect(isReadOnlyPgSql('/* c */ SELECT 1')).toBe(true)
    expect(isReadOnlyPgSql('-- c\nSELECT 1')).toBe(true)
  })
})

describe('parsePgPort', () => {
  it('defaults empty/undefined to 5432', () => {
    expect(parsePgPort(undefined)).toBe(5432)
    expect(parsePgPort('')).toBe(5432)
    expect(parsePgPort('   ')).toBe(5432)
  })

  it('parses a valid port string or number', () => {
    expect(parsePgPort('5433')).toBe(5433)
    expect(parsePgPort(5432)).toBe(5432)
    expect(parsePgPort(' 6000 ')).toBe(6000)
  })

  it('throws on non-integer or out-of-range', () => {
    expect(() => parsePgPort('abc')).toThrow()
    expect(() => parsePgPort('0')).toThrow()
    expect(() => parsePgPort('70000')).toThrow()
    expect(() => parsePgPort('54.3')).toThrow()
  })
})

describe('pgSslConfig', () => {
  it('disables TLS by default / for localhost', () => {
    expect(pgSslConfig(undefined)).toBe(false)
    expect(pgSslConfig('disable')).toBe(false)
    expect(pgSslConfig('')).toBe(false)
  })

  it('require/prefer encrypt without verifying the chain', () => {
    expect(pgSslConfig('require')).toEqual({ rejectUnauthorized: false })
    expect(pgSslConfig('prefer')).toEqual({ rejectUnauthorized: false })
  })

  it('verify-ca/verify-full enforce chain verification', () => {
    expect(pgSslConfig('verify-ca')).toEqual({ rejectUnauthorized: true })
    expect(pgSslConfig('verify-full')).toEqual({ rejectUnauthorized: true })
  })
})

describe('mapPgResult', () => {
  it('maps fields to columns (preserving order) and passes rows through', () => {
    const res = mapPgResult({
      fields: [{ name: 'hour' }, { name: 'px' }],
      rows: [{ hour: '2026-01-01', px: 1.5 }]
    })
    expect(res).toEqual({ columns: ['hour', 'px'], rows: [{ hour: '2026-01-01', px: 1.5 }], rowCount: 1 })
  })

  it('falls back to the union of row keys when fields are absent', () => {
    const res = mapPgResult({ rows: [{ a: 1 }, { a: 2, b: 3 }] })
    expect(res.columns).toEqual(['a', 'b'])
    expect(res.rowCount).toBe(2)
  })

  it('handles an empty / null result', () => {
    expect(mapPgResult({ fields: [], rows: [] })).toEqual({ columns: [], rows: [], rowCount: 0 })
    expect(mapPgResult(null)).toEqual({ columns: [], rows: [], rowCount: 0 })
  })

  it('caps rows to maxRows and reports the capped count', () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ n: i }))
    const res = mapPgResult({ fields: [{ name: 'n' }], rows }, 3)
    expect(res.rows).toHaveLength(3)
    expect(res.rowCount).toBe(3)
    expect(PG_MAX_ROWS).toBeGreaterThan(0)
  })
})

describe('pgError', () => {
  it('maps connection-level failures to a friendly 400', () => {
    expect(pgError({ code: 'ECONNREFUSED' }).statusCode).toBe(400)
    expect(pgError({ code: 'ENOTFOUND' }).statusCode).toBe(400)
    expect(pgError({ code: 'ETIMEDOUT' }).statusCode).toBe(400)
  })

  it('maps auth / unknown-database SQLSTATEs to 400 with a clear message', () => {
    expect(pgError({ code: '28P01' })).toEqual({
      statusCode: 400,
      statusMessage: 'PostgreSQL authentication failed — check the username and password'
    })
    expect(pgError({ code: '3D000' }).statusCode).toBe(400)
  })

  it('treats a 42xxx (syntax / access) error as the user’s SQL to fix (400)', () => {
    expect(pgError({ code: '42601', message: 'syntax error at or near "FOO"' })).toEqual({
      statusCode: 400,
      statusMessage: 'syntax error at or near "FOO"'
    })
  })

  it('defaults to 502 for an unknown failure and keeps the first message line', () => {
    expect(pgError(new Error('boom\nstack...'))).toEqual({ statusCode: 502, statusMessage: 'boom' })
  })
})

describe('postgres adapter shape', () => {
  it('is a registered, query-capable database venue', () => {
    expect(PROVIDERS.postgres).toBe(postgres)
    expect(postgres.id).toBe('postgres')
    expect(postgres.requiresKey).toBe(true)
    expect(postgres.scopes).toEqual(['data'])
    expect(typeof postgres.query).toBe('function')
  })

  it('is catalog-available and proxy-only (no browser-direct)', () => {
    const venue = getVenue('postgres')
    expect(venue?.available).toBe(true)
    expect(venue?.kind).toBe('db')
    expect(venue?.capabilities).toContain('db_sql')
    expect(DIRECT_BLOCKED_VENUES.postgres).toBeTruthy()
  })

  it('is not a candle feed — fetchHistory throws and subscribe reports a terminal error', () => {
    expect(() => postgres.fetchHistory({ symbol: 'x' }, null)).toThrow(/database/i)
    const onError = vi.fn()
    const unsub = postgres.subscribe({ symbol: 'x' }, null, () => {}, onError)
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/database/i))
    expect(typeof unsub).toBe('function')
    expect(() => unsub()).not.toThrow()
  })
})

describe('postgres adapter transport', () => {
  const realFetch = (globalThis as Record<string, unknown>).$fetch
  afterEach(() => {
    ;(globalThis as Record<string, unknown>).$fetch = realFetch
  })

  it('validate() requires host + database before any network call', async () => {
    const fetchMock = vi.fn<(...args: any[]) => any>()
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    await expect(postgres.validate!({ apiKey: 'pw', meta: {} })).rejects.toThrow(/host/i)
    await expect(postgres.validate!({ apiKey: 'pw', meta: { host: 'localhost' } })).rejects.toThrow(/database/i)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('query() forwards the connection meta + password to the proxy', async () => {
    const fetchMock = vi.fn(async (..._args: any[]) => ({ columns: ['n'], rows: [{ n: 1 }], rowCount: 1 }))
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    const conn = {
      providerId: 'postgres',
      apiKey: 'secret',
      meta: { host: 'db.example.com', port: '5433', database: 'mydb', user: 'reader', sslmode: 'require' }
    }
    const res = await postgres.query!({ sql: 'SELECT 1', limit: 10 }, conn)
    expect(res).toEqual({ columns: ['n'], rows: [{ n: 1 }], rowCount: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0] as [string, { body: Record<string, unknown> }]
    expect(url).toBe('/api/connections/postgres')
    expect(opts.body).toMatchObject({
      host: 'db.example.com',
      port: '5433',
      database: 'mydb',
      user: 'reader',
      sslmode: 'require',
      password: 'secret',
      sql: 'SELECT 1',
      limit: 10
    })
  })

  it('query() rejects when the venue is not connected', () => {
    expect(() => postgres.query!({ sql: 'SELECT 1' }, null)).toThrow(/connect/i)
  })
})
