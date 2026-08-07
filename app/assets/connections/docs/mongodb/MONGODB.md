# MongoDB

Local reference for the MongoDB connector in Nexow. MongoDB is a **database** connector (`kind: db`, `dbType: nosql`), not a market venue: it serves the results of your own read commands, so a widget reads from it with `ctx.data.query(...)` rather than `history()` / `subscribe()`.

## Overview

MongoDB is a document (NoSQL) database. Nexow talks to it over its **native wire protocol** (binary, over TCP) using the official `mongodb` driver, server-side (imported lazily inside the proxy handler so the driver's weight is only paid when a MongoDB connection is actually used).

MongoDB has no SQL, so it rides the **same** `ctx.data.query` surface as the SQL venues, but `QueryParams.sql` is a **JSON command string**, not SQL text:

| Property      | Value                                                              |
| ------------- | ------------------------------------------------------------------|
| **Endpoint**  | A `mongodb://` or `mongodb+srv://` connection URI                 |
| **Auth**      | Credentials embedded in the URI                                   |
| **Output**    | `QueryResult` normalized from BSON documents                      |
| **Transport** | **Proxy-only** — routes through the Nexow server; no browser-direct |
| **Access**    | **Read-only** — only `find` / `aggregate` / `countDocuments` / `distinct` (+ `ping`) exist in the DSL |

### Why proxy-only

1. **No browser transport** — MongoDB speaks a binary protocol over a raw TCP socket a browser cannot open. The Nexow server holds the `mongodb` driver's connection.
2. **Read-only enforcement, structurally** — the DSL has no insert/update/delete op to smuggle a write through in the first place, and `aggregate` pipelines are deep-scanned (recursively, into `$facet`/`$lookup`/`$unionWith` sub-pipelines) for the two stages that persist results, `$out` and `$merge`, which are rejected wherever they appear. A `$limit` stage is also appended to every pipeline server-side so an aggregate can't stream an unbounded result. That can't be enforced from browser-reachable JS.

The connection URI (which embeds the credentials) transits the proxy but is never persisted server-side.

## Connecting

The connect form collects two fields:

| Field           | Stored as       | Notes                                                             |
| ---------------- | ---------------- | ------------------------------------------------------------------ |
| Connection URI   | `meta.uri`       | Must start with `mongodb://` or `mongodb+srv://`, e.g. `mongodb+srv://user:password@cluster.mongodb.net`. Required. Stored as a password-type field since it embeds the credentials — **not** the `apiKey` credential slot. |
| Database         | `meta.database`  | Default database; falls back to the database named in the URI path. Optional. |

`validate()` runs `db.command({ ping: 1 })` to prove the URI, credentials and network path line up before the connection is saved.

## Querying from a widget

The `sql` field is a JSON string describing the command:

```js
const res = await ctx.data.query({
  sql: JSON.stringify({
    collection: 'trades',
    op: 'find',
    filter: { symbol: 'BTCUSD' },
    projection: { _id: 0 },
    sort: { ts: -1 },
    limit: 100
  }),
  provider: 'mongodb'
})
// res = { columns: ['symbol','ts','price', …], rows: [{ symbol: 'BTCUSD', ts: '…', price: 123.4 }, …], rowCount: 100 }
```

- **`sql`** (required) — a JSON object string, never raw SQL. Top-level shape: `{ collection, op, filter?, projection?, sort?, limit?, pipeline?, key? }`.
- **`op`** (required) — one of:
  - `"find"` — `filter` / `projection` / `sort` / `limit`.
  - `"aggregate"` — needs a `pipeline` array of stage objects; `$out`/`$merge` anywhere in it (including nested sub-pipelines) are rejected.
  - `"countDocuments"` — `filter` only; returns one row `{ count }`.
  - `"distinct"` — needs a `key` field name (+ optional `filter`); returns one row per distinct value, keyed by `key`.
- **`collection`** (required except for the internal `ping` op) — the collection name.
- **`provider`** — pass `'mongodb'` explicitly.
- **`database`** (optional) — overrides the connection's default database for this query.
- **`limit`** (optional) — caps returned documents (hard ceiling 10,000 — lower than the SQL venues' 50k because documents are arbitrarily nested and heavier per row).

### Result shape

`QueryResult = { columns: string[], rows: Record<string, unknown>[], rowCount: number }`

- Documents have no fixed schema, so **`columns` is the union of top-level keys seen across the returned rows**, in first-seen order — not a fixed projection. A `find` with a narrow `projection` yields narrower `columns`.
- `rows` are the documents themselves (nested subdocuments stay nested objects). Crossing the HTTP hop means BSON types with a `toJSON` serialize to plain JSON: `ObjectId` → hex string, `Date` → ISO string.
- `countDocuments` returns `{ columns: ['count'], rows: [{ count: N }], rowCount: 1 }`; `distinct` returns `{ columns: [key], rows: [{ [key]: value }, …], rowCount }`.

### Discovering the schema

There's no schema to introspect — MongoDB is schemaless. Discover shape at runtime instead:

```js
// Sample a few documents to see what fields exist
JSON.stringify({ collection: 'trades', op: 'find', filter: {}, limit: 5 })
```

## Errors

- Missing/malformed URI (not `mongodb://` or `mongodb+srv://`), or a command that doesn't parse as JSON / has an unknown `op` / is missing `collection` or `key` → rejected before any network call (`400`).
- An `aggregate` pipeline containing `$out` or `$merge` → rejected with "Read-only connection: the $out aggregation stage writes and is not allowed" (`400`).
- Server selection / network failures (bad host, unreachable cluster) → "Could not reach MongoDB — check the connection URI (host, replica set, network access list)" (`400`).
- Authentication failure → "MongoDB authentication failed — check the username and password in the URI" (`400`). Authorization failure (user lacks access to that database/collection) → a distinct `400` message.
- Anything else → a generic `502`.

## Nexow adapter notes

- Adapter: `app/connections/providers/mongodb.ts` — a thin forwarder; the network (the `mongodb` driver) and DSL validation live server-side. Export name is `mongodb` — no collision risk, since the `mongodb` npm driver is only ever imported server-side.
- Proxy: `server/api/connections/mongodb.post.ts` (one-shot client per request, always closed); command DSL parser/validator, pipeline write-stage guard, URI checker, document→row normalizer and error mapper in `server/utils/mongodb.ts`.
- Scope is **data (query) only** — no account, positions, or trading. `fetchHistory`/`subscribe` exist only to satisfy the provider interface and throw, pointing the caller at `ctx.data.query`.
