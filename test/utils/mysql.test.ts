// @vitest-environment node
//
// Pure-logic tests for the MySQL connector: the server-side helpers in
// server/utils/mysql.ts (read-only SQL guard, port/ssl mappers, result
// normalizer, error mapper) and the browser-safe adapter shape + transport in
// app/connections/providers/mysql.ts. Registry / catalog / direct wiring is
// merged by the orchestrator and asserted elsewhere. The live `mysql2` network
// path is covered by the proxy test; everything deterministic lives here.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MYSQL_MAX_ROWS,
  isReadOnlyMysqlSql,
  mapMysqlResult,
  mysqlError,
  mysqlSslConfig,
  parseMysqlPort
} from '~~/server/utils/mysql'
import { mysql } from '~/connections/providers/mysql'

describe('isReadOnlyMysqlSql', () => {
  it('accepts the read-only leaders (any case / leading whitespace)', () => {
    for (const sql of [
      'SELECT 1',
      '  select * from t',
      'WITH x AS (SELECT 1) SELECT * FROM x',
      'SHOW TABLES',
      'DESCRIBE t',
      'desc t',
      'EXPLAIN SELECT * FROM t',
      'select 1;' // a single trailing semicolon is fine
    ]) {
      expect(isReadOnlyMysqlSql(sql), sql).toBe(true)
    }
  })

  it('rejects writes, DDL and other non-read statements', () => {
    for (const sql of [
      'INSERT INTO t VALUES (1)',
      'update t set a = 1',
      'DELETE FROM t',
      'REPLACE INTO t VALUES (1)',
      'DROP TABLE t',
      'CREATE TABLE t (a int)',
      'TRUNCATE t',
      'ALTER TABLE t ADD COLUMN a int',
      'GRANT ALL ON *.* TO bob',
      'LOAD DATA INFILE "x" INTO TABLE t',
      'CALL proc()',
      'SET SESSION sql_mode = ""',
      'LOCK TABLES t WRITE',
      'USE otherdb'
    ]) {
      expect(isReadOnlyMysqlSql(sql), sql).toBe(false)
    }
  })

  it('rejects empty input and stacked statements (write riders)', () => {
    expect(isReadOnlyMysqlSql('')).toBe(false)
    expect(isReadOnlyMysqlSql('   ')).toBe(false)
    expect(isReadOnlyMysqlSql('SELECT 1; DROP TABLE t')).toBe(false)
    expect(isReadOnlyMysqlSql('SELECT 1; SELECT 2')).toBe(false)
  })

  it('sees past leading comments — including MySQL # comments — so a write cannot hide', () => {
    expect(isReadOnlyMysqlSql('-- harmless\nDROP TABLE t')).toBe(false)
    expect(isReadOnlyMysqlSql('# harmless\nDROP TABLE t')).toBe(false)
    expect(isReadOnlyMysqlSql('/* c */ SELECT 1')).toBe(true)
    expect(isReadOnlyMysqlSql('# c\nSELECT 1')).toBe(true)
    expect(isReadOnlyMysqlSql('-- c\nSELECT 1')).toBe(true)
  })
})

describe('parseMysqlPort', () => {
  it('defaults empty/undefined to 3306', () => {
    expect(parseMysqlPort(undefined)).toBe(3306)
    expect(parseMysqlPort('')).toBe(3306)
    expect(parseMysqlPort('   ')).toBe(3306)
  })

  it('parses a valid port string or number', () => {
    expect(parseMysqlPort('3307')).toBe(3307)
    expect(parseMysqlPort(3306)).toBe(3306)
    expect(parseMysqlPort(' 6000 ')).toBe(6000)
  })

  it('throws on non-integer or out-of-range', () => {
    expect(() => parseMysqlPort('abc')).toThrow()
    expect(() => parseMysqlPort('0')).toThrow()
    expect(() => parseMysqlPort('70000')).toThrow()
    expect(() => parseMysqlPort('33.06')).toThrow()
  })
})

describe('mysqlSslConfig', () => {
  it('disables TLS by default / for localhost', () => {
    expect(mysqlSslConfig(undefined)).toBeUndefined()
    expect(mysqlSslConfig('disable')).toBeUndefined()
    expect(mysqlSslConfig('')).toBeUndefined()
  })

  it('require/prefer encrypt without verifying the chain', () => {
    expect(mysqlSslConfig('require')).toEqual({ rejectUnauthorized: false })
    expect(mysqlSslConfig('prefer')).toEqual({ rejectUnauthorized: false })
  })

  it('verify-ca/verify-full enforce chain verification', () => {
    expect(mysqlSslConfig('verify-ca')).toEqual({ rejectUnauthorized: true })
    expect(mysqlSslConfig('verify-full')).toEqual({ rejectUnauthorized: true })
  })
})

