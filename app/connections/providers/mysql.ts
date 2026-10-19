// MySQL — the ubiquitous relational SQL database, reached over its native wire
// protocol. Like Postgres this is a DATABASE connector (kind=db), not a market
// venue: it serves SQL query results, not candles. So it implements the optional
// `query` capability instead of meaningful fetchHistory/subscribe, and a widget
// reads from it with ctx.data.query({ sql, provider: 'mysql' }).
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/mysql. MySQL speaks a binary protocol over a raw TCP socket
// that a browser cannot open, AND the proxy is the authoritative READ-ONLY
// boundary (it rejects writes and caps the result) — so there is no browser-direct
// toggle (see DIRECT_BLOCKED_VENUES). The network + read-only enforcement live
// server-side in server/api/connections/mysql.post.ts and server/utils/mysql.ts;
// the adapter here is a thin, browser-safe forwarder.

import type { Candle, DataParams, QueryParams, QueryResult } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Proxy transport. The connection stores the password as the apiKey credential and
// host/port/database/user/ssl as meta (see toRuntimeConn). validate() runs against
// the raw {apiKey, meta} the connect form collects, which carries the same fields,
// so both paths funnel through one request builder.
// ---------------------------------------------------------------------------

interface MysqlAuth {
  host: string
  port: string
  database: string
  user: string
  password: string
  ssl: string
}

function authFromConn(conn: ProviderConnection | null): MysqlAuth {
  return {
    host: conn?.meta?.host ?? '',
    port: conn?.meta?.port ?? '',
    database: conn?.meta?.database ?? '',
    user: conn?.meta?.user ?? '',
    password: conn?.apiKey ?? '',
    ssl: conn?.meta?.ssl ?? 'disable'
  }
}

async function runQuery(
  auth: MysqlAuth,
  sql: string,
  opts: { database?: string; limit?: number } = {}
): Promise<QueryResult> {
  return (await $fetch<unknown>('/api/connections/mysql', {
    method: 'POST',
    body: {
      host: auth.host,
      port: auth.port,
      database: opts.database || auth.database,
      user: auth.user,
      password: auth.password,
      ssl: auth.ssl,
      sql,
      limit: opts.limit
    }
  })) as QueryResult
}

const NOT_A_FEED =
  'MySQL is a database — query it with ctx.data.query({ sql, provider: "mysql" }), not history()/subscribe().'

export const mysql: MarketProvider = {
  id: 'mysql',
  name: 'MySQL',
  description:
    'Relational SQL database, reached over its native wire protocol. A DATABASE connector, not a market feed: query it with ctx.data.query({ sql, provider: "mysql" }) to read your own tables/views (signals, backtest results, application data). Read-only — only SELECT/WITH/SHOW/DESCRIBE/EXPLAIN run.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const auth: MysqlAuth = {
      host: meta.host ?? '',
      port: meta.port ?? '',
      database: meta.database ?? '',
      user: meta.user ?? '',
      password: apiKey ?? '',
      ssl: meta.ssl ?? 'disable'
    }
    if (!auth.host) throw new Error('MySQL host is required (e.g. localhost)')
    if (!auth.database) throw new Error('MySQL database name is required')
    // A cheap read proves the host/port/database/user/password line up.
    await runQuery(auth, 'SELECT 1')
    return { accounts: [] }
  },
  query: (params: QueryParams, conn) => {
    if (!conn) throw new Error('Connect MySQL to run queries')
    return runQuery(authFromConn(conn), params.sql, { database: params.database, limit: params.limit })
  },
  // MySQL is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at ctx.data.query instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_A_FEED)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_A_FEED)
    return () => {}
  }
}
