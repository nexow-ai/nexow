# Weaviate

Local reference for the Weaviate connector in Nexow. Weaviate is a **database** connector (`kind: db`, `dbType: vector`), not a market venue: it serves **similarity-search** results and object reads/writes over your own classes, so a widget reads/writes it with `ctx.data.search(...)` / `scroll` / `retrieve` / `count` / `upsert` / `delete` rather than `history()` / `subscribe()`. Verified live against Weaviate 1.27.

## Overview

Weaviate is an open-source vector database. Nexow talks to it over its **REST v1 API** (schema/objects reads and writes) plus **GraphQL** (`POST /v1/graphql`) for search and aggregation.

| Property      | Value                                                                 |
| ------------- | ---------------------------------------------------------------------|
| **Endpoint**  | Your instance URL, e.g. `http://localhost:8080` (local) or a Weaviate Cloud cluster URL |
| **Auth**      | Optional API key — local anonymous-access instances need none; Weaviate Cloud requires one |
| **Output**    | JSON (REST objects) / GraphQL `{ data, errors? }`                    |
| **Transport** | **Proxy-only** — routes through the Nexow server; no browser-direct  |
| **Access**    | Read + write (search/browse + upsert/delete); class-drop (`DELETE /v1/schema/<class>`) is blocked at the proxy |

### Why proxy-only

A self-hosted Weaviate sits on `localhost` / a private network, and Weaviate Cloud sends no `Access-Control-Allow-Origin` for our origin, so the browser can't reach it directly. Routing through the Nexow server also keeps the API key (when set) off the wire to anyone but your own instance. The proxy's path allow-list is **method-aware**: `GET` may read `/v1/schema[/<class>]` and `/v1/objects`; `POST` may run `/v1/graphql` and create `/v1/objects`; `PUT` may replace one object (`/v1/objects/<class>/<id>`); `DELETE` may remove one object or run the filter-scoped batch delete (`/v1/batch/objects`) — but never `DELETE /v1/schema/<class>`, so a whole class can't be dropped through it. The API key transits the proxy but is never persisted server-side.

## Connecting

The connect form collects two fields:

| Field   | Stored as          | Notes                                                          |
| ------- | ------------------- | --------------------------------------------------------------- |
| URL     | `apiKey` credential | The Weaviate base URL incl. scheme + port. Required. |
| API key | `meta.secret`       | The Weaviate API key. Optional — leave blank for a local anonymous-access instance. |

(The URL rides in the `apiKey` credential slot — same convention as Qdrant — so the connect form renders and a keyless local instance still connects.)

`validate()` runs `GET /v1/schema` to prove the URL (and key, when set) line up before the connection is saved.

## Concepts

- A **collection**, in Nexow's vocabulary, is a Weaviate **class**. A **point** is a Weaviate **object**: `{ id (UUID), properties, vector(s) }`.
- **Search** returns the objects whose vectors are nearest a query vector, each with a similarity `score`.
- Object ids must be **UUIDs** — Weaviate rejects other id shapes.

## Reading from a widget

```js
// Browse what's there
const cols = await ctx.data.collections({ provider: 'weaviate' })
// -> [{ name, distance?, dimension? }]   // dimension only when a vectorizer module declares it

// Describe one collection (adds pointsCount from a GraphQL Aggregate count)
const info = await ctx.data.collection({ provider: 'weaviate', collection: 'Article' })

// Nearest-neighbour search with an embedding you already have
const hits = await ctx.data.search({
  provider: 'weaviate',
  collection: 'Article',
  vector: [0.12, -0.03, ...],
  limit: 10,
  filter: { path: ['wordCount'], operator: 'GreaterThan', valueInt: 1000 },
  withPayload: true
})
// -> [{ id, score, payload, vector? }]

// Search by an EXISTING object (no embedding needed)
const similar = await ctx.data.search({ provider: 'weaviate', collection: 'Article', id: '3b1e…-uuid', limit: 5 })

// Page through a collection (no query vector)
const page = await ctx.data.scroll({ provider: 'weaviate', collection: 'Article', limit: 50 })
// -> { points: [{ id, payload }], nextOffset }   // pass nextOffset back as `offset`

await ctx.data.retrieve({ provider: 'weaviate', collection: 'Article', ids: ['uuid-1', 'uuid-2'] })
await ctx.data.count({ provider: 'weaviate', collection: 'Article', filter })  // -> number
```

