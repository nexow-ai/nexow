// @vitest-environment node
//
// Databricks and Amazon Redshift on the services proxy: the read-only SQL
// guard, the Databricks host/body checks, the Redshift Data API action list
// and SigV4 signing (pinned to the official aws-sig-v4-test-suite vectors),
// the result mappers, and the query flow against a stubbed proxy.

import { afterEach, describe, it, expect, vi } from 'vitest'
import { signAwsV4 } from '~~/server/utils/awsSigV4'
import { readOnlySqlRefusal } from '~~/server/utils/readOnlySql'
import { SERVICE_REST, credentialRefusal, resolveServiceRequest } from '~~/server/utils/serviceRest'
import {
  databricks,
  databricksNamespace,
  mapDatabricksResult,
  mapRedshiftResult,
  redshift,
  redshiftTarget
} from '~/connections/providers/warehouses'
import { PROVIDERS } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

const sqlBody = (statement: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ statement, warehouse_id: 'abc123', row_limit: 100, ...extra })

describe('read-only SQL guard', () => {
  it('accepts single reads', () => {
    for (const sql of [
      'SELECT 1',
      '  -- note\nselect * from t;',
      'WITH x AS (SELECT 1) SELECT * FROM x',
      'SHOW TABLES',
      'DESCRIBE TABLE main.s.t',
      'EXPLAIN SELECT 1',
      'SELECT last_update, created_at FROM t'
    ]) {
      expect(readOnlySqlRefusal(sql), sql).toBeNull()
    }
  })
  it('refuses writes, stacked statements and writes riding a read leader', () => {
    for (const sql of [
      '',
      'DELETE FROM t',
      'SELECT 1; DROP TABLE t',
      '/* x */ INSERT INTO t VALUES (1)',
      'WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x',
      'SELECT * INTO new_table FROM t',
      'EXPLAIN ANALYZE DELETE FROM t',
      'WITH s AS (SELECT 1) MERGE INTO t USING s ON true WHEN MATCHED THEN DELETE',
      'SET x = 1',
      'USE CATALOG main'
    ]) {
      expect(readOnlySqlRefusal(sql), sql).not.toBeNull()
    }
  })
})

describe('Databricks proxy', () => {
  const s = SERVICE_REST.databricks!
  it('only reaches Databricks workspace domains, over https', () => {
    for (const baseUrl of ['https://dbc-1a2b.cloud.databricks.com', 'https://adb-123.4.azuredatabricks.net', 'https://1.2.gcp.databricks.com']) {
      expect(resolveServiceRequest(s, { apiKey: 'dapi', baseUrl, path: '/api/2.0/sql/warehouses' }).url).toBe(`${baseUrl}/api/2.0/sql/warehouses`)
    }
    for (const baseUrl of ['https://evil.example', 'https://cloud.databricks.com.evil.example', 'http://dbc-1.cloud.databricks.com']) {
      expect(() => resolveServiceRequest(s, { apiKey: 'dapi', baseUrl, path: '/api/2.0/sql/warehouses' })).toThrow()
    }
  })
  it('sends the token as Bearer and refuses redirects (user host)', () => {
    const r = resolveServiceRequest(s, { apiKey: 'dapi1', baseUrl: 'https://dbc-1.cloud.databricks.com', path: '/api/2.0/preview/scim/v2/Me' })
    expect(r.headers.Authorization).toBe('Bearer dapi1')
    expect(r.userHost).toBe(true)
  })
  it('runs a read statement as POST and refuses writes, unknown fields and uncapped results', () => {
    const base = { apiKey: 'k', baseUrl: 'https://dbc-1.cloud.databricks.com', path: '/api/2.0/sql/statements' }
    expect(resolveServiceRequest(s, { ...base, params: { body: sqlBody('SELECT 1') } }).method).toBe('POST')
    expect(() => resolveServiceRequest(s, { ...base, params: { body: sqlBody('DROP TABLE t') } })).toThrow(/read-only/)
    expect(() => resolveServiceRequest(s, { ...base, params: { body: sqlBody('SELECT 1', { disposition: 'EXTERNAL_LINKS' }) } })).toThrow(/INLINE/)
    expect(() => resolveServiceRequest(s, { ...base, params: { body: sqlBody('SELECT 1', { session: 'x' }) } })).toThrow(/not allowed/)
    expect(() => resolveServiceRequest(s, { ...base, params: { body: sqlBody('SELECT 1', { row_limit: 1e6 }) } })).toThrow(/row_limit/)
    expect(() => resolveServiceRequest(s, { ...base, params: { body: sqlBody('SELECT 1', { warehouse_id: '../x' }) } })).toThrow(/warehouse/)
  })
  it('polls and reads chunks with GET only; cancel and other APIs are refused', () => {
    const base = { apiKey: 'k', baseUrl: 'https://dbc-1.cloud.databricks.com' }
    expect(resolveServiceRequest(s, { ...base, path: '/api/2.0/sql/statements/01ef/result/chunks/1' }).method).toBe('GET')
    expect(() => resolveServiceRequest(s, { ...base, path: '/api/2.0/sql/statements/01ef/cancel', params: { body: '{}' } })).toThrow()
    expect(() => resolveServiceRequest(s, { ...base, path: '/api/2.0/jobs/run-now', params: { body: '{}' } })).toThrow()
    expect(() => resolveServiceRequest(s, { ...base, path: '/api/2.0/workspace/list' })).toThrow(/allow-list/)
  })
})

