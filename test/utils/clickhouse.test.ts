// @vitest-environment node
//
// Pure-logic tests for the ClickHouse connector: the result mapper (client
// adapter) and the read-only SQL guard + endpoint URL builder (server util). No
// network — the proxy round-trip is covered in test/server/clickhouse.post.test.ts.

import { describe, it, expect } from 'vitest'
import { mapClickhouseResult } from '~/connections/providers/clickhouse'
import { isReadOnlySql, clickhouseBaseUrl } from '~~/server/utils/clickhouse'

describe('mapClickhouseResult', () => {
  it('maps a ClickHouse FORMAT JSON response to columns + rows + rowCount', () => {
    const raw = {
      meta: [
        { name: 'hour', type: 'DateTime' },
        { name: 'px', type: 'Float64' }
      ],
      data: [
        { hour: '2026-06-30 10:00:00', px: 101.5 },
        { hour: '2026-06-30 11:00:00', px: 102.0 }
      ],
      rows: 2
    }
    expect(mapClickhouseResult(raw)).toEqual({
      columns: ['hour', 'px'],
      rows: [
        { hour: '2026-06-30 10:00:00', px: 101.5 },
        { hour: '2026-06-30 11:00:00', px: 102.0 }
      ],
      rowCount: 2
    })
  })

  it('preserves SELECT column order from meta even when rows omit nulls', () => {
    const raw = { meta: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], data: [{ a: 1, c: 3 }] }
    expect(mapClickhouseResult(raw).columns).toEqual(['a', 'b', 'c'])
  })

  it('falls back to the union of row keys when meta is absent', () => {
    const raw = { data: [{ x: 1 }, { x: 2, y: 3 }] }
    const res = mapClickhouseResult(raw)
    expect(res.columns).toEqual(['x', 'y'])
    expect(res.rowCount).toBe(2)
  })

  it('handles an empty / nullish response without throwing', () => {
    expect(mapClickhouseResult(null)).toEqual({ columns: [], rows: [], rowCount: 0 })
    expect(mapClickhouseResult({ meta: [{ name: 'a' }], data: [] })).toEqual({
      columns: ['a'],
      rows: [],
      rowCount: 0
    })
  })
})

describe('isReadOnlySql', () => {
  it('accepts read statements regardless of case/leading whitespace', () => {
    expect(isReadOnlySql('SELECT 1')).toBe(true)
    expect(isReadOnlySql('  select * from t limit 10')).toBe(true)
    expect(isReadOnlySql('WITH x AS (SELECT 1) SELECT * FROM x')).toBe(true)
    expect(isReadOnlySql('SHOW TABLES')).toBe(true)
    expect(isReadOnlySql('DESCRIBE TABLE t')).toBe(true)
    expect(isReadOnlySql('EXPLAIN SELECT 1')).toBe(true)
  })

  it('accepts a single trailing semicolon but rejects stacked statements', () => {
    expect(isReadOnlySql('SELECT 1;')).toBe(true)
    expect(isReadOnlySql('SELECT 1; DROP TABLE t')).toBe(false)
    expect(isReadOnlySql('SELECT 1; SELECT 2')).toBe(false)
  })

  it('rejects writes and DDL', () => {
    for (const sql of [
      'INSERT INTO t VALUES (1)',
      'ALTER TABLE t ADD COLUMN c Int32',
      'CREATE TABLE t (a Int32) ENGINE = Memory',
      'DROP TABLE t',
      'TRUNCATE TABLE t',
      'RENAME TABLE a TO b',
      'OPTIMIZE TABLE t',
      'SET max_threads = 1',
      'GRANT SELECT ON db.* TO user',
      'SYSTEM RELOAD CONFIG',
      'ATTACH TABLE t'
    ]) {
      expect(isReadOnlySql(sql), sql).toBe(false)
    }
  })

  it('sees past leading comments so a commented-out write cannot sneak in', () => {
    expect(isReadOnlySql('-- a comment\nSELECT 1')).toBe(true)
    expect(isReadOnlySql('/* block */ SELECT 1')).toBe(true)
    expect(isReadOnlySql('-- SELECT 1\nDROP TABLE t')).toBe(false)
  })

  it('rejects empty input', () => {
    expect(isReadOnlySql('')).toBe(false)
    expect(isReadOnlySql('   ')).toBe(false)
  })
})

describe('clickhouseBaseUrl', () => {
  it('returns the origin, stripping any path/query', () => {
    expect(clickhouseBaseUrl('https://abc.clickhouse.cloud:8443')).toBe('https://abc.clickhouse.cloud:8443')
    expect(clickhouseBaseUrl('http://localhost:8123/some/path?x=1')).toBe('http://localhost:8123')
    expect(clickhouseBaseUrl('  https://host:8443/  ')).toBe('https://host:8443')
  })

  it('throws on empty, malformed, or non-http(s) input', () => {
    expect(() => clickhouseBaseUrl('')).toThrow()
    expect(() => clickhouseBaseUrl('not a url')).toThrow()
    expect(() => clickhouseBaseUrl('file:///etc/passwd')).toThrow()
    expect(() => clickhouseBaseUrl('ftp://host')).toThrow()
  })
})
