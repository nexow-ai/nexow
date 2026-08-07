# Snowflake

Local reference for the Snowflake connector in Nexow. Snowflake is a **database** connector (`kind: db`, `dbType: sql`), not a market venue: it serves the results of your own SQL queries, so a widget reads from it with `ctx.data.query(...)` rather than `history()` / `subscribe()`.

## Overview

Snowflake is a cloud SQL data warehouse. Nexow talks to it over its **SQL REST API v2**: a statement is POSTed as JSON to `/api/v2/statements` and the result comes back as a JSON result set (no driver — Snowflake's official Node driver cannot ride the Workers bundle).

| Property      | Value                                                              |
| ------------- | ------------------------------------------------------------------|
| **Endpoint**  | Derived from the account identifier: `https://<account>.snowflakecomputing.com` |
| **Auth**      | `Authorization: Bearer <PAT>` + `X-Snowflake-Authorization-Token-Type: PROGRAMMATIC_ACCESS_TOKEN` |
| **Output**    | JSON (`resultSetMetaData.rowType` + `data` rows-as-string-arrays)  |
| **Transport** | **Proxy-only** — routes through the Nexow server; no browser-direct |
| **Access**    | **Read-only** — only `SELECT` / `WITH` / `SHOW` / `DESCRIBE`/`DESC` / `EXPLAIN` run |

### Auth is a PAT, not a password

The REST API only accepts a **programmatic access token (PAT)** — classic Snowflake passwords do not work on this endpoint. Create one in Snowsight under your user profile → Settings → Authentication → Programmatic access tokens. A pasted password fails `validate()` with a 401 that the proxy maps to an explicit "create a PAT" message rather than a bare "unauthorized".

### Why proxy-only

1. **CORS** — Snowflake's REST API sends no `Access-Control-Allow-Origin` for the app's origin, so the browser can't call it directly.
2. **Read-only enforcement** — the Nexow server is the authoritative boundary: it rejects anything that isn't a single read-only statement (`isReadOnlySnowflakeSql`) before any network call, and caps the result set. That can't be enforced from browser-reachable JS.

The PAT transits the proxy but is never persisted server-side.

## Connecting

The connect form collects five fields:

| Field               | Stored as       | Notes                                                        |
| ------------------- | ---------------- | ------------------------------------------------------------ |
| Account identifier  | `meta.account`   | e.g. `myorg-myaccount` (preferred) or a legacy locator like `xy12345.us-east-1`. Required. |
| User                | `meta.user`      | Login name — informational only; the PAT itself identifies the caller. |
| Password or token   | `apiKey` credential | The PAT. Required — see above.                            |
| Warehouse           | `meta.warehouse` | Optional. Passed to the statement when set.                  |
| Database             | `meta.database`  | Default database for unqualified table names. Optional.      |

`validate()` runs `SELECT 1` against the account (with the warehouse, when set) to prove the account + token line up before the connection is saved.

## Querying from a widget

```js
const res = await ctx.data.query({
  sql: 'SELECT date_trunc(\'hour\', ts) AS hour, avg(price) AS px FROM trades GROUP BY 1 ORDER BY 1 DESC LIMIT 100',
  provider: 'snowflake'
})
// res = { columns: ['HOUR','PX'], rows: [{ HOUR: '…', PX: 123.4 }, …], rowCount: 100 }
```

- **`sql`** (required) — a single read-only statement. Stacked statements (a second `;`-separated query) are rejected.
- **`provider`** — pass `'snowflake'` explicitly.
- **`database`** (optional) — overrides the connection's default database for this query.
- **`limit`** (optional) — caps returned rows (hard ceiling 50,000). Prefer also adding a SQL `LIMIT`.

### Async statements

Snowflake runs the statement synchronously for up to 30s; if it's still executing, the proxy polls the statement handle (1s interval, up to ~20 tries) before giving up with a 504 telling the caller to narrow the query or add a `LIMIT`.

### Result shape

`QueryResult = { columns: string[], rows: Record<string, unknown>[], rowCount: number }`

- `columns` preserves the `SELECT` order (from `resultSetMetaData.rowType`), and by default arrive **UPPERCASE** unless the query double-quotes the alias — that's Snowflake's own identifier casing, not something the adapter changes.
- `rows` are plain objects keyed by column name.
- Every cell arrives from Snowflake as a string or `null`; the mapper coerces `fixed`/`real` columns to `Number` (values beyond 2^53 lose precision — accepted) and `boolean` columns to `true`/`false`. Everything else (text, dates, timestamps, `variant`/JSON columns) stays the **string** Snowflake sent — parse dates/JSON yourself if you need to compute on them.

### Discovering the schema

You won't know the user's tables up front. Discover them at runtime, then build the real query:

```sql
SHOW TABLES
DESCRIBE TABLE my_table
SELECT * FROM my_table LIMIT 5
```

## Errors

- Missing PAT, missing SQL, or a malformed account identifier → rejected before any network call (`400`).
- A non-read-only statement → rejected with "Only read-only queries are allowed" (`400`).
- `401` → "Snowflake rejected the token" with the PAT-creation instructions (a pasted password is the most common cause).
- `404` with a non-JSON body → "Snowflake account not found — check the account identifier". (`*.snowflakecomputing.com` is wildcard DNS, so a typo'd account still resolves and serves an HTML "File not Found" page instead of a clean error.)
- Other Snowflake errors (bad SQL, missing warehouse, expired token scope) surface as the first line of Snowflake's own JSON error message.

## Nexow adapter notes

- Adapter: `app/connections/providers/snowflake.ts` — a thin forwarder; the network, polling and read-only guard live server-side.
- Proxy: `server/api/connections/snowflake.post.ts`; SQL guard, host builder, result mapper and error mapper in `server/utils/snowflake.ts`.
- Scope is **data (query) only** — no account, positions, or trading. `fetchHistory`/`subscribe` exist only to satisfy the provider interface and throw, pointing the caller at `ctx.data.query`.