describe('Redshift Data API proxy', () => {
  const s = SERVICE_REST.redshift!
  const base = { apiKey: 'AKIDEXAMPLE', secret: 'secret', region: 'eu-west-1' }
  it('targets the regional Data API with X-Amz-Target and a JSON string body', () => {
    const r = resolveServiceRequest(s, { ...base, path: '/ListDatabases', params: { body: '{"Database":"dev","WorkgroupName":"wg"}' } })
    expect(r.url).toBe('https://redshift-data.eu-west-1.amazonaws.com/')
    expect(r.method).toBe('POST')
    expect(r.headers).toMatchObject({ 'X-Amz-Target': 'RedshiftData.ListDatabases', 'Content-Type': 'application/x-amz-json-1.1' })
    expect(r.body).toBe('{"Database":"dev","WorkgroupName":"wg"}')
    expect(r.awsSign).toMatchObject({ region: 'eu-west-1', service: 'redshift-data', accessKeyId: 'AKIDEXAMPLE' })
  })
  it('defaults to us-east-1 and refuses unknown regions', () => {
    expect(resolveServiceRequest(s, { apiKey: 'a', secret: 'b', path: '/ListStatements' }).url).toBe('https://redshift-data.us-east-1.amazonaws.com/')
    expect(() => resolveServiceRequest(s, { apiKey: 'a', secret: 'b', region: 'evil.example', path: '/ListStatements' })).toThrow(/region/)
  })
  it('needs both halves of the key pair', () => {
    expect(() => resolveServiceRequest(s, { apiKey: 'a', path: '/ListStatements' })).toThrow(/secret/)
  })
  it('allows only read actions, and only read SQL', () => {
    for (const action of ['BatchExecuteStatement', 'CancelStatement', 'executeStatement', 'ExecuteStatement/x']) {
      expect(() => resolveServiceRequest(s, { ...base, path: `/${action}`, params: { body: '{}' } }), action).toThrow()
    }
    const exec = (body: Record<string, unknown>) =>
      resolveServiceRequest(s, { ...base, path: '/ExecuteStatement', params: { body: JSON.stringify(body) } })
    expect(exec({ Sql: 'SELECT 1', Database: 'dev', WorkgroupName: 'wg' }).method).toBe('POST')
    expect(() => exec({ Sql: 'UPDATE t SET a = 1', Database: 'dev' })).toThrow(/read-only/)
    expect(() => exec({ Sql: 'SELECT 1', Database: 'dev', WithEvent: true })).toThrow(/not allowed/)
    expect(() => exec({ Sql: 'SELECT 1', Database: 'dev', ResultFormat: 'CSV' })).toThrow(/JSON/)
    expect(() => resolveServiceRequest(s, { ...base, path: '/ListStatements', params: { MaxResults: 1 } })).toThrow(/params.body/)
  })
  it('reads the AWS Message field in a credential refusal', () => {
    expect(credentialRefusal('Amazon Redshift', 401, { __type: 'UnrecognizedClientException', Message: 'The security token included in the request is invalid.' })).toMatch(
      /401\) — The security token/
    )
  })
})

