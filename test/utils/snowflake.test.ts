// @vitest-environment node
//
// Pure-logic tests for the Snowflake connector: the server-side helpers in
// server/utils/snowflake.ts (read-only SQL guard, account→host builder, the
// rowType + rows-as-string-arrays result mapper, error mapper) and the
// browser-safe adapter shape + transport in
// app/connections/providers/snowflake.ts. Registry / catalog / direct wiring is
// merged by the orchestrator and asserted elsewhere. The REST round-trip is
// covered by the proxy test; everything deterministic lives here.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SNOWFLAKE_MAX_ROWS,
  isReadOnlySnowflakeSql,
  mapSnowflakeResult,
  snowflakeError,
  snowflakeHost
} from '~~/server/utils/snowflake'
import { snowflake } from '~/connections/providers/snowflake'

describe('isReadOnlySnowflakeSql', () => {
  it('accepts the read-only leaders (any case / leading whitespace)', () => {
    for (const sql of [
      'SELECT 1',
      '  select * from t',
      'WITH x AS (SELECT 1) SELECT * FROM x',
      'SHOW WAREHOUSES',
      'DESCRIBE TABLE t',
      'desc table t',
      'EXPLAIN SELECT * FROM t',
      'select 1;' // a single trailing semicolon is fine
    ]) {
      expect(isReadOnlySnowflakeSql(sql), sql).toBe(true)
    }
  })

  it('rejects writes, DDL and other non-read statements', () => {
    for (const sql of [
      'INSERT INTO t VALUES (1)',
      'update t set a = 1',
      'DELETE FROM t',
      'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN DELETE',
      'DROP TABLE t',
      'CREATE TABLE t (a int)',
      'TRUNCATE TABLE t',
      'ALTER WAREHOUSE w RESUME',
      'GRANT SELECT ON t TO ROLE r',
      'COPY INTO t FROM @stage',
      'CALL proc()',
      'USE DATABASE d',
      'SET x = 1'
    ]) {
      expect(isReadOnlySnowflakeSql(sql), sql).toBe(false)
    }
  })

  it('rejects empty input and stacked statements (write riders)', () => {
    expect(isReadOnlySnowflakeSql('')).toBe(false)
    expect(isReadOnlySnowflakeSql('   ')).toBe(false)
    expect(isReadOnlySnowflakeSql('SELECT 1; DROP TABLE t')).toBe(false)
  })

  it('sees past leading comments — including Snowflake // comments', () => {
    expect(isReadOnlySnowflakeSql('-- harmless\nDROP TABLE t')).toBe(false)
    expect(isReadOnlySnowflakeSql('// harmless\nDROP TABLE t')).toBe(false)
    expect(isReadOnlySnowflakeSql('/* c */ SELECT 1')).toBe(true)
    expect(isReadOnlySnowflakeSql('// c\nSELECT 1')).toBe(true)
  })
})

describe('snowflakeHost', () => {
  it('builds the REST host from org-account and legacy locator identifiers', () => {
    expect(snowflakeHost('myorg-myaccount')).toBe('myorg-myaccount.snowflakecomputing.com')
    expect(snowflakeHost('xy12345.us-east-1')).toBe('xy12345.us-east-1.snowflakecomputing.com')
    expect(snowflakeHost(' ab_12 '.trim())).toBe('ab_12.snowflakecomputing.com')
  })

  it('rejects empty input and hostname-unsafe characters (no redirecting the proxy)', () => {
    expect(() => snowflakeHost('')).toThrow(/required/i)
    expect(() => snowflakeHost(undefined)).toThrow(/required/i)
    expect(() => snowflakeHost('evil.com/steal')).toThrow()
    expect(() => snowflakeHost('a b')).toThrow()
    expect(() => snowflakeHost('host:443')).toThrow()
    expect(() => snowflakeHost('.leading')).toThrow()
  })
})

describe('mapSnowflakeResult', () => {
  it('zips rows-as-string-arrays into objects, coercing by rowType', () => {
    const rowType = [
      { name: 'SYM', type: 'text' },
      { name: 'PX', type: 'real' },
      { name: 'QTY', type: 'fixed' },
      { name: 'LIVE', type: 'boolean' }
    ]
    const data: (string | null)[][] = [
      ['BTCUSD', '101.5', '3', 'true'],
      ['ETHUSD', '20.25', '7', 'false']
    ]
    expect(mapSnowflakeResult(rowType, data)).toEqual({
      columns: ['SYM', 'PX', 'QTY', 'LIVE'],
      rows: [
        { SYM: 'BTCUSD', PX: 101.5, QTY: 3, LIVE: true },
        { SYM: 'ETHUSD', PX: 20.25, QTY: 7, LIVE: false }
      ],
      rowCount: 2
    })
  })

  it('keeps nulls null and unparseable numerics as their string', () => {
    const res = mapSnowflakeResult([{ name: 'A', type: 'fixed' }], [[null], ['not-a-number']])
    expect(res.rows).toEqual([{ A: null }, { A: 'not-a-number' }])
  })

  it('leaves dates/timestamps/variant as the strings Snowflake sent', () => {
    const res = mapSnowflakeResult([{ name: 'D', type: 'date' }], [['2026-01-01']])
    expect(res.rows[0]).toEqual({ D: '2026-01-01' })
  })

  it('caps rows to maxRows and handles empty/absent data', () => {
    const data = Array.from({ length: 5 }, (_, i) => [String(i)])
    const res = mapSnowflakeResult([{ name: 'N', type: 'fixed' }], data as (string | null)[][], 3)
    expect(res.rowCount).toBe(3)
    expect(mapSnowflakeResult(undefined, undefined)).toEqual({ columns: [], rows: [], rowCount: 0 })
    expect(SNOWFLAKE_MAX_ROWS).toBeGreaterThan(0)
  })
})

