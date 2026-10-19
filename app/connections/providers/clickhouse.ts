// ClickHouse — a columnar OLAP database, reached over its HTTP interface. Unlike
// every other connector here ClickHouse is a DATABASE (kind=db), not a market
// venue: it serves SQL query results, not candles. So it implements the optional
// `query` capability instead of meaningful fetchHistory/subscribe, and a widget
// reads from it with ctx.data.query({ sql, provider: 'clickhouse' }).
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/clickhouse. Self-hosted ClickHouse sends no CORS headers, and the
// proxy is also the authoritative READ-ONLY boundary (it rejects writes and caps
// the result) — so there is no browser-direct toggle (see DIRECT_BLOCKED_VENUES).
// The query result mapper below is pure and unit-tested; the network + the SQL
// guard live server-side in server/utils/clickhouse.ts.

import type { Candle, DataParams, QueryParams, QueryResult } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). ClickHouse `FORMAT JSON` returns
// `{ meta: [{name,type}], data: [{col: val}], rows, statistics }`. We surface the
// column order from `meta` (falling back to the first row's keys) and the rows
// verbatim — they are already plain JSON objects, so they cross the widget bridge
// unchanged.
// ---------------------------------------------------------------------------

interface ClickhouseJson {
  meta?: { name?: string; type?: string }[]
  data?: Record<string, unknown>[]
}

/** Map a ClickHouse JSON response into the normalized QueryResult. Columns come
 *  from `meta` (preserving SELECT order); if absent, from the union of row keys. */
export function mapClickhouseResult(raw: ClickhouseJson | null | undefined): QueryResult {
  const rows = Array.isArray(raw?.data) ? raw!.data! : []
  let columns = (raw?.meta ?? []).map((m) => String(m?.name ?? '')).filter(Boolean)
  if (!columns.length && rows.length) {
    const seen = new Set<string>()
    for (const row of rows) for (const k of Object.keys(row)) seen.add(k)
    columns = [...seen]
  }
  return { columns, rows, rowCount: rows.length }
}

// ---------------------------------------------------------------------------
// Proxy transport. The connection stores the password as the apiKey credential and
// the endpoint/username/database as meta (see toRuntimeConn). validate() runs
// against the raw {apiKey, meta} the connect form collects, which carries the same
// fields, so both paths funnel through one request builder.
// ---------------------------------------------------------------------------

interface ClickhouseAuth {
  baseUrl: string
  username: string
  password: string
  database: string
}

function authFromConn(conn: ProviderConnection | null): ClickhouseAuth {
  return {
    baseUrl: conn?.meta?.baseUrl ?? '',
    username: conn?.meta?.username ?? '',
    password: conn?.apiKey ?? '',
    database: conn?.meta?.database ?? ''
  }
}

async function runQuery(auth: ClickhouseAuth, sql: string, opts: { database?: string; limit?: number } = {}): Promise<QueryResult> {
  const raw = (await $fetch<unknown>('/api/connections/clickhouse', {
    method: 'POST',
    body: {
      baseUrl: auth.baseUrl,
      username: auth.username,
      password: auth.password,
      database: opts.database ?? auth.database,
      sql,
      limit: opts.limit
    }
  })) as ClickhouseJson
  return mapClickhouseResult(raw)
}

const NOT_A_FEED = 'ClickHouse is a database — query it with ctx.data.query({ sql, provider: "clickhouse" }), not history()/subscribe().'

export const clickhouse: MarketProvider = {
  id: 'clickhouse',
  name: 'ClickHouse',
  description:
    'Columnar OLAP database, reached over its HTTP interface. A DATABASE connector, not a market feed: query it with ctx.data.query({ sql, provider: "clickhouse" }) to read your own tables/views (tick & bar history, signals, backtest results). Read-only — only SELECT/WITH/SHOW/DESCRIBE/EXPLAIN run.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const auth: ClickhouseAuth = {
      baseUrl: meta.baseUrl ?? '',
      username: meta.username ?? '',
      password: apiKey ?? '',
      database: meta.database ?? ''
    }
    if (!auth.baseUrl) throw new Error('ClickHouse endpoint URL is required (e.g. https://your-instance.clickhouse.cloud:8443)')
    // A cheap read proves the endpoint + user + password line up.
    await runQuery(auth, 'SELECT 1')
    return { accounts: [] }
  },
  query: (params: QueryParams, conn) => {
    if (!conn) throw new Error('Connect ClickHouse to run queries')
    return runQuery(authFromConn(conn), params.sql, { database: params.database, limit: params.limit })
  },
  // ClickHouse is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at ctx.data.query instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_A_FEED)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_A_FEED)
    return () => {}
  }
}
