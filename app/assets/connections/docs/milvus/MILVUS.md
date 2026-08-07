# Milvus

Local reference for the Milvus connector in Nexow. Milvus is a **database** connector (`kind: db`, `dbType: vector`), not a market venue: it serves **similarity-search** results and entity reads/writes over your own collections, so a widget reads/writes it with `ctx.data.search(...)` / `scroll` / `retrieve` / `count` / `upsert` / `delete` rather than `history()` / `subscribe()`. Verified live against Milvus v2.4.15 standalone.

## Overview

Milvus is an open-source vector database. Nexow talks to it over its **RESTful API v2** (`/v2/vectordb/…`), which is **POST-only** — even reads (list/describe/get/query) are POSTs, so there's nothing to distinguish by HTTP method the way the other vector venues do.

| Property      | Value                                                                 |
| ------------- | ---------------------------------------------------------------------|
| **Endpoint**  | Your instance URI, e.g. `http://localhost:19530` (local/self-hosted, default port doubles as gRPC's) or a Zilliz Cloud URL (`https`) |
| **Auth**      | Optional token — `user:password` for self-hosted, or a Zilliz Cloud API key |
| **Output**    | JSON envelope `{ code, data, message? }` — Milvus reports **application failures as HTTP 200** with `code != 0`; the adapter unwraps this and throws `message` on a non-zero code |
| **Transport** | **Proxy-only** — routes through the Nexow server; no browser-direct  |
| **Access**    | Read + write (search/browse + upsert/delete); scoped to **eight allow-listed endpoints** — collection/partition/user/role management (e.g. `/collections/drop`) is unreachable |

### Why proxy-only

A self-hosted Milvus sits on `localhost` / a private network, and Zilliz Cloud sends no CORS for our origin, so the browser can't reach it directly. Routing through the Nexow server also keeps the token off the wire to anyone but your own instance, and restricts the reachable surface to exactly the eight endpoints the adapter uses — `/collections/drop` and everything else under `/v2/vectordb` (partition/user/role management) stays unreachable. The token transits the proxy but is never persisted server-side.

## Connecting

The connect form collects three fields:

| Field    | Stored as       | Notes                                                              |
| -------- | ----------------- | --------------------------------------------------------------------|
| URI      | `meta.uri`         | The Milvus endpoint, default `http://localhost:19530`. Required.   |
| Token    | `apiKey` credential | `user:password` (self-hosted) or a Zilliz Cloud API key. Optional. |
| Database | `meta.database`    | Defaults to `default`. Sent as `dbName` on every call when set.    |

`validate()` runs `POST /v2/vectordb/collections/list` to prove the endpoint (and token/database, when set) line up before the connection is saved.

## Concepts

- A **collection** is a named set of entities, each with a primary key, one or more vector fields, and scalar fields. Milvus's default primary-key field name is `id`.
- **Search** returns the entities nearest a query vector, each with a `distance` (mapped straight through as `score` — see the scoring caveat below).
- **Filters are boolean-expression strings**, not JSON, unlike every other vector venue here.

## Reading from a widget

```js
// Browse what's there
const cols = await ctx.data.collections({ provider: 'milvus' })
// -> [{ name }]

// Describe one collection (dimension + metric + load status + accurate point count)
const info = await ctx.data.collection({ provider: 'milvus', collection: 'docs' })
// -> { name, dimension?, distance?, status?, pointsCount? }

// Nearest-neighbour search with an embedding you already have
const hits = await ctx.data.search({
  provider: 'milvus',
  collection: 'docs',
  vector: [0.12, -0.03, ...],
  limit: 10,
  filter: { expr: "wordCount > 1000 and title like 'a%'" },
  withPayload: true
})
// -> [{ id, score, payload, vector? }]

// Page through a collection (numeric offset/limit paging)
const page = await ctx.data.scroll({ provider: 'milvus', collection: 'docs', limit: 50 })
// -> { points: [{ id, payload }], nextOffset }   // nextOffset is a number; pass it back as `offset`

await ctx.data.retrieve({ provider: 'milvus', collection: 'docs', ids: [1, 2, 3] })
await ctx.data.count({ provider: 'milvus', collection: 'docs', filter: { expr: "wordCount > 1000" } })  // -> number
```

> **Embeddings + CSP:** widgets run in a sandbox with the network blocked, so you **cannot call an embeddings API** to turn text into a query `vector`. Milvus's REST v2 has **no search-by-example** at all (unlike Qdrant/Weaviate/Pinecone) — `search` always requires a `vector`. To find things similar to an existing point, `retrieve` it first and pass its `vector` into `search`.

## Writing from a widget

```js
await ctx.data.upsert({
  provider: 'milvus',
  collection: 'docs',
  points: [{ id: 100, vector: [...], payload: { title: 'Hello' } }]
})
// -> { status: 'completed' }

await ctx.data.delete({ provider: 'milvus', collection: 'docs', ids: [100] })
// or: ctx.data.delete({ provider: 'milvus', collection: 'docs', filter: { expr: "id in [1, 2]" } })
```

`upsert` / `delete` **mutate your data** — gate them behind an explicit user action and an inline confirmation step, like placing an order. `wait` is ignored: Milvus applies writes asynchronously. Upsert spreads payload fields flat alongside `id` + `vector` (dynamic fields land in Milvus's `$meta` when the collection enables them).

## Parameters

- **`collection`** (required on every op except `collections`) — the collection name.
- **`vector`** — a `number[]` query embedding. **Required** for search — there is no `id` (search-by-example) option on this venue.
- **`using`** — named vector field for a multi-vector collection (`annsField`).
- **`filter`** — **must** be `{ expr: "<Milvus boolean expression string>" }`, e.g. `{ expr: "wordCount > 1000 and title like 'a%'" }`. Any other shape throws — there is no JSON filter dialect on this venue, only pass-through expr strings.
- **`limit`** — result/page size (clamped 1–1000).
- **`scoreThreshold`** — applied client-side as `score >= threshold`. Only meaningful for **COSINE/IP** metric collections (see scoring below) — applying it to an L2 collection inverts the intent.
- **`withPayload`** (default `true`) / **`withVector`** (default `false`) — what to return per point.
- **`offset`** (scroll) — a plain **number** (not an opaque cursor like the other venues), capped by Milvus at `offset + limit <= 16384` — deeper scrolls fail upstream with Milvus's own message.

## Result shapes

- `VectorPoint = { id, score?, payload?, vector? }`.
- **`score` = Milvus's raw `distance`, unchanged.** For **COSINE**/**IP** metrics this is a true similarity (higher = closer, verified live). For **L2** it is a true *distance* (**lower** = closer) — the field is called `score` either way, so check the collection's metric (`ctx.data.collection(...).distance`) before assuming "higher is better".
- `payload` is every non-`id`/`vector`/`distance` field on the row; a field literally named `vector` is promoted to the point's `vector` when `withVector` is requested and always excluded from `payload`.
- `CollectionInfo = { name, pointsCount?, dimension?, distance?, status? }` — `dimension` from the first vector field's `dim` param, `distance` from the first index's `metricType`, `status` from the load state (e.g. `'LoadStateLoaded'`).
- Write ops return `{ status: 'completed' | 'unknown' }`.

## Gotchas

- **Count uses a query, not stats.** `vectorCount` runs `entities/query` with `outputFields: ['count(*)']` rather than `collections/get_stats`, because `get_stats`' `rowCount` **lags until segments flush** (observed reporting 0 against a true 3, live) — the query path is the accurate one. `getCollection`'s `pointsCount` falls back to `get_stats` only when the query path fails (e.g. collection not loaded).
- **Delete-by-ids assumes the primary key field is named `id`** (`buildMilvusIdExpr` builds `id in [...]`) — collections with a custom primary-key name must delete via `filter: { expr: "myPk in [1, 2]" }` instead.
- **No search-by-example.** Milvus's REST v2 `entities/search` has no id-based nearest-neighbour mode; retrieve the point and search with its vector.
- **Access is trust-based, not read-only-enforced**: unlike the SQL venues, Milvus is a genuine read+write surface — `upsert`/`delete` are real capabilities, not blocked at the proxy. The proxy's guard is a **path allow-list** (eight endpoints; `/collections/drop` and admin endpoints unreachable), not a read-only boundary.
- Milvus answers **application** errors as HTTP 200 with `{ code != 0, message }` — a transport-level error mapper (`server/utils/milvus.ts`) only ever sees genuine network/auth/proxy failures; everything else is unwrapped and thrown client-side in the adapter.

## Nexow adapter notes

- Adapter: `app/connections/providers/milvus.ts` — pure result mappers (`mapMilvusRow`, `mapMilvusCollectionInfo`, `milvusFilterExpr`, `buildMilvusIdExpr`); the network and the SSRF/path guard live server-side.
- Proxy: `server/api/connections/milvus.post.ts`; URI normalizer, the eight-endpoint allow-list and error mapper in `server/utils/milvus.ts`.
- Scope is **vector (search/scroll/retrieve/count/upsert/delete) only** — no account, positions, or trading. `fetchHistory`/`subscribe` exist only to satisfy the provider interface and throw, pointing the caller at the vector surface.