describe('SigV4', () => {
  const vector = {
    region: 'us-east-1',
    service: 'service',
    accessKeyId: 'AKIDEXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
    date: new Date('2015-08-30T12:36:00Z'),
    body: '',
    headers: {}
  }
  it('matches aws-sig-v4-test-suite get-vanilla and post-vanilla', async () => {
    const get = await signAwsV4({ ...vector, method: 'GET', url: 'https://example.amazonaws.com/' })
    expect(get.Authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31'
    )
    expect(get['x-amz-date']).toBe('20150830T123600Z')
    const post = await signAwsV4({ ...vector, method: 'POST', url: 'https://example.amazonaws.com/' })
    expect(post.Authorization).toMatch(/Signature=5da7c1a2acd57cee7505fc6676e4e544621c30862966e37dddb68e92efbe5d6b$/)
  })
  it('signs the extra headers it is given', async () => {
    const r = await signAwsV4({ ...vector, method: 'POST', url: 'https://example.amazonaws.com/', headers: { 'X-Amz-Target': 'RedshiftData.ListStatements' } })
    expect(r.Authorization).toContain('SignedHeaders=host;x-amz-date;x-amz-target')
    expect(r['X-Amz-Target']).toBe('RedshiftData.ListStatements')
  })
})

describe('result mapping', () => {
  it('zips Databricks string rows and coerces by type', () => {
    const r = mapDatabricksResult(
      [
        { name: 'sym', type_name: 'STRING' },
        { name: 'qty', type_name: 'LONG' },
        { name: 'px', type_name: 'DECIMAL' },
        { name: 'ok', type_name: 'BOOLEAN' },
        { name: 'd', type_name: 'DATE' }
      ],
      [
        ['AAPL', '10', '187.25', 'true', '2026-12-01'],
        ['MSFT', null, '410.5', 'false', null]
      ]
    )
    expect(r.columns).toEqual(['sym', 'qty', 'px', 'ok', 'd'])
    expect(r.rows[0]).toEqual({ sym: 'AAPL', qty: 10, px: 187.25, ok: true, d: '2026-12-01' })
    expect(r.rows[1]).toEqual({ sym: 'MSFT', qty: null, px: 410.5, ok: false, d: null })
    expect(mapDatabricksResult([{ name: 'a', type_name: 'INT' }], [['1'], ['2'], ['3']], 2).rowCount).toBe(2)
  })
  it('maps Redshift typed fields, NUMERIC strings included', () => {
    const r = mapRedshiftResult(
      [
        { name: 'id', typeName: 'int8' },
        { name: 'pnl', typeName: 'numeric' },
        { name: 'name', typeName: 'varchar' },
        { name: 'win', typeName: 'bool' }
      ],
      [[{ longValue: 1 }, { stringValue: '12.50' }, { stringValue: 'a' }, { booleanValue: true }], [{ longValue: 2 }, { isNull: true }, { stringValue: 'b' }, { booleanValue: false }]]
    )
    expect(r.rows).toEqual([
      { id: 1, pnl: 12.5, name: 'a', win: true },
      { id: 2, pnl: null, name: 'b', win: false }
    ])
  })
  it('resolves namespaces and targets', () => {
    expect(databricksNamespace('main.sales', {})).toEqual({ catalog: 'main', schema: 'sales' })
    expect(databricksNamespace(undefined, { catalog: 'c', schema: 's' })).toEqual({ catalog: 'c', schema: 's' })
    expect(databricksNamespace('only_schema', { catalog: 'c' })).toEqual({ catalog: 'c', schema: 'only_schema' })
    expect(redshiftTarget({ database: 'dev', workgroupName: 'wg' })).toEqual({ Database: 'dev', WorkgroupName: 'wg' })
    expect(redshiftTarget({ database: 'dev', clusterIdentifier: 'c1', dbUser: 'reader' })).toEqual({ Database: 'dev', ClusterIdentifier: 'c1', DbUser: 'reader' })
    expect(redshiftTarget({ database: 'dev', clusterIdentifier: 'c1', secretArn: 'arn:x' }, 'other')).toEqual({ Database: 'other', ClusterIdentifier: 'c1', SecretArn: 'arn:x' })
    expect(() => redshiftTarget({ database: 'dev' })).toThrow(/workgroup/)
    expect(() => redshiftTarget({ workgroupName: 'wg' })).toThrow(/database/)
  })
})

