# PostgreSQL

Local reference for the PostgreSQL connector in Nexow. Postgres is a **database** connector (`kind: db`), not a market venue: it serves the results of your own SQL queries, so a widget reads from it with `ctx.data.query(...)` rather than `history()` / `subscribe()`.

## Overview

PostgreSQL is the relational SQL database. Nexow talks to it over its **native wire protocol** (the binary protocol on TCP, default port `5432`) using the `pg` driver, server-side.

| Property      | Value                                                              |
| ------------- | ----------------------------------------------------------------- |
| **Endpoint**  | `host:port` (default `localhost:5432`) + database name            |
| **Auth**      | Username + password                                               |
| **Transport** | **Proxy-only** — routes through the Nexow server; no browser-direct |
| **Access**    | **Read-only** — only `SELECT` / `WITH` / `SHOW` / `TABLE` / `VALUES` / `EXPLAIN` run |

### Why proxy-only

1. **No browser transport** — Postgres has no HTTP interface; it speaks a binary protocol over a raw TCP socket that a browser cannot open. The Nexow server holds the `pg` connection.
2. **Read-only enforcement** — the Nexow server is the authoritative boundary: it rejects writes/DDL (a lexical guard) *and* opens the session with `default_transaction_read_only=on` so the database itself refuses any write that slips past. It also applies a statement timeout (15s) and caps the result set (50,000 rows). That can't be enforced from browser-reachable JS.

The DB password transits the proxy but is never persisted server-side.

## Connecting

The connect form collects:

| Field      | Stored as           | Notes                                                       |
| ---------- | ------------------- | ----------------------------------------------------------- |
| Host       | `meta.host`         | e.g. `localhost` or `db.example.com`.                       |
| Port       | `meta.port`         | Default `5432`.                                             |
| Database   | `meta.database`     | The database to connect to. Required.                       |
| User       | `meta.user`         | Defaults to `postgres`.                                     |
| SSL mode   | `meta.sslmode`      | `disable` (localhost), `require` (managed/cloud Postgres — encrypts without verifying the CA), or `verify-full`. |
| Password   | `apiKey` credential | The Postgres user's password. Required.                     |

`validate()` runs `SELECT 1` against the database to prove the host/port/database/user/password line up before the connection is saved.

## Querying from a widget

```js
const res = await ctx.data.query({
  sql: 'SELECT date_trunc(\'hour\', ts) AS hour, avg(price) AS px FROM trades GROUP BY 1 ORDER BY 1 DESC LIMIT 100',
  provider: 'postgres'
})
// res = { columns: ['hour','px'], rows: [{ hour: '…', px: 123.4 }, …], rowCount: 100 }
```

- **`sql`** (required) — a single read-only statement. Stacked statements (a second `;`-separated query) are rejected.
- **`provider`** — pass `'postgres'` explicitly.
- **`database`** (optional) — connect to a different database than the connection's default for this query.
- **`limit`** (optional) — caps returned rows (hard ceiling 50,000). Prefer also adding a SQL `LIMIT`.

### Result shape

`QueryResult = { columns: string[], rows: Record<string, unknown>[], rowCount: number }`

- `columns` preserves the `SELECT` order (from the driver's row description).
- `rows` are plain objects keyed by column name.
- Types cross the HTTP hop as JSON: `timestamp`/`date` arrive as ISO strings, `bigint`/`numeric` as **strings** (the `pg` driver renders them as strings to avoid precision loss) — parse if you need to compute on them. `json`/`jsonb` arrive as parsed objects.

### Discovering the schema

You won't know the user's tables up front. Discover them at runtime, then build the real query:

```sql
SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1
SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'my_table'
SELECT * FROM my_table LIMIT 5
```

## Errors

- Missing host / database, or a non-integer port → rejected before any network call (`400`).
- A non-read-only statement → rejected with "Only read-only queries are allowed" (`400`).
- Connection refused / host not found / timeout → a friendly `400` describing the connectivity problem.
- Authentication failure (`28P01`), unknown database (`3D000`), or a SQL syntax/permission error (SQLSTATE `42xxx`) → surfaced as a `400` with the database's message.

## Nexow adapter notes

- Adapter: `app/connections/providers/postgres.ts` — a thin forwarder; the network + read-only guard live server-side.
- Proxy: `server/api/connections/postgres.post.ts` (uses the `pg` driver); SQL guard, port/ssl mappers and the result normalizer in `server/utils/postgres.ts`.
- Scope is **data (query) only** — no account, positions, or trading. `fetchHistory`/`subscribe` exist only to satisfy the provider interface and throw, pointing the caller at `ctx.data.query`.
