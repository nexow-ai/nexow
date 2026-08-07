# MySQL

Local reference for the MySQL connector in Nexow. MySQL is a **database** connector (`kind: db`, `dbType: sql`), not a market venue: it serves the results of your own SQL queries, so a widget reads from it with `ctx.data.query(...)` rather than `history()` / `subscribe()`.

## Overview

MySQL is the relational SQL database. Nexow talks to it over its **native wire protocol** (binary, over TCP, default port `3306`) using the `mysql2/promise` driver, server-side (imported lazily inside the proxy handler so the driver's weight is only paid when a MySQL connection is actually used).

| Property      | Value                                                              |
| ------------- | ------------------------------------------------------------------|
| **Endpoint**  | `host:port` (default port `3306`) + database name                 |
| **Auth**      | Username + password                                                |
| **Transport** | **Proxy-only** — routes through the Nexow server; no browser-direct |
| **Access**    | **Read-only** — only `SELECT` / `WITH` / `SHOW` / `DESCRIBE`/`DESC` / `EXPLAIN` run |

### Why proxy-only

1. **No browser transport** — MySQL speaks a binary protocol over a raw TCP socket a browser cannot open. The Nexow server holds the `mysql2` connection.
2. **Read-only enforcement, three ways** — (1) a lexical guard (`isReadOnlyMysqlSql`) rejects anything that isn't a single read-only statement before any network call; (2) the proxy runs `SET SESSION TRANSACTION READ ONLY` before the user's SQL — since autocommit makes every statement its own implicit transaction, MySQL itself then refuses any write that slips past the guard; (3) the driver's `multipleStatements` option is left off, so a stacked-statement rider is a hard error rather than silently executing. A 15s query timeout and a row cap bound runaway queries. That can't be enforced from browser-reachable JS.

The password transits the proxy but is never persisted server-side.

## Connecting

The connect form collects five fields:

| Field    | Stored as           | Notes                                                       |
| -------- | -------------------- | ------------------------------------------------------------ |
| Host     | `meta.host`          | e.g. `localhost` or `db.example.com`. Required.               |
| Port     | `meta.port`          | Default `3306`.                                               |
| Database | `meta.database`      | The database to connect to. Required.                         |
| User     | `meta.user`          | Defaults to `root`.                                            |
| Password | `apiKey` credential  | The MySQL user's password.                                    |

There is no explicit SSL-mode field on this connect form (unlike Postgres) — the proxy accepts an `ssl` meta value (`disable` default / `require` / `verify-ca` / `verify-full`) when set, mapping `require`/`prefer` to TLS without chain verification and `verify-ca`/`verify-full` to full verification.

`validate()` runs `SELECT 1` against the database to prove the host/port/database/user/password line up before the connection is saved.

## Querying from a widget

```js
const res = await ctx.data.query({
  sql: "SELECT DATE_FORMAT(ts, '%Y-%m-%d %H:00:00') AS hour, AVG(price) AS px FROM trades GROUP BY 1 ORDER BY 1 DESC LIMIT 100",
  provider: 'mysql'
})
// res = { columns: ['hour','px'], rows: [{ hour: '…', px: 123.4 }, …], rowCount: 100 }
```

- **`sql`** (required) — a single read-only statement. Stacked statements (a second `;`-separated query) are rejected.
- **`provider`** — pass `'mysql'` explicitly.
- **`database`** (optional) — connect to a different database than the connection's default for this query.
- **`limit`** (optional) — caps returned rows (hard ceiling 50,000). Prefer also adding a SQL `LIMIT`.

### Result shape

`QueryResult = { columns: string[], rows: Record<string, unknown>[], rowCount: number }`

- `columns` preserves the `SELECT` order from the driver's field packets; if the driver reports no fields it falls back to the union of row keys.
- `rows` are plain objects keyed by column name.
- Types cross the HTTP hop as JSON: `DATE`/`DATETIME`/`TIMESTAMP` arrive as ISO strings, `DECIMAL` as strings (precision preserved) — parse if you need to compute on them.

### Discovering the schema

You won't know the user's tables up front. Discover them at runtime, then build the real query:

```sql
SHOW TABLES
DESCRIBE my_table
SELECT * FROM my_table LIMIT 5
```

## Errors

- Missing host / database, or a non-integer / out-of-range port → rejected before any network call (`400`).
- A non-read-only statement → rejected with "Only read-only queries are allowed" (`400`).
- Connection refused / host not found / timeout → a friendly `400` describing the connectivity problem (`ECONNREFUSED`, `ENOTFOUND`, `ETIMEDOUT`).
- Authentication failure (`ER_ACCESS_DENIED_ERROR`) → "MySQL authentication failed — check the username and password" (`400`). Unknown database (`ER_BAD_DB_ERROR`) → a distinct `400`.
- A write that somehow reaches the read-only session (`ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION`) → "Read-only connection: only SELECT/WITH/SHOW/DESCRIBE/EXPLAIN are allowed" (`400`).
- Other MySQL server errors (bad SQL, unknown table/column) surface as the first line of MySQL's own error message.

## Nexow adapter notes

- Adapter: `app/connections/providers/mysql.ts` — a thin forwarder; the network + read-only guard live server-side.
- Proxy: `server/api/connections/mysql.post.ts` (uses `mysql2/promise`); SQL guard, port parser, SSL mapper and result normalizer in `server/utils/mysql.ts`.
- Scope is **data (query) only** — no account, positions, or trading. `fetchHistory`/`subscribe` exist only to satisfy the provider interface and throw, pointing the caller at `ctx.data.query`.
