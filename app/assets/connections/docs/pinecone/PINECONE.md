# Pinecone

Local reference for the Pinecone connector in Nexow. Pinecone is a **database** connector (`kind: db`, `dbType: vector`), not a market venue: it serves **similarity-search** results and vector reads/writes over your own index, so a widget reads/writes it with `ctx.data.search(...)` / `scroll` / `retrieve` / `count` / `upsert` / `delete` rather than `history()` / `subscribe()`.

## Overview

Pinecone is a managed vector database. Nexow talks to it over its **per-index data-plane REST API** — every index has its own host (e.g. `https://my-index-abc.svc.us-east-1.pinecone.io`), distinct from Pinecone's control plane (`api.pinecone.io`, which manages indexes/API keys and is **not** reachable through this connector at all).

| Property      | Value                                                                 |
| ------------- | ---------------------------------------------------------------------|
| **Endpoint**  | The index's own data-plane host, e.g. `https://my-index-abc.svc.us-east-1.pinecone.io` (or a local `Pinecone Local` dev container) |
| **Auth**      | `Api-Key` header (required) + a pinned `X-Pinecone-API-Version` (currently `2026-04`) |
| **Output**    | JSON                                                                  |
| **Transport** | **Proxy-only** — routes through the Nexow server; no browser-direct  |
| **Access**    | Read + write (search/browse + upsert/delete) — scoped to **six data-plane endpoints only**; the control plane is unreachable |

### Why proxy-only

Pinecone sends no CORS for our origin and every call carries the API key, so the browser can't call it directly. Routing through the Nexow server keeps the key off the wire to anyone but the user's own index, and restricts the reachable surface to exactly the six data-plane paths the adapter uses (`/query`, `/describe_index_stats`, `/vectors/fetch`, `/vectors/list`, `/vectors/upsert`, `/vectors/delete`) — the control plane (create/delete indexes, mint API keys) is simply not in the allow-list, so nothing reaches it even if a request tried. The API key transits the proxy but is never persisted server-side.

## Connecting

The connect form collects two fields:

| Field       | Stored as       | Notes                                                          |
| ----------- | ----------------- | ----------------------------------------------------------------|
| API key     | `apiKey` credential | The Pinecone API key. Required.                              |
| Index host  | `meta.indexHost`   | The index's data-plane host, shown on the index page of the Pinecone console (a bare host without scheme is fine — `https` is assumed). Required. |

`validate()` runs `POST /describe_index_stats` to prove the key + host line up before the connection is saved.

## Concepts

- A **collection**, in Nexow's vocabulary, maps to a Pinecone **namespace** within the one connected index — **not** Pinecone's own "collection" concept (a static index snapshot, unrelated). The default namespace is the empty string `''`; pass `collection: ''` or omit it to address the default namespace.
- **Search** returns the vectors nearest a query vector, each with a similarity `score`, scoped to a namespace.
- Ids are strings; ids passed as numbers are stringified on the way out.

## Reading from a widget

```js
// Browse namespaces (from describe_index_stats)
const cols = await ctx.data.collections({ provider: 'pinecone' })
// -> [{ name, pointsCount, dimension? }]   // name '' = default namespace

const info = await ctx.data.collection({ provider: 'pinecone', collection: 'docs' })

// Nearest-neighbour search with an embedding you already have
const hits = await ctx.data.search({
  provider: 'pinecone',
  collection: 'docs',
  vector: [0.12, -0.03, ...],
  limit: 10,
  filter: { genre: { $eq: 'drama' } },
  withPayload: true
})
// -> [{ id, score, payload, vector? }]

// Search by an EXISTING point (no embedding needed)
const similar = await ctx.data.search({ provider: 'pinecone', collection: 'docs', id: '42', limit: 5 })

// Page through a namespace (no query vector) — SERVERLESS INDEXES ONLY, see Gotchas
const page = await ctx.data.scroll({ provider: 'pinecone', collection: 'docs', limit: 50 })
// -> { points: [{ id, payload }], nextOffset }

await ctx.data.retrieve({ provider: 'pinecone', collection: 'docs', ids: ['1', '2', '3'] })
await ctx.data.count({ provider: 'pinecone', collection: 'docs' })  // -> number; NO filter support, see Gotchas
```

