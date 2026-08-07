# BigQuery

Local reference for the BigQuery connector in Nexow. BigQuery is a **database** connector (`kind: db`, `dbType: sql`), not a market venue: it serves the results of your own SQL queries, so a widget reads from it with `ctx.data.query(...)` rather than `history()` / `subscribe()`.

## Overview

BigQuery is Google Cloud's analytics SQL warehouse. Nexow talks to it over its **REST API** (`jobs.query` / `jobs.getQueryResults`) — no driver (Google's `@google-cloud/bigquery` client is too heavy for the Workers bundle). The user pastes a **service-account JSON key**; the server mints a short-lived OAuth access token from it itself (RS256-signed JWT via `node:crypto`, exchanged at `oauth2.googleapis.com`), cached ~50 minutes per `client_email` so one signature serves many queries.

| Property      | Value                                                              |
| ------------- | ------------------------------------------------------------------|
| **Endpoint**  | `https://bigquery.googleapis.com/bigquery/v2/projects/<projectId>` |
| **Auth**      | Service-account JSON key → server-minted OAuth Bearer token        |
| **Output**    | JSON (`schema.fields` + rows in BigQuery's wire-efficient f/v format) |
| **Transport** | **Proxy-only** — routes through the Nexow server; no browser-direct |
| **Access**    | **Read-only** — only `SELECT` / `WITH` run                        |

### Why proxy-only

1. **The credential is a private key** — a service-account JSON key can't be handed to browser-run widget code; the server signs the JWT and holds the resulting token.
2. **Read-only enforcement, twice over** — the minted token requests **only** the `bigquery.readonly` OAuth scope, so Google itself refuses DML/DDL no matter what SQL arrives; that scope is the authoritative boundary. A lexical guard (`isReadOnlyBigquerySql`) sits on top as defense in depth, and `maxResults` caps the result set. None of that can live in browser-reachable JS.

The service-account key transits the proxy but is never persisted or logged server-side.

## Connecting

The connect form collects three fields:

| Field              | Stored as        | Notes                                                          |
| ------------------- | ----------------- | --------------------------------------------------------------- |
| Project ID          | `meta.projectId`  | The GCP project id, e.g. `my-gcp-project`. Required.             |
| Service account JSON | `apiKey` credential | The full pasted key file (IAM → Service accounts → Keys → Add key → JSON). Required — must contain `client_email` and a PEM `private_key`. |
| Default dataset     | `meta.dataset`    | Default dataset for unqualified table names. Optional.          |

`validate()` parses the JSON client-side first (fails fast on a bad paste before any network round-trip), then runs `SELECT 1` to prove the key can mint a token and reach the project.

## Querying from a widget

```js
const res = await ctx.data.query({
  sql: 'SELECT DATE_TRUNC(ts, HOUR) AS hour, AVG(price) AS px FROM `dataset.trades` GROUP BY 1 ORDER BY 1 DESC LIMIT 100',
  provider: 'bigquery'
})
// res = { columns: ['hour','px'], rows: [{ hour: '…', px: 123.4 }, …], rowCount: 100 }
```

- **`sql`** (required) — a single read-only statement (GoogleSQL). Stacked statements (a second `;`-separated query) are rejected.
- **`provider`** — pass `'bigquery'` explicitly.
- **`database`** (optional) — maps onto BigQuery's `defaultDataset`, letting unqualified table names resolve without a `dataset.` prefix.
- **`limit`** (optional) — caps returned rows (hard ceiling 50,000). Prefer also adding a SQL `LIMIT`.

### Slow queries

`jobs.query` waits synchronously up to 15s; if the job is still running the proxy long-polls `jobs.getQueryResults` (bounded — up to 8 polls) before giving up with a 504 telling the caller to narrow the query or add a `LIMIT`.

### Result shape

`QueryResult = { columns: string[], rows: Record<string, unknown>[], rowCount: number }`

- `columns` preserves the `SELECT` order (from `schema.fields`).
- `rows` are plain objects keyed by column name.
- Types are coerced from BigQuery's f/v wire format by declared field type: `INTEGER`/`INT64`/`FLOAT`/`FLOAT64`/`NUMERIC`/`BIGNUMERIC` → `Number` (values beyond 2^53 lose precision — accepted), `BOOLEAN`/`BOOL` → `true`/`false`. `REPEATED` fields and `RECORD`/`STRUCT` columns are unwrapped and then **JSON-stringified** into the cell (nested field names are not reconstructed — positional arrays), so parse the string if you need the structured value. Everything else (`STRING`, `DATE`, `TIMESTAMP`, …) stays the string BigQuery sent.

### Discovering the schema

You won't know the user's tables up front. Discover them at runtime with `INFORMATION_SCHEMA` (a `SELECT`, so it's allowed), then build the real query:

```sql
SELECT table_name FROM `dataset`.INFORMATION_SCHEMA.TABLES
SELECT column_name, data_type FROM `dataset`.INFORMATION_SCHEMA.COLUMNS WHERE table_name = 'my_table'
SELECT * FROM `dataset.my_table` LIMIT 5
```

## Errors

- Missing project id, missing SQL, or a service-account JSON that doesn't parse / lacks `client_email` + `private_key` → rejected before any network call (`400`).
- A non-read-only statement → rejected with "Only read-only queries are allowed (SELECT, WITH)" (`400`).
- OAuth token endpoint failure (bad/revoked key) → `{"error":"invalid_grant", ...}` mapped to "Google rejected the service-account key" (`400`).
- BigQuery API `401` → "BigQuery rejected the credentials" (`400`). `403` → "The service account lacks BigQuery access (grant roles/bigquery.dataViewer + jobUser)" (`400`).
- Other BigQuery API errors (bad SQL, unknown table) surface as the first line of Google's own JSON error message.

## Nexow adapter notes

- Adapter: `app/connections/providers/bigquery.ts` — a thin forwarder; the network, JWT minting and read-only enforcement live server-side.
- Proxy: `server/api/connections/bigquery.post.ts`; service-account parsing, JWT signing, token cache, read-only guard, result mapper and error mapper in `server/utils/bigquery.ts`.
- Scope is **data (query) only** — no account, positions, or trading. `fetchHistory`/`subscribe` exist only to satisfy the provider interface and throw, pointing the caller at `ctx.data.query`.
