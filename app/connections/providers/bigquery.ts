// BigQuery — Google Cloud's analytics warehouse, reached over its REST API. Like
// Postgres this is a DATABASE connector (kind=db), not a market venue: it serves
// SQL query results, not candles. So it implements the optional `query`
// capability instead of meaningful fetchHistory/subscribe, and a widget reads
// from it with ctx.data.query({ sql, provider: 'bigquery' }).
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/bigquery. The credential is a SERVICE-ACCOUNT PRIVATE KEY —
// the server mints short-lived OAuth tokens from it with node:crypto, which a
// browser cannot (and must not) do, AND the token is minted with ONLY the
// bigquery.readonly scope, making the proxy the authoritative read-only boundary
// — so there is no browser-direct toggle (see DIRECT_BLOCKED_VENUES). The network
// + token minting + read-only enforcement live server-side in
// server/api/connections/bigquery.post.ts and server/utils/bigquery.ts; the
// adapter here is a thin, browser-safe forwarder.

import type { Candle, DataParams, QueryParams, QueryResult } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Proxy transport. The connection stores the pasted service-account JSON as the
// apiKey credential and projectId/dataset as meta (see toRuntimeConn). validate()
// runs against the raw {apiKey, meta} the connect form collects, which carries
// the same fields, so both paths funnel through one request builder.
// ---------------------------------------------------------------------------

interface BigqueryAuth {
  projectId: string
  serviceAccountJson: string
  dataset: string
}

function authFromConn(conn: ProviderConnection | null): BigqueryAuth {
  return {
    projectId: conn?.meta?.projectId ?? '',
    serviceAccountJson: conn?.apiKey ?? '',
    dataset: conn?.meta?.dataset ?? ''
  }
}

async function runQuery(
  auth: BigqueryAuth,
  sql: string,
  opts: { database?: string; limit?: number } = {}
): Promise<QueryResult> {
  return (await $fetch<unknown>('/api/connections/bigquery', {
    method: 'POST',
    body: {
      projectId: auth.projectId,
      serviceAccountJson: auth.serviceAccountJson,
      // QueryParams.database maps onto BigQuery's default dataset.
      dataset: opts.database || auth.dataset,
      sql,
      limit: opts.limit
    }
  })) as QueryResult
}

const NOT_A_FEED =
  'BigQuery is a database — query it with ctx.data.query({ sql, provider: "bigquery" }), not history()/subscribe().'

export const bigquery: MarketProvider = {
  id: 'bigquery',
  name: 'BigQuery',
  description:
    'Google Cloud analytics warehouse, reached over its REST API with a service-account key. A DATABASE connector, not a market feed: query it with ctx.data.query({ sql, provider: "bigquery" }) to read your own datasets (research tables, feature stores, backtest outputs); the optional `database` param selects the default dataset. Read-only — the server-minted token carries only the bigquery.readonly scope, and only SELECT/WITH run.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const auth: BigqueryAuth = {
      projectId: meta.projectId ?? '',
      serviceAccountJson: apiKey ?? '',
      dataset: meta.dataset ?? ''
    }
    if (!auth.projectId) throw new Error('BigQuery project ID is required (e.g. my-gcp-project)')
    // Fail fast, client-side, on an unusable key — the server re-validates, but a
    // paste error should not cost a network round-trip to diagnose.
    let parsed: { client_email?: unknown; private_key?: unknown }
    try {
      parsed = JSON.parse(auth.serviceAccountJson || '')
    } catch {
      throw new Error('Paste the full service-account JSON key file (IAM → Service accounts → Keys → Add key → JSON)')
    }
    if (typeof parsed?.client_email !== 'string' || typeof parsed?.private_key !== 'string') {
      throw new Error('Service-account JSON must contain "client_email" and "private_key" — paste the whole key file')
    }
    // A cheap read proves the key can mint a token and reach the project.
    await runQuery(auth, 'SELECT 1')
    return { accounts: [] }
  },
  query: (params: QueryParams, conn) => {
    if (!conn) throw new Error('Connect BigQuery to run queries')
    return runQuery(authFromConn(conn), params.sql, { database: params.database, limit: params.limit })
  },
  // BigQuery is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at ctx.data.query instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_A_FEED)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_A_FEED)
    return () => {}
  }
}