> **Embeddings + CSP:** widgets run in a sandbox with the network blocked, so you **cannot call an embeddings API** to turn text into a query `vector`. Prefer `search({ id })` (search by an existing point) and `scroll` / `retrieve` / `count`, which need no embedding. Only use `search({ vector })` when an embedding is supplied to you.

## Writing from a widget

```js
await ctx.data.upsert({
  provider: 'pinecone',
  collection: 'docs',
  points: [{ id: '100', vector: [...], payload: { title: 'Hello' } }]
})
// -> { status: 'completed' }

await ctx.data.delete({ provider: 'pinecone', collection: 'docs', ids: ['100'] })
```

`upsert` / `delete` **mutate your data** — gate them behind an explicit user action and an inline confirmation step, like placing an order. `wait` is ignored: Pinecone writes are acknowledged asynchronously and become visible after Pinecone's own indexing lag (there is no "block until applied" option).

## Parameters

- **`collection`** — the namespace (`''` = default). Optional everywhere; omitting it addresses the default namespace.
- **`vector`** — a `number[]` query embedding (search). Mutually exclusive with **`id`** (search-by-example).
- **`using`** — **not supported**: Pinecone has no named-vector concept, and passing `using` throws.
- **`filter`** — Pinecone's metadata-filter JSON, passed through verbatim, e.g. `{ genre: { $eq: 'drama' } }`. Accepted on `search`; **not** accepted on `scroll` (throws) or `count` (throws) — see Gotchas.
- **`limit`** — result size (search: clamped 1–1000; scroll: clamped 1–100, since the underlying list endpoint caps pages at 100 ids regardless of what's requested).
- **`scoreThreshold`** — applied **client-side** after the query returns (Pinecone's `/query` has no native threshold parameter).
- **`withPayload`** (default `true`) / **`withVector`** (default `false`) — what to return per point.
- **`offset`** (scroll) — the `paginationToken` from the previous page's `nextOffset`.

## Result shapes

- `VectorPoint = { id, score?, payload?, vector? }` — `score` only on search matches (from `/query`); `payload` from `metadata`; `vector` from `values`, only when `withVector` was set (fetch always returns values upstream, but the adapter drops them unless asked).
- `CollectionInfo = { name, pointsCount, dimension? }` — `pointsCount` per namespace from `describe_index_stats`; a namespace with no writes yet simply reports `0` (Pinecone namespaces come into existence on first write, so an empty one may not appear in the stats at all — the adapter fills that gap).
- Write ops return `{ status: 'completed' | 'unknown' }`.

## Gotchas

- **Scroll is serverless-only.** `GET /vectors/list` (which `scroll` uses) is a **serverless-index-only** endpoint — calling it against a pod-based index fails upstream, and the adapter surfaces that 4xx with an explicit "Pinecone can only scroll SERVERLESS indexes" message rather than a bare error.
- **`count` cannot filter.** `describe_index_stats` reports per-namespace totals only, with no filter parameter — passing a `filter` to `count` throws immediately rather than silently ignoring it or returning a wrong number.
- **Filter deletes are pod-index-only.** `delete({ filter })` is rejected upstream on serverless indexes (delete by `ids` there instead); the adapter does not special-case this — the upstream error surfaces as-is.
- **No named vectors.** Every point needs a flat `vector: number[]` — `using` and multi-vector points are not a Pinecone concept.
- **Access is trust-based, not read-only-enforced**: unlike the SQL venues, Pinecone is a genuine read+write surface — `upsert`/`delete` are real capabilities, not blocked at the proxy. The proxy's guard is a **path allow-list scoped to the data plane** (control-plane index/key management is simply unreachable), not a read-only boundary.

## Nexow adapter notes

- Adapter: `app/connections/providers/pinecone.ts` — pure result mappers (`mapPineconeVector`, `mapPineconeNamespaceInfo`, `mapPineconeNamespaces`); the network and the SSRF/path guard live server-side.
- Proxy: `server/api/connections/pinecone.post.ts`; index-host normalizer, the six-endpoint allow-list, the pinned API version and error mapper in `server/utils/pinecone.ts`.
- Scope is **vector (search/scroll/retrieve/count/upsert/delete) only** — no account, positions, or trading. `fetchHistory`/`subscribe` exist only to satisfy the provider interface and throw, pointing the caller at the vector surface.
