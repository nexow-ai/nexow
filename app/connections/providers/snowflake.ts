// Snowflake — the cloud data warehouse, reached over its SQL REST API v2. Like
// Postgres this is a DATABASE connector (kind=db), not a market venue: it serves
// SQL query results, not candles. So it implements the optional `query`
// capability instead of meaningful fetchHistory/subscribe, and a widget reads
// from it with ctx.data.query({ sql, provider: 'snowflake' }).
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/snowflake. Snowflake's REST API sends no CORS headers for our
// origin, AND the proxy is the authoritative READ-ONLY boundary (it rejects
// writes and caps the result) — so there is no browser-direct toggle (see
// DIRECT_BLOCKED_VENUES). The network + read-only enforcement live server-side in
// server/api/connections/snowflake.post.ts and server/utils/snowflake.ts; the
// adapter here is a thin, browser-safe forwarder.
//
// AUTH IS A PAT. The REST API only accepts a programmatic access token — classic
// passwords do not work — so the "Password or token" field must hold a PAT
// (Snowsight → user profile → Settings → Authentication → Programmatic access
// tokens). The proxy's 401 mapping repeats that so a pasted password fails with
// guidance instead of a bare "unauthorized".

import type { Candle, DataParams, QueryParams, QueryResult } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Proxy transport. The connection stores the PAT as the apiKey credential and
// account/user/warehouse/database as meta (see toRuntimeConn). validate() runs
// against the raw {apiKey, meta} the connect form collects, which carries the
// same fields, so both paths funnel through one request builder.
// ---------------------------------------------------------------------------

interface SnowflakeAuth {
  account: string
  user: string
  token: string
  warehouse: string
  database: string
}

function authFromConn(conn: ProviderConnection | null): SnowflakeAuth {
  return {
    account: conn?.meta?.account ?? '',
    user: conn?.meta?.user ?? '',
    token: conn?.apiKey ?? '',
    warehouse: conn?.meta?.warehouse ?? '',
    database: conn?.meta?.database ?? ''
  }
}

async function runQuery(
  auth: SnowflakeAuth,
  sql: string,
  opts: { database?: string; limit?: number } = {}
): Promise<QueryResult> {
  return (await $fetch<unknown>('/api/connections/snowflake', {
    method: 'POST',
    body: {
      account: auth.account,
      user: auth.user,
      token: auth.token,
      warehouse: auth.warehouse,
      database: opts.database || auth.database,
      sql,
      limit: opts.limit
    }
  })) as QueryResult
}

const NOT_A_FEED =
  'Snowflake is a database — query it with ctx.data.query({ sql, provider: "snowflake" }), not history()/subscribe().'

export const snowflake: MarketProvider = {
  id: 'snowflake',
  name: 'Snowflake',
  description:
    'Cloud data warehouse, reached over its SQL REST API. A DATABASE connector, not a market feed: query it with ctx.data.query({ sql, provider: "snowflake" }) to read your own tables/views (research datasets, signals, backtest results). Read-only — only SELECT/WITH/SHOW/DESCRIBE/EXPLAIN run. Auth requires a programmatic access token (PAT) — classic passwords do not work on the REST API.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const auth: SnowflakeAuth = {
      account: meta.account ?? '',
      user: meta.user ?? '',
      token: apiKey ?? '',
      warehouse: meta.warehouse ?? '',
      database: meta.database ?? ''
    }
    if (!auth.account) throw new Error('Snowflake account identifier is required (e.g. myorg-myaccount)')
    if (!auth.token) {
      throw new Error(
        'Snowflake programmatic access token (PAT) is required — classic passwords do not work on the REST API. Create one in Snowsight under your user profile → Settings → Authentication.'
      )
    }
    // A cheap read proves the account + token (and warehouse, when set) line up.
    // A pasted password is rejected upstream with the proxy's explicit PAT message.
    await runQuery(auth, 'SELECT 1')
    return { accounts: [] }
  },
  query: (params: QueryParams, conn) => {
    if (!conn) throw new Error('Connect Snowflake to run queries')
    return runQuery(authFromConn(conn), params.sql, { database: params.database, limit: params.limit })
  },
  // Snowflake is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at ctx.data.query instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_A_FEED)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_A_FEED)
    return () => {}
  }
}