> **Embeddings + CSP:** widgets run in a sandbox with the network blocked, so you **cannot call an embeddings API** to turn text into a query `vector`. Prefer `search({ id })` (search by an existing object) and `scroll` / `retrieve` / `count`, which need no embedding. Only use `search({ vector })` when an embedding is supplied to you.

## Writing from a widget

```js
await ctx.data.upsert({
  provider: 'weaviate',
  collection: 'Article',
  points: [{ id: '3b1e…-uuid', vector: [...], payload: { title: 'Hello', wordCount: 1200 } }]
})
// -> { status: 'completed' }

await ctx.data.delete({ provider: 'weaviate', collection: 'Article', ids: ['3b1e…-uuid'] })
// or: ctx.data.delete({ provider: 'weaviate', collection: 'Article', filter: {...} })
```

`upsert` / `delete` **mutate your data** — gate them behind an explicit user action and an inline confirmation step, like placing an order. `wait` is ignored: Weaviate writes are synchronous.

## Parameters

- **`collection`** (required on every op except `collections`) — the Weaviate class name (letters/digits/underscore, must start with a letter).
- **`vector`** — a `number[]` query embedding (search). Mutually exclusive with **`id`** (search-by-example, mapped to GraphQL `nearObject`).
- **`using`** — named target vector, for classes with multiple named vectors (Weaviate 1.24+).
- **`filter`** — Weaviate's own where-filter JSON, passed through verbatim, e.g. `{ path: ['wordCount'], operator: 'GreaterThan', valueInt: 1000 }`. **`scroll` does not accept a `filter`** (the objects-list endpoint has no where support) and throws rather than silently ignoring it — use `search` with a `filter` instead.
- **`limit`** — result/page size (clamped 1–1000; default 10 for search, 50 for scroll).
- **`scoreThreshold`** — translated into a `nearVector`/`nearObject` `distance` bound (`distance = 1 - scoreThreshold`) rather than applied client-side.
- **`withPayload`** (default `true`) / **`withVector`** (default `false`) — what to return per point.
- **`offset`** (scroll) — the last returned object's UUID from the previous page, passed as the cursor (`after`).

## Result shapes

- `VectorPoint = { id, score?, payload?, vector? }`.
- **`score` is derived, not native**: Weaviate reports `_additional.distance` (0 = identical); the adapter maps `score = 1 - distance`. For cosine distance (which spans `[0, 2]`) this means `score` can go **negative** for strongly opposed vectors. For L2/dot metrics the subtraction is only a monotonic re-ordering, not a bounded similarity — don't treat it as a percentage.
- `payload` is the selected class properties. Search selects every **primitive** property automatically (one extra schema-read call per search); object/geo/phone/cross-reference properties need nested GraphQL sub-selections and are **not** included.
- `CollectionInfo = { name, pointsCount?, dimension?, distance?, status? }` — `dimension` is only reported when a vectorizer module declares it (`moduleConfig.<vectorizer>.dimensions`); a class using vectorizer `"none"` (bring-your-own vectors, the common case for widget-supplied embeddings) reports no dimension.
- Write ops return `{ status: 'completed' | 'partial' }` (`upsert` always `'completed'`; a filter `delete` reports `'partial'` if any deletes failed).

## Gotchas

- **Upsert is create-then-fallback-to-replace**: `POST /v1/objects` only creates (422 on an existing id) — the adapter catches that and retries with `PUT /v1/objects/<class>/<id>`, which replaces. There is no true partial-update.
- **Access is trust-based, not read-only-enforced**: unlike the SQL venues, Weaviate is a genuine read+write surface — `upsert`/`delete` are real capabilities, not blocked at the proxy. The proxy's guard is a **path/method allow-list** (SSRF + "no class-drop"), not a read-only boundary.
- Object ids must be UUIDs — arbitrary string/numeric ids are rejected by Weaviate itself.

## Nexow adapter notes

- Adapter: `app/connections/providers/weaviate.ts` — pure GraphQL query builders (`buildSearchQuery`, `buildAggregateQuery`) + result mappers (`mapWeaviateHit`, `mapWeaviateObject`, `mapWeaviateClassInfo`); the network and the SSRF/path guard live server-side.
- Proxy: `server/api/connections/weaviate.post.ts`; base-URL normalizer + method-aware path allow-list + error mapper in `server/utils/weaviate.ts`.
- Scope is **vector (search/scroll/retrieve/count/upsert/delete) only** — no account, positions, or trading. `fetchHistory`/`subscribe` exist only to satisfy the provider interface and throw, pointing the caller at the vector surface.
