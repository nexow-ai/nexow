// MongoDB — the document (NoSQL) database, reached over its native wire protocol.
// Like Postgres this is a DATABASE connector (kind=db), not a market venue: it
// serves query results, not candles. It rides the SAME ctx.data.query surface as
// the SQL venues so widgets read every database the one way — but since MongoDB
// has no SQL, the `sql` string is a JSON COMMAND:
//
//   ctx.data.query({
//     sql: JSON.stringify({
//       collection: 'trades', op: 'find',
//       filter: { symbol: 'BTCUSD' }, sort: { ts: -1 }, limit: 100
//     }),
//     provider: 'mongodb'
//   })
//
// Ops: "find" (filter/projection/sort/limit) | "aggregate" (pipeline) |
// "countDocuments" (filter) | "distinct" (key + filter). Read-only by
// construction: those are the only ops the server accepts, and $out/$merge
// pipeline stages are rejected.
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/mongodb. MongoDB speaks a binary protocol over a raw TCP
// socket that a browser cannot open, AND the proxy is the authoritative READ-ONLY
// boundary (only read ops exist in the DSL, results are capped) — so there is no
// browser-direct toggle (see DIRECT_BLOCKED_VENUES). The network + DSL validation
// live server-side in server/api/connections/mongodb.post.ts and
// server/utils/mongodb.ts; the adapter here is a thin, browser-safe forwarder.
//
// Export name: `mongodb` — no collision risk in app/ code, because the `mongodb`
// npm driver is only ever imported server-side (lazily, inside the proxy route).

import type { Candle, DataParams, QueryParams, QueryResult } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Proxy transport. The connect form collects the connection URI (a password-type
// field, since it embeds the credentials) and an optional default database — both
// land in conn.meta (see toRuntimeConn; only a field literally keyed `apiKey`
// reaches conn.apiKey). The apiKey slot is read as a fallback so a future move of
// the URI into the sealed credential slot needs no adapter change.
// ---------------------------------------------------------------------------

interface MongoAuth {
  uri: string
  database: string
}

function authFromConn(conn: ProviderConnection | null): MongoAuth {
  return {
    uri: conn?.meta?.uri || conn?.apiKey || '',
    database: conn?.meta?.database ?? ''
  }
}

async function runQuery(
  auth: MongoAuth,
  command: string,
  opts: { database?: string; limit?: number } = {}
): Promise<QueryResult> {
  return (await $fetch<unknown>('/api/connections/mongodb', {
    method: 'POST',
    body: {
      uri: auth.uri,
      database: opts.database || auth.database,
      command,
      limit: opts.limit
    }
  })) as QueryResult
}

const NOT_A_FEED =
  'MongoDB is a database — query it with ctx.data.query({ sql: \'{"collection":"trades","op":"find","filter":{},"limit":100}\', provider: "mongodb" }), not history()/subscribe().'

export const mongodb: MarketProvider = {
  id: 'mongodb',
  name: 'MongoDB',
  description:
    'Document (NoSQL) database, reached over its native wire protocol. A DATABASE connector, not a market feed. It rides the same ctx.data.query surface as the SQL venues, but the sql string is a JSON command: ctx.data.query({ sql: JSON.stringify({ collection: "trades", op: "find", filter: { symbol: "BTCUSD" }, sort: { ts: -1 }, limit: 100 }), provider: "mongodb" }). Ops: "find" (filter/projection/sort/limit), "aggregate" (pipeline), "countDocuments" (filter), "distinct" (key + filter). Read-only — only those ops run, and $out/$merge pipeline stages are rejected.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const auth: MongoAuth = {
      uri: meta.uri || apiKey || '',
      database: meta.database ?? ''
    }
    if (!auth.uri) throw new Error('MongoDB connection URI is required (e.g. mongodb+srv://user:password@cluster.mongodb.net)')
    // db.command({ ping: 1 }) proves the URI, credentials and network path.
    await runQuery(auth, '{"op":"ping"}')
    return { accounts: [] }
  },
  query: (params: QueryParams, conn) => {
    if (!conn) throw new Error('Connect MongoDB to run queries')
    return runQuery(authFromConn(conn), params.sql, { database: params.database, limit: params.limit })
  },
  // MongoDB is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at ctx.data.query instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_A_FEED)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_A_FEED)
    return () => {}
  }
}
