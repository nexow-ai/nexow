# ClickHouse

Local reference for the ClickHouse connector in Nexow. ClickHouse is a **database** connector (`kind: db`), not a market venue: it serves the results of your own SQL queries, so a widget reads from it with `ctx.data.query(...)` rather than `history()` / `subscribe()`. Derived from the [official HTTP interface docs](https://clickhouse.com/docs/en/interfaces/http).

## Overview

ClickHouse is a columnar OLAP database. Nexow talks to it over its **HTTP interface**: a query is POSTed as the request body, credentials ride in headers, and per-request settings ride on the query string.

| Property      | Value                                                              |
| ------------- | ----------------------------------------------------------------- |
| **Endpoint**  | Your instance URL, e.g. `https://abc.clickhouse.cloud:8443` (Cloud) or `http://host:8123` (self-hosted) |
| **Auth**      | `X-ClickHouse-User` + `X-ClickHouse-Key` headers (the password)   |
| **Output**    | JSON (the proxy requests `default_format=JSON`)                   |
| **Transport** | **Proxy-only** — routes through the Nexow server; no browser-direct |
| **Access**    | **Read-only** — a statement may only begin with `SELECT` / `WITH` / `SHOW` / `DESCRIBE` (or `DESC`) / `EXPLAIN` / `EXISTS` |

### Why proxy-only

1. **CORS** — a self-hosted ClickHouse endpoint sends no `Access-Control-Allow-Origin`, so the browser can't query it directly.
2. **Read-only enforcement** — the Nexow server is the authoritative boundary: a lexical guard rejects writes and DDL, and the request itself carries `readonly=2` (ClickHouse refuses INSERT/ALTER/CREATE/DROP and any attempt to change `readonly`), `max_result_rows` (≤ 50,000, `result_overflow_mode=break`) and `max_execution_time=30`. That can't be enforced from browser-reachable JS.

The DB password transits the proxy but is never persisted server-side.

## Connecting

The connect form collects four fields:

| Field          | Stored as          | Notes                                                       |
| -------------- | ------------------ | ----------------------------------------------------------- |
| HTTP endpoint  | `meta.baseUrl`     | Full URL incl. scheme + port. Cloud uses `:8443` (HTTPS).   |
| Database       | `meta.database`    | Default schema for unqualified table names (default `default`). Optional. |
| Username       | `meta.username`    | Defaults to `default`.                                       |
| Password       | `apiKey` credential | The ClickHouse user's password. Required.                  |

`validate()` runs `SELECT 1` against the endpoint to prove the URL + user + password line up before the connection is saved.

## Querying from a widget

```js
const res = await ctx.data.query({
  sql: 'SELECT toStartOfHour(ts) AS hour, avg(price) AS px FROM trades GROUP BY hour ORDER BY hour DESC LIMIT 100',
  provider: 'clickhouse'
})
// res = { columns: ['hour','px'], rows: [{ hour: '…', px: 123.4 }, …], rowCount: 100 }
```

- **`sql`** (required) — a single read-only statement. Do **not** append a `FORMAT` clause; the proxy sets the format. Stacked statements (a second `;`-separated query) are rejected — a single trailing `;` is fine. Leading `--` / `/* */` comments are stripped before the leading keyword is checked, so they can't smuggle a write past the guard.
- **`provider`** — pass `'clickhouse'` explicitly.
- **`database`** (optional) — overrides the connection's default database for this query.
- **`limit`** (optional) — caps returned rows (hard ceiling 50,000). Prefer also adding a SQL `LIMIT`.

### Result shape

`QueryResult = { columns: string[], rows: Record<string, unknown>[], rowCount: number }`

- `columns` preserves the `SELECT` order (from ClickHouse's `meta`).
- `rows` are plain objects keyed by column name (ClickHouse `FORMAT JSON` `data`).
- Numeric columns come back as JSON numbers; large `Int64`/`UInt64`/`Decimal` values arrive as **strings** (ClickHouse renders them quoted to avoid precision loss) — parse if you need to compute on them.

### Discovering the schema

You won't know the user's tables up front. Discover them at runtime, then build the real query:

```sql
SHOW TABLES
DESCRIBE TABLE my_table
SELECT * FROM my_table LIMIT 5
```

## Errors

- Invalid endpoint / scheme → rejected before any network call (`400`).
- A non-read-only statement → rejected with "Only read-only queries are allowed" (`400`).
- ClickHouse errors (bad SQL, auth failure, unknown table) come back as the first line of ClickHouse's plain-text error, often prefixed `Code: NNN.` — surface it to the user.

## Nexow adapter notes

- Adapter: `app/connections/providers/clickhouse.ts` — pure `mapClickhouseResult()` maps ClickHouse `FORMAT JSON` (`{ meta, data }`) to `QueryResult`; the network + read-only guard live server-side.
- Proxy: `server/api/connections/clickhouse.post.ts`; SQL guard + URL builder in `server/utils/clickhouse.ts`.
- Scope is **data (query) only** — no account, positions, or trading. `fetchHistory`/`subscribe` exist only to satisfy the provider interface and throw, pointing the caller at `ctx.data.query`.