describe('mapMysqlResult', () => {
  it('maps field packets to columns (preserving order) and passes rows through', () => {
    const res = mapMysqlResult([{ hour: '2026-01-01', px: 1.5 }], [{ name: 'hour' }, { name: 'px' }])
    expect(res).toEqual({ columns: ['hour', 'px'], rows: [{ hour: '2026-01-01', px: 1.5 }], rowCount: 1 })
  })

  it('falls back to the union of row keys when fields are absent', () => {
    const res = mapMysqlResult([{ a: 1 }, { a: 2, b: 3 }], undefined)
    expect(res.columns).toEqual(['a', 'b'])
    expect(res.rowCount).toBe(2)
  })

  it('normalizes a non-array result (an OkPacket) to an empty result', () => {
    expect(mapMysqlResult({ affectedRows: 0 }, undefined)).toEqual({ columns: [], rows: [], rowCount: 0 })
  })

  it('caps rows to maxRows and reports the capped count', () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ n: i }))
    const res = mapMysqlResult(rows, [{ name: 'n' }], 3)
    expect(res.rows).toHaveLength(3)
    expect(res.rowCount).toBe(3)
    expect(MYSQL_MAX_ROWS).toBeGreaterThan(0)
  })
})

describe('mysqlError', () => {
  it('maps connection-level failures to a friendly 400', () => {
    expect(mysqlError({ code: 'ECONNREFUSED' }).statusCode).toBe(400)
    expect(mysqlError({ code: 'ENOTFOUND' }).statusCode).toBe(400)
    expect(mysqlError({ code: 'ETIMEDOUT' }).statusCode).toBe(400)
  })

  it('maps auth / unknown-database errors to 400 with a clear message', () => {
    expect(mysqlError({ code: 'ER_ACCESS_DENIED_ERROR' })).toEqual({
      statusCode: 400,
      statusMessage: 'MySQL authentication failed — check the username and password'
    })
    expect(mysqlError({ code: 'ER_BAD_DB_ERROR' }).statusCode).toBe(400)
  })

  it('maps a rejected write in the read-only session to the allow-list message', () => {
    expect(mysqlError({ code: 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION' }).statusMessage).toContain('Read-only')
  })

  it('treats any other ER_* server error as the user’s SQL to fix (400)', () => {
    expect(mysqlError({ code: 'ER_NO_SUCH_TABLE', message: "Table 'db.missing' doesn't exist" })).toEqual({
      statusCode: 400,
      statusMessage: "Table 'db.missing' doesn't exist"
    })
  })

  it('defaults to 502 for an unknown failure and keeps the first message line', () => {
    expect(mysqlError(new Error('boom\nstack...'))).toEqual({ statusCode: 502, statusMessage: 'boom' })
  })
})

describe('mysql adapter shape', () => {
  it('is a query-capable database venue', () => {
    expect(mysql.id).toBe('mysql')
    expect(mysql.requiresKey).toBe(true)
    expect(mysql.scopes).toEqual(['data'])
    expect(typeof mysql.query).toBe('function')
  })

  it('is not a candle feed — fetchHistory throws and subscribe reports a terminal error', () => {
    expect(() => mysql.fetchHistory({ symbol: 'x' }, null)).toThrow(/database/i)
    const onError = vi.fn()
    const unsub = mysql.subscribe({ symbol: 'x' }, null, () => {}, onError)
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/ctx\.data\.query/))
    expect(typeof unsub).toBe('function')
    expect(() => unsub()).not.toThrow()
  })
})

describe('mysql adapter transport', () => {
  const realFetch = (globalThis as Record<string, unknown>).$fetch
  afterEach(() => {
    ;(globalThis as Record<string, unknown>).$fetch = realFetch
  })

  it('validate() requires host + database before any network call', async () => {
    const fetchMock = vi.fn()
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    await expect(mysql.validate!({ apiKey: 'pw', meta: {} })).rejects.toThrow(/host/i)
    await expect(mysql.validate!({ apiKey: 'pw', meta: { host: 'localhost' } })).rejects.toThrow(/database/i)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('query() forwards the connection meta + password to the proxy', async () => {
    const fetchMock = vi.fn(async () => ({ columns: ['n'], rows: [{ n: 1 }], rowCount: 1 }))
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    const conn = {
      providerId: 'mysql',
      apiKey: 'secret',
      meta: { host: 'db.example.com', port: '3307', database: 'mydb', user: 'reader', ssl: 'require' }
    }
    const res = await mysql.query!({ sql: 'SELECT 1', limit: 10 }, conn)
    expect(res).toEqual({ columns: ['n'], rows: [{ n: 1 }], rowCount: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, opts] = fetchMock.mock.calls[0] as unknown as [string, { body: Record<string, unknown> }]
    expect(url).toBe('/api/connections/mysql')
    expect(opts.body).toMatchObject({
      host: 'db.example.com',
      port: '3307',
      database: 'mydb',
      user: 'reader',
      ssl: 'require',
      password: 'secret',
      sql: 'SELECT 1',
      limit: 10
    })
  })

  it('query() rejects when the venue is not connected', () => {
    expect(() => mysql.query!({ sql: 'SELECT 1' }, null)).toThrow(/connect/i)
  })
})
