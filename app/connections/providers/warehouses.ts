// Cloud warehouses read with the user's own credentials, over the shared
// services proxy (POST /api/connections/services → server/utils/serviceRest.ts):
//   - Databricks: SQL Statement Execution API on the user's workspace, with a
//     personal access token (or a service principal's token) and a SQL
//     warehouse ID.
//   - Amazon Redshift: the Redshift Data API, SigV4-signed server-side with an
//     IAM access key pair, against a provisioned cluster or a Serverless
//     workgroup.
// Both are DATABASE venues: ctx.data.query({ sql, provider }) runs one
// read-only statement (the proxy refuses anything else) and returns the same
// { columns, rows, rowCount } table as Snowflake/Postgres. Statements run
// asynchronously upstream, so the adapter submits, polls briefly, then reads
// the result pages up to the row cap. Catalog listings stay reachable through
// ctx.data.venueGet.

import type { QueryParams, QueryResult } from '~/connections/contract'
import { sleep } from '#shared/utils/time'
import { callService, serviceRestProvider } from './lib/serviceRest'
import type { MarketProvider, ProviderConnection } from './lib/types'

/** Same ceiling as the Snowflake proxy. */
export const WAREHOUSE_MAX_ROWS = 50_000
const POLL_DELAY_MS = 1_000
const POLL_MAX = 25

function clampLimit(limit: number | undefined): number {
  const n = Math.floor(Number(limit ?? WAREHOUSE_MAX_ROWS))
  return Math.min(Math.max(Number.isFinite(n) ? n : WAREHOUSE_MAX_ROWS, 1), WAREHOUSE_MAX_ROWS)
}

const NUMERIC = new Set(['int', 'integer', 'bigint', 'long', 'smallint', 'short', 'tinyint', 'byte', 'float', 'double', 'real', 'decimal', 'numeric', 'int2', 'int4', 'int8', 'float4', 'float8'])

