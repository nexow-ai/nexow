# Qdrant

Local reference for the Qdrant connector in Nexow. Qdrant is a **database** connector (`kind: db`, `dbType: vector`), not a market venue: it serves **similarity-search** results and point reads/writes over your own collections, so a widget reads/writes it with `ctx.data.search(...)` / `scroll` / `retrieve` / `count` / `upsert` / `delete` rather than `history()` / `subscribe()`. Derived from the [official Qdrant REST docs](https://qdrant.tech/documentation/).

## Overview

Qdrant is an open-source vector database. Nexow talks to it over its **REST API**: each operation is a small JSON request to a `/collections/...` path. A response is wrapped as `{ result, status, time }`; the adapter unwraps `result`.

| Property      | Value                                                                 |
| ------------- | -------------------------------------------------------------------- |
| **Endpoint**  | Your instance URL, e.g. `http://localhost:6333` (local) or `https://xyz.cloud.qdrant.io:6333` (Cloud) |
| **Auth**      | `api-key` header — optional (local needs none; Qdrant Cloud requires it) |
| **Output**    | JSON (`{ result, status, time }`)                                    |
| **Transport** | **Proxy-only** — routes through the Nexow server; no browser-direct  |
| **Access**    | Read + write (search/browse + upsert/delete); collection drops are blocked at the proxy |

### Why proxy-only

A self-hosted Qdrant sits on `localhost` / a private network, and Qdrant Cloud sends no `Access-Control-Allow-Origin` for our origin, so the browser can't reach it directly. Routing through the Nexow server also keeps the API key (when set) off the wire to anyone but your own instance. The proxy restricts the reachable surface to the `/collections` endpoints and the GET/POST/PUT methods — so a collection can't be dropped (DELETE) through it. The API key transits the proxy but is never persisted server-side.

## Connecting

The connect form collects two fields:

| Field   | Stored as          | Notes                                                          |
| ------- | ------------------ | ------------------------------------------------------------- |
| URL     | `apiKey` credential | The Qdrant base URL incl. scheme + port. Required. Default `http://localhost:6333`. |
| API key | `meta.secret`      | The Qdrant API key. Optional — leave blank for a local instance. |

`validate()` runs `GET /collections` to prove the URL (and key, when set) line up before the connection is saved.

## Concepts

- A **collection** is a named set of **points**. A **point** is `{ id, vector, payload }`: an embedding (`vector`, a `number[]`) plus arbitrary JSON metadata (`payload`).
- **Search** returns the points whose vectors are nearest a query vector, each with a similarity `score`.
- A collection's `dimension` (vector length) and `distance` metric (`Cosine` / `Euclid` / `Dot`) are fixed at creation — read them with `ctx.data.collection({ collection })`.

### `score` direction depends on the metric — CHECK IT BEFORE RANKING

Qdrant always returns results already ordered best-first, so *rendering them in
order is always correct*. But the raw `score` number does **not** mean the same
thing across metrics, so any bar/threshold/"top match %" UI must branch on the
collection's `distance`:

| `distance` | `score` is | Better is |
| --- | --- | --- |
| `Cosine` | cosine similarity, roughly −1…1 | **higher** |
| `Dot` | dot product, unbounded | **higher** |
| `Euclid` | the L2 **distance** (0 = identical), unbounded | **lower** |

`scoreThreshold` follows the same flip: for `Cosine`/`Dot` it drops results
*below* the value, for `Euclid` it drops results *above* it. Read the metric with
`ctx.data.collection({ collection })` first; never hardcode "higher = better", and
never render a Euclid score as a 0–100% similarity bar.

## Reading from a widget

```js
// Browse what's there — NAMES ONLY (see "Result shapes" below)
const cols = await ctx.data.collections({ provider: 'qdrant' })
// -> [{ name: 'docs' }, { name: 'faqs' }]

// Then describe the one you want — this is what carries the size + metric
const info = await ctx.data.collection({ provider: 'qdrant', collection: 'docs' })
// -> { name, pointsCount, dimension, distance, status }

// Nearest-neighbour search with an embedding you already have
const hits = await ctx.data.search({
  provider: 'qdrant',
  collection: 'docs',
  vector: [0.12, -0.03, ...],   // length must match the collection's dimension
  limit: 10,
  filter: { must: [{ key: 'lang', match: { value: 'en' } }] },
  withPayload: true
})
// -> [{ id, score, payload, vector? }]

// Search by an EXISTING point (no embedding needed) — routed to Qdrant's
// /points/recommend with the id as the single positive example
const similar = await ctx.data.search({ provider: 'qdrant', collection: 'docs', id: 42, limit: 5 })

// Page through a collection (no query vector)
const page = await ctx.data.scroll({ provider: 'qdrant', collection: 'docs', limit: 50 })
// -> { points: [{ id, payload }], nextOffset }   // pass nextOffset back as `offset`

await ctx.data.retrieve({ provider: 'qdrant', collection: 'docs', ids: [1, 2, 3] })
await ctx.data.count({ provider: 'qdrant', collection: 'docs', filter })  // -> number
```

> **Embeddings + CSP:** widgets run in a sandbox with the network blocked, so you **cannot call an embeddings API** to turn text into a query `vector`. Prefer `search({ id })` (search by an existing point) and `scroll` / `retrieve` / `count`, which need no embedding. Only use `search({ vector })` when an embedding is supplied to you — via `ctx.state`, a linked widget's event, or pasted by the user.

## Writing from a widget

```js
await ctx.data.upsert({
  provider: 'qdrant',
  collection: 'docs',
  points: [{ id: 100, vector: [...], payload: { title: 'Hello' } }]
})
// -> { status, operationId }

await ctx.data.delete({ provider: 'qdrant', collection: 'docs', ids: [100] })
// or: ctx.data.delete({ provider: 'qdrant', collection: 'docs', filter: {...} })
```

`upsert` / `delete` **mutate your data** — gate them behind an explicit user action and an inline confirmation step, like placing an order. Both default to `wait: true` (block until applied).

## Parameters

- **`collection`** (required on every op except `collections`) — the collection name.
- **`vector`** — a `number[]` query embedding (search). Mutually exclusive with **`id`** (search by example).
- **`using`** — for collections with multiple **named** vectors, which one to query.
- **`filter`** — Qdrant's native filter object (`{ must, should, must_not }` with `match` / `range` clauses), passed through verbatim. See the [filtering docs](https://qdrant.tech/documentation/concepts/filtering/).
- **`limit`** — result/page size (clamped 1–1000; default 10 for search, 50 for scroll).
- **`scoreThreshold`** — drop search results below this score.
- **`withPayload`** (default `true`) / **`withVector`** (default `false`) — what to return per point.
- **`offset`** (scroll) — the opaque cursor from the previous page's `nextOffset`.

## Result shapes

- `VectorPoint = { id, score?, payload?, vector? }` — `score` only on search results; `vector` only when `withVector` was set. `payload` is `null` (not omitted) when the point has none.
- `CollectionInfo = { name, pointsCount?, dimension?, distance?, status? }` — but **`ctx.data.collections()` fills in `name` ONLY**: Qdrant's `GET /collections` returns nothing else, so `pointsCount` / `dimension` / `distance` / `status` are `undefined` there. Call `ctx.data.collection({ collection })` per collection to get them (that reads `GET /collections/{name}`). `dimension`/`distance` stay undefined for collections with multiple **named** vectors — there is no single value to report; use `using` to pick one when searching.
- `ctx.data.count()` returns a plain `number` (an EXACT count — the adapter always sends `exact: true`, which is slower than Qdrant's approximate mode on large collections).
- Write ops return `{ status, operationId? }` — `status` is Qdrant's own word (`'acknowledged'` / `'completed'`), and is the string `'unknown'` if the venue reports none.