describe('query flow (stubbed proxy)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('Databricks: submits, polls the running statement, then follows result chunks', async () => {
    const calls: { path: string; body?: string }[] = []
    const replies = [
      { statement_id: 's1', status: { state: 'RUNNING' } },
      {
        statement_id: 's1',
        status: { state: 'SUCCEEDED' },
        manifest: { schema: { columns: [{ name: 'n', type_name: 'INT' }] } },
        result: { data_array: [['1']], next_chunk_index: 1 }
      },
      { data_array: [['2']] }
    ]
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (_url: string, opts: { body: { path: string; params?: { body?: string } } }) => {
        calls.push({ path: opts.body.path, body: opts.body.params?.body })
        return replies.shift()
      })
    )
    vi.useFakeTimers()
    const p = databricks.query!({ sql: 'SELECT n FROM t', limit: 10 }, { apiKey: 'k', meta: { baseUrl: 'https://dbc-1.cloud.databricks.com', warehouseId: 'abc' } } as never)
    await vi.runAllTimersAsync()
    const r = await p
    vi.useRealTimers()
    expect(r).toEqual({ columns: ['n'], rows: [{ n: 1 }, { n: 2 }], rowCount: 2 })
    expect(calls.map((c) => c.path)).toEqual(['/api/2.0/sql/statements', '/api/2.0/sql/statements/s1', '/api/2.0/sql/statements/s1/result/chunks/1'])
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({ statement: 'SELECT n FROM t', warehouse_id: 'abc', row_limit: 10, disposition: 'INLINE', format: 'JSON_ARRAY' })
  })

  it('Databricks: a failed statement throws its message', async () => {
    vi.stubGlobal('$fetch', vi.fn(async () => ({ statement_id: 's', status: { state: 'FAILED', error: { message: '[TABLE_OR_VIEW_NOT_FOUND] t\nmore' } } })))
    await expect(databricks.query!({ sql: 'SELECT 1' }, { apiKey: 'k', meta: { warehouseId: 'abc' } } as never)).rejects.toThrow(
      'Databricks query failed: [TABLE_OR_VIEW_NOT_FOUND] t'
    )
  })

  it('Redshift: execute, describe until finished, then page results', async () => {
    const actions: string[] = []
    const replies: Record<string, unknown[]> = {
      '/ExecuteStatement': [{ Id: 'q1' }],
      '/DescribeStatement': [{ Status: 'FINISHED', HasResultSet: true }],
      '/GetStatementResult': [
        { ColumnMetadata: [{ name: 'x', typeName: 'int4' }], Records: [[{ longValue: 1 }]], NextToken: 't' },
        { Records: [[{ longValue: 2 }]] }
      ]
    }
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (_url: string, opts: { body: { path: string } }) => {
        actions.push(opts.body.path)
        return replies[opts.body.path]!.shift()
      })
    )
    const r = await redshift.query!({ sql: 'SELECT x FROM t' }, { apiKey: 'a', meta: { secret: 's', region: 'us-east-1', database: 'dev', workgroupName: 'wg' } } as never)
    expect(r.rows).toEqual([{ x: 1 }, { x: 2 }])
    expect(actions).toEqual(['/ExecuteStatement', '/DescribeStatement', '/GetStatementResult', '/GetStatementResult'])
  })

  it('Redshift: a statement without a result set returns an empty table', async () => {
    const replies = [{ Id: 'q' }, { Status: 'FINISHED', HasResultSet: false }]
    vi.stubGlobal('$fetch', vi.fn(async () => replies.shift()))
    await expect(redshift.query!({ sql: 'SHOW TABLES' }, { apiKey: 'a', meta: { database: 'dev', workgroupName: 'wg' } } as never)).resolves.toEqual({
      columns: [],
      rows: [],
      rowCount: 0
    })
  })
})

describe('catalog wiring', () => {
  it('registers both venues as available database connectors with docs', () => {
    for (const id of ['databricks', 'redshift']) {
      expect(PROVIDERS[id], id).toBeDefined()
      expect(typeof PROVIDERS[id]!.query).toBe('function')
      const v = getVenue(id)!
      expect(v.status).toBe('available')
      expect(v.docs).toEqual(['warehouses/WAREHOUSES.md'])
    }
    expect(getVenue('redshift')!.auth!.fields.map((f) => f.key)).toEqual([
      'region',
      'apiKey',
      'secret',
      'database',
      'workgroupName',
      'clusterIdentifier',
      'dbUser',
      'secretArn'
    ])
    expect(getVenue('looker')!.status).toBe('coming_soon')
  })
})