describe('snowflakeError', () => {
  it('turns a 401 into the explicit PAT guidance (passwords do not work)', () => {
    const res = snowflakeError({ statusCode: 401, data: { message: 'Unauthorized' } })
    expect(res.statusCode).toBe(400)
    expect(res.statusMessage).toMatch(/programmatic access token/i)
    expect(res.statusMessage).toMatch(/password/i)
  })

  it('turns the wildcard-DNS 404 HTML page into "check the account identifier"', () => {
    // *.snowflakecomputing.com resolves for ANY subdomain and serves an HTML
    // "File not Found" page (verified live) — a typo'd account must not surface
    // as a bare 404.
    const res = snowflakeError({ statusCode: 404, data: '<!DOCTYPE html>...' })
    expect(res.statusCode).toBe(400)
    expect(res.statusMessage).toMatch(/account identifier/i)
  })

  it('surfaces upstream JSON messages, 4xx as the user’s to fix, 5xx as upstream', () => {
    expect(snowflakeError({ statusCode: 422, data: { message: 'SQL compilation error: bad' } })).toEqual({
      statusCode: 400,
      statusMessage: 'SQL compilation error: bad'
    })
    expect(snowflakeError({ statusCode: 503, data: { message: 'try later' } }).statusCode).toBe(502)
    expect(snowflakeError(new Error('boom\nstack')).statusMessage).toBe('boom')
  })
})

describe('snowflake adapter shape', () => {
  it('is a query-capable database venue whose description names the PAT requirement', () => {
    expect(snowflake.id).toBe('snowflake')
    expect(snowflake.requiresKey).toBe(true)
    expect(snowflake.scopes).toEqual(['data'])
    expect(typeof snowflake.query).toBe('function')
    expect(snowflake.description).toMatch(/programmatic access token/i)
  })

  it('is not a candle feed — fetchHistory throws and subscribe reports a terminal error', () => {
    expect(() => snowflake.fetchHistory({ symbol: 'x' }, null)).toThrow(/database/i)
    const onError = vi.fn()
    const unsub = snowflake.subscribe({ symbol: 'x' }, null, () => {}, onError)
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/ctx\.data\.query/))
    expect(typeof unsub).toBe('function')
    expect(() => unsub()).not.toThrow()
  })
})

describe('snowflake adapter transport', () => {
  const realFetch = (globalThis as Record<string, unknown>).$fetch
  afterEach(() => {
    ;(globalThis as Record<string, unknown>).$fetch = realFetch
  })

  it('validate() requires account + token before any network call, with PAT guidance', async () => {
    const fetchMock = vi.fn()
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    await expect(snowflake.validate!({ apiKey: 't', meta: {} })).rejects.toThrow(/account/i)
    await expect(snowflake.validate!({ apiKey: '', meta: { account: 'org-acct' } })).rejects.toThrow(
      /programmatic access token/i
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('query() forwards the connection meta + PAT to the proxy', async () => {
    const fetchMock = vi.fn(async () => ({ columns: ['1'], rows: [{ '1': 1 }], rowCount: 1 }))
    ;(globalThis as Record<string, unknown>).$fetch = fetchMock
    const conn = {
      providerId: 'snowflake',
      apiKey: 'pat-token',
      meta: { account: 'org-acct', user: 'ANALYST', warehouse: 'COMPUTE_WH', database: 'MARKET' }
    }
    await snowflake.query!({ sql: 'SELECT 1', limit: 10 }, conn)
    const [url, opts] = fetchMock.mock.calls[0] as unknown as [string, { body: Record<string, unknown> }]
    expect(url).toBe('/api/connections/snowflake')
    expect(opts.body).toMatchObject({
      account: 'org-acct',
      user: 'ANALYST',
      token: 'pat-token',
      warehouse: 'COMPUTE_WH',
      database: 'MARKET',
      sql: 'SELECT 1',
      limit: 10
    })
  })

  it('query() rejects when the venue is not connected', () => {
    expect(() => snowflake.query!({ sql: 'SELECT 1' }, null)).toThrow(/connect/i)
  })
})