/** A warehouse cell (string-encoded by Databricks) back to a JS scalar. */
function coerce(value: unknown, type: string): unknown {
  if (value === null || value === undefined) return null
  const t = type.toLowerCase().replace(/\(.*$/, '')
  if (typeof value === 'string' && NUMERIC.has(t)) {
    const n = Number(value)
    return Number.isFinite(n) ? n : value
  }
  if (typeof value === 'string' && (t === 'boolean' || t === 'bool')) return value === 'true'
  return value
}

// ---------------------------------------------------------------------------
// Databricks
// ---------------------------------------------------------------------------

interface DatabricksStatement {
  statement_id?: string
  status?: { state?: string; error?: { message?: string; error_code?: string } }
  manifest?: { schema?: { columns?: { name?: string; type_name?: string }[] } }
  result?: { data_array?: (string | null)[][]; next_chunk_index?: number }
}

/** Zip Databricks' JSON_ARRAY rows (every value a string or null) into
 *  objects, coercing numbers and booleans by the manifest's column types. */
export function mapDatabricksResult(
  columns: { name?: string; type_name?: string }[] | undefined,
  data: (string | null)[][],
  maxRows = WAREHOUSE_MAX_ROWS
): QueryResult {
  const cols = (columns ?? []).map((c, i) => String(c?.name ?? '') || `col_${i + 1}`)
  const types = (columns ?? []).map((c) => String(c?.type_name ?? ''))
  const rows = data.slice(0, maxRows).map((values) => {
    const row: Record<string, unknown> = {}
    cols.forEach((name, i) => (row[name] = coerce(values?.[i] ?? null, types[i]!)))
    return row
  })
  return { columns: cols, rows, rowCount: rows.length }
}

/** A query's `database` may name 'catalog.schema' or just a schema. */
export function databricksNamespace(database: string | undefined, meta: Record<string, string> | undefined): { catalog?: string; schema?: string } {
  const d = (database ?? '').trim()
  if (d.includes('.')) {
    const [catalog, schema] = d.split('.', 2)
    return { catalog: catalog || undefined, schema: schema || undefined }
  }
  return { catalog: (meta?.catalog ?? '').trim() || undefined, schema: d || (meta?.schema ?? '').trim() || undefined }
}

function databricksFailure(st: DatabricksStatement): Error {
  const msg = st.status?.error?.message?.split('\n')[0]?.slice(0, 300)
  return new Error(`Databricks query ${String(st.status?.state ?? 'failed').toLowerCase()}${msg ? `: ${msg}` : ''}`)
}

async function databricksQuery(params: QueryParams, conn: ProviderConnection): Promise<QueryResult> {
  const meta = conn.meta ?? {}
  const warehouseId = (meta.warehouseId ?? '').trim()
  if (!warehouseId) throw new Error('Databricks needs the SQL warehouse ID — set it on the connection')
  const limit = clampLimit(params.limit)
  const call = (path: string, p?: Record<string, string | number>) =>
    callService('databricks', conn.apiKey, meta, path, p) as Promise<DatabricksStatement>

  const body = {
    statement: params.sql,
    warehouse_id: warehouseId,
    ...databricksNamespace(params.database, meta),
    row_limit: limit,
    // Under the proxy's 15 s upstream timeout; longer queries continue and are polled.
    wait_timeout: '10s',
    on_wait_timeout: 'CONTINUE',
    disposition: 'INLINE',
    format: 'JSON_ARRAY'
  }
  let st = await call('/api/2.0/sql/statements', { body: JSON.stringify(body) })
  for (let i = 0; i < POLL_MAX && st.statement_id && ['PENDING', 'RUNNING'].includes(st.status?.state ?? ''); i++) {
    await sleep(POLL_DELAY_MS)
    st = await call(`/api/2.0/sql/statements/${encodeURIComponent(st.statement_id)}`)
  }
  const state = st.status?.state
  if (state === 'PENDING' || state === 'RUNNING') {
    throw new Error('Databricks query is still running (the warehouse may be starting) — try again shortly or add a LIMIT')
  }
  if (state !== 'SUCCEEDED') throw databricksFailure(st)

  const data = [...(st.result?.data_array ?? [])]
  let next = st.result?.next_chunk_index
  while (typeof next === 'number' && data.length < limit && st.statement_id) {
    const chunk = (await call(`/api/2.0/sql/statements/${encodeURIComponent(st.statement_id)}/result/chunks/${next}`)) as DatabricksStatement['result']
    data.push(...(chunk?.data_array ?? []))
    next = chunk?.next_chunk_index
  }
  return mapDatabricksResult(st.manifest?.schema?.columns, data, limit)
}

const databricksRest = serviceRestProvider({
  id: 'databricks',
  name: 'Databricks',
  description:
    "Databricks lakehouse (the user's own workspace), READ-ONLY. A DATABASE venue: run SQL with ctx.data.query({ sql, provider: 'databricks', database?: 'catalog.schema', limit? }) — one SELECT/WITH/SHOW/DESCRIBE/EXPLAIN statement on the connection's SQL warehouse; writes are refused. Catalog browsing: ctx.data.venueGet({ provider: 'databricks', path: '/api/2.1/unity-catalog/tables', params: { catalog_name, schema_name } }) (also /catalogs, /schemas, /api/2.0/sql/warehouses).",
  ping: { path: '/api/2.0/preview/scim/v2/Me' }
})

export const databricks: MarketProvider = {
  ...databricksRest,
  async validate({ apiKey, meta }) {
    const warehouseId = (meta?.warehouseId ?? '').trim()
    if (!warehouseId) throw new Error('Enter the SQL warehouse ID (SQL Warehouses → your warehouse → Connection details)')
    if (!/^[A-Za-z0-9]+$/.test(warehouseId)) throw new Error('The SQL warehouse ID is the short hex ID, e.g. 1234567890abcdef')
    // Proves the URL, the token and the warehouse without starting the warehouse.
    await callService('databricks', apiKey, meta, `/api/2.0/sql/warehouses/${warehouseId}`)
    return {}
  },
  query: (params, conn) => {
    if (!conn) throw new Error('Connect Databricks to run queries')
    return databricksQuery(params, conn)
  }
}

// ---------------------------------------------------------------------------
// Amazon Redshift (Data API)
// ---------------------------------------------------------------------------

interface RedshiftField {
  isNull?: boolean
  booleanValue?: boolean
  longValue?: number
  doubleValue?: number
  stringValue?: string
  blobValue?: string
}

interface RedshiftResultPage {
  ColumnMetadata?: { name?: string; label?: string; typeName?: string }[]
  Records?: RedshiftField[][]
  NextToken?: string
}

export function redshiftCell(f: RedshiftField | undefined): unknown {
  if (!f || f.isNull) return null
  if (f.booleanValue !== undefined) return f.booleanValue
  if (f.longValue !== undefined) return f.longValue
  if (f.doubleValue !== undefined) return f.doubleValue
  if (f.stringValue !== undefined) return f.stringValue
  return f.blobValue ?? null
}

export function mapRedshiftResult(
  columns: RedshiftResultPage['ColumnMetadata'],
  records: RedshiftField[][],
  maxRows = WAREHOUSE_MAX_ROWS
): QueryResult {
  const cols = (columns ?? []).map((c, i) => String(c?.label || c?.name || '') || `col_${i + 1}`)
  const types = (columns ?? []).map((c) => String(c?.typeName ?? ''))
  const rows = records.slice(0, maxRows).map((rec) => {
    const row: Record<string, unknown> = {}
    // Redshift returns NUMERIC/DECIMAL as strings to keep precision.
    cols.forEach((name, i) => (row[name] = coerce(redshiftCell(rec?.[i]), types[i]!)))
    return row
  })
  return { columns: cols, rows, rowCount: rows.length }
}

/** Where a statement runs: a Serverless workgroup or a provisioned cluster
 *  (with a DB user for temporary credentials, or a Secrets Manager secret). */
export function redshiftTarget(meta: Record<string, string> | undefined, database?: string): Record<string, string> {
  const m = meta ?? {}
  const t = (k: string) => (m[k] ?? '').trim()
  const db = (database ?? '').trim() || t('database')
  if (!db) throw new Error('Redshift needs a database name — set it on the connection')
  const out: Record<string, string> = { Database: db }
  if (t('workgroupName')) out.WorkgroupName = t('workgroupName')
  else if (t('clusterIdentifier')) out.ClusterIdentifier = t('clusterIdentifier')
  else throw new Error('Redshift needs a Serverless workgroup name or a cluster identifier')
  if (t('secretArn')) out.SecretArn = t('secretArn')
  else if (t('dbUser') && out.ClusterIdentifier) out.DbUser = t('dbUser')
  return out
}

async function redshiftQuery(params: QueryParams, conn: ProviderConnection): Promise<QueryResult> {
  const meta = conn.meta ?? {}
  const limit = clampLimit(params.limit)
  const call = <T>(action: string, body: Record<string, unknown>) =>
    callService('redshift', conn.apiKey, meta, `/${action}`, { body: JSON.stringify(body) }) as Promise<T>

  const { Id } = await call<{ Id?: string }>('ExecuteStatement', { Sql: params.sql, ...redshiftTarget(meta, params.database) })
  if (!Id) throw new Error('Redshift did not return a statement ID')
  let desc: { Status?: string; Error?: string; HasResultSet?: boolean } = {}
  for (let i = 0; i < POLL_MAX; i++) {
    desc = await call('DescribeStatement', { Id })
    if (['FINISHED', 'FAILED', 'ABORTED'].includes(desc.Status ?? '')) break
    await sleep(POLL_DELAY_MS)
  }
  if (desc.Status === 'FAILED' || desc.Status === 'ABORTED') {
    throw new Error(`Redshift query ${desc.Status.toLowerCase()}${desc.Error ? `: ${desc.Error.split('\n')[0]!.slice(0, 300)}` : ''}`)
  }
  if (desc.Status !== 'FINISHED') throw new Error('Redshift query is still running — try again shortly or add a LIMIT')
  if (!desc.HasResultSet) return { columns: [], rows: [], rowCount: 0 }

  let page = await call<RedshiftResultPage>('GetStatementResult', { Id })
  const columns = page.ColumnMetadata
  const records = [...(page.Records ?? [])]
  while (page.NextToken && records.length < limit) {
    page = await call<RedshiftResultPage>('GetStatementResult', { Id, NextToken: page.NextToken })
    records.push(...(page.Records ?? []))
  }
  return mapRedshiftResult(columns, records, limit)
}

const redshiftRest = serviceRestProvider({
  id: 'redshift',
  name: 'Amazon Redshift',
  description:
    "Amazon Redshift (provisioned cluster or Serverless) through the Redshift Data API, READ-ONLY. A DATABASE venue: run SQL with ctx.data.query({ sql, provider: 'redshift', database?, limit? }) — one SELECT/WITH/SHOW/DESCRIBE/EXPLAIN statement; writes are refused. Metadata: ctx.data.venueGet({ provider: 'redshift', path: '/ListTables', params: { body: JSON.stringify({ Database, WorkgroupName or ClusterIdentifier, SchemaPattern }) } }) (also /ListDatabases, /ListSchemas, /DescribeTable).",
  ping: { path: '/ListStatements', params: { body: JSON.stringify({ MaxResults: 1 }) } }
})

export const redshift: MarketProvider = {
  ...redshiftRest,
  async validate({ apiKey, meta }) {
    // Proves the key pair, the region and the cluster/workgroup + database.
    const target = redshiftTarget(meta)
    await callService('redshift', apiKey, meta, '/ListDatabases', { body: JSON.stringify({ ...target, MaxResults: 1 }) })
    return {}
  },
  query: (params, conn) => {
    if (!conn) throw new Error('Connect Amazon Redshift to run queries')
    return redshiftQuery(params, conn)
  }
}

export const WAREHOUSE_PROVIDERS = { databricks, redshift }
