// Pinecone — a managed VECTOR database, reached over its per-index data-plane
// REST API. Like Qdrant it is a DATABASE connector (kind=db, dbType=vector), not
// a market venue: it serves similarity-search results and vector reads/writes
// over the user's OWN index of embeddings + metadata, not candles. So it
// implements the optional VECTOR surface (listCollections / getCollection /
// vectorSearch / vectorRetrieve / vectorScroll / vectorCount / vectorUpsert /
// vectorDelete) instead of meaningful fetchHistory/subscribe, and a widget
// reads/writes it with ctx.data.search/retrieve/scroll/count/upsert/delete
// ({ provider: 'pinecone', … }).
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/pinecone, which pins X-Pinecone-API-Version (see
// server/utils/pinecone.ts). Pinecone sends no CORS for our origin and every call
// carries the API key, so there is no browser-direct toggle (see
// DIRECT_BLOCKED_VENUES). The result mappers below are pure and unit-tested; the
// network + the SSRF/path guard live server-side.
//
// The connection stores the Pinecone API key as `apiKey` and the index's
// data-plane host as `indexHost` (meta.indexHost — shown in the Pinecone console;
// a bare host is fine, https is assumed).
//
// Venue-specific semantics:
// - COLLECTIONS map to NAMESPACES within the one connected index (Pinecone's own
//   "collection" concept is a static index snapshot — not this). The default
//   namespace is the empty string '' and is listed under that raw name on
//   purpose; pass collection: '' (or omit it) to address the default namespace.
// - IDs are strings; ids passed as numbers are stringified on the way out.
// - `filter` takes Pinecone's metadata-filter JSON verbatim, e.g.
//   { genre: { $eq: 'drama' } }. count() cannot filter (describe_index_stats
//   reports per-namespace totals only) and throws instead of lying; filter
//   DELETES are rejected upstream by serverless indexes (pod-based only).
// - SCROLL rides GET /vectors/list — a SERVERLESS-ONLY endpoint (verified in the
//   2026-04 API reference); on pod-based indexes the upstream 4xx is surfaced
//   with a clear explanation. The list returns bare ids, so a second fetch call
//   hydrates payloads/vectors unless both are declined.
// - `scoreThreshold` is applied client-side (the query API has no threshold
//   param); `using` (named vectors) is rejected — Pinecone has none. `wait` is
//   ignored: Pinecone writes are acknowledged async and become visible after its
//   own indexing lag.

import type {
  Candle,
  CollectionInfo,
  DataParams,
  DbCountParams,
  DbDeleteParams,
  DbRetrieveParams,
  DbScrollParams,
  DbScrollResult,
  DbSearchParams,
  DbSelector,
  DbUpsertParams,
  DbWriteResult,
  VectorPoint
} from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). Exported for unit tests.
// ---------------------------------------------------------------------------

/** One raw Pinecone vector, as returned by /query matches and /vectors/fetch. */
export interface RawPineconeVector {
  id?: string
  score?: number
  values?: number[]
  metadata?: Record<string, unknown> | null
}

/** Normalize a raw Pinecone vector into a VectorPoint. `score` rides along only
 *  on query matches; `values` becomes the vector only when the caller asked
 *  (withVector) — fetch always returns values, query honors includeValues. */
export function mapPineconeVector(
  raw: RawPineconeVector | null | undefined,
  opts?: { withPayload?: boolean; withVector?: boolean }
): VectorPoint {
  const point: VectorPoint = { id: raw?.id ?? '', payload: (opts?.withPayload ?? true) ? (raw?.metadata ?? null) : null }
  if (typeof raw?.score === 'number') point.score = raw.score
  if (opts?.withVector && Array.isArray(raw?.values) && raw.values.length) point.vector = raw.values
  return point
}

/** Raw /describe_index_stats response. */
export interface RawPineconeStats {
  namespaces?: Record<string, { vectorCount?: number }>
  dimension?: number
  totalVectorCount?: number
}

/** Normalize the stats of ONE namespace into a CollectionInfo. A namespace the
 *  stats don't mention simply has no vectors yet (Pinecone namespaces come into
 *  existence on first write), so pointsCount falls back to 0. */
export function mapPineconeNamespaceInfo(name: string, raw: RawPineconeStats | null | undefined): CollectionInfo {
  const info: CollectionInfo = { name, pointsCount: raw?.namespaces?.[name]?.vectorCount ?? 0 }
  if (typeof raw?.dimension === 'number') info.dimension = raw.dimension
  return info
}

/** All namespaces in the stats, as CollectionInfo entries ('' = default). */
export function mapPineconeNamespaces(raw: RawPineconeStats | null | undefined): CollectionInfo[] {
  return Object.keys(raw?.namespaces ?? {}).map((name) => mapPineconeNamespaceInfo(name, raw))
}

/** Drop undefined keys so we never send `filter: undefined` etc. upstream. */
function prune<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v
  return out as Partial<T>
}

/** Clamp a requested result size into a sane range. */
function clampLimit(limit: number | undefined, fallback: number, max = 1000): number {
  return Math.min(Math.max(Math.floor(limit ?? fallback) || fallback, 1), max)
}

// ---------------------------------------------------------------------------
// Proxy transport. The connection stores the API key as apiKey and the index
// host as meta.indexHost. validate() runs against the raw {apiKey, meta} the
// connect form collects (same fields), so both paths funnel through one builder.
// ---------------------------------------------------------------------------

/** The Pinecone index host + API key a connection points at. */
function endpoint(conn: ProviderConnection | null): { url: string; apiKey: string } {
  return {
    url: (conn?.meta?.indexHost || '').trim(),
    apiKey: (conn?.apiKey || '').trim()
  }
}

/** Run one data-plane call through the Nitro proxy. `path` may carry its own
 *  query string, e.g. `/vectors/list?namespace=ns&limit=50`. */
async function pineconeFetch<T>(
  conn: { url: string; apiKey: string },
  method: 'GET' | 'POST',
  path: string,
  body?: unknown
): Promise<T> {
  return (await $fetch<unknown>('/api/connections/pinecone', {
    method: 'POST',
    body: { url: conn.url, apiKey: conn.apiKey, method, path, body }
  })) as T
}

/** The namespace a request addresses ('' / omitted = default namespace). */
const nsOf = (collection: string | undefined): string => collection ?? ''

async function fetchStats(conn: { url: string; apiKey: string }): Promise<RawPineconeStats> {
  return await pineconeFetch<RawPineconeStats>(conn, 'POST', '/describe_index_stats', {})
}

async function listCollections(conn: ProviderConnection | null): Promise<CollectionInfo[]> {
  return mapPineconeNamespaces(await fetchStats(endpoint(conn)))
}

async function getCollection(
  params: { collection: string } & DbSelector,
  conn: ProviderConnection | null
): Promise<CollectionInfo> {
  return mapPineconeNamespaceInfo(nsOf(params?.collection), await fetchStats(endpoint(conn)))
}

async function vectorSearch(params: DbSearchParams, conn: ProviderConnection | null): Promise<VectorPoint[]> {
  if (params.id === undefined && !params.vector) throw new Error('search requires a `vector` (or an `id` to search by example)')
  if (params.using) throw new Error('Pinecone has no named vectors — omit `using`')
  const withPayload = params.withPayload ?? true
  const withVector = params.withVector ?? false
  const body = prune({
    vector: params.vector,
    id: params.id !== undefined && params.vector === undefined ? String(params.id) : undefined,
    topK: clampLimit(params.limit, 10),
    namespace: nsOf(params.collection) || undefined,
    filter: params.filter,
    includeMetadata: withPayload,
    includeValues: withVector
  })
  const res = await pineconeFetch<{ matches?: RawPineconeVector[] }>(endpoint(conn), 'POST', '/query', body)
  let points = (res?.matches ?? []).map((m) => mapPineconeVector(m, { withPayload, withVector }))
  // The query API has no score threshold parameter — apply it client-side.
  if (typeof params.scoreThreshold === 'number') {
    const min = params.scoreThreshold
    points = points.filter((p) => typeof p.score === 'number' && p.score >= min)
  }
  return points
}

async function vectorRetrieve(params: DbRetrieveParams, conn: ProviderConnection | null): Promise<VectorPoint[]> {
  if (!params.ids?.length) throw new Error('retrieve requires at least one id')
  const qs = new URLSearchParams()
  for (const id of params.ids) qs.append('ids', String(id))
  const ns = nsOf(params.collection)
  if (ns) qs.set('namespace', ns)
  const res = await pineconeFetch<{ vectors?: Record<string, RawPineconeVector> }>(
    endpoint(conn),
    'GET',
    `/vectors/fetch?${qs.toString()}`
  )
  // Preserve the requested order; ids the index doesn't hold are simply skipped.
  return params.ids
    .map((id) => res?.vectors?.[String(id)])
    .filter((v): v is RawPineconeVector => !!v)
    .map((v) => mapPineconeVector(v, params))
}

async function vectorScroll(params: DbScrollParams, conn: ProviderConnection | null): Promise<DbScrollResult> {
  if (params.filter) throw new Error('Pinecone cannot filter a scroll (the list endpoint takes no metadata filter) — filter in search() instead')
  const ep = endpoint(conn)
  const qs = new URLSearchParams({ limit: String(clampLimit(params.limit, 50, 100)) }) // API caps pages at 100 ids
  const ns = nsOf(params.collection)
  if (ns) qs.set('namespace', ns)
  if (params.offset != null && params.offset !== '') qs.set('paginationToken', String(params.offset))
  let res: { vectors?: { id?: string }[]; pagination?: { next?: string } }
  try {
    res = await pineconeFetch(ep, 'GET', `/vectors/list?${qs.toString()}`)
  } catch (err) {
    const e = err as { statusCode?: number; status?: number; message?: string }
    const status = e?.statusCode ?? e?.status ?? 0
    if (status >= 400 && status < 500) {
      throw new Error(`Pinecone can only scroll SERVERLESS indexes (/vectors/list is unavailable on pod-based indexes). Upstream said: ${e?.message || status}`)
    }
    throw err
  }
  const ids = (res?.vectors ?? []).map((v) => String(v?.id ?? '')).filter(Boolean)
  const nextOffset = res?.pagination?.next ?? null
  // The list endpoint returns bare ids — hydrate payloads/vectors via fetch
  // unless the caller declined both.
  const hydrate = (params.withPayload ?? true) || (params.withVector ?? false)
  if (!ids.length || !hydrate) {
    return { points: ids.map((id) => ({ id, payload: null }) as VectorPoint), nextOffset }
  }
  return { points: await vectorRetrieve({ ...params, ids }, conn), nextOffset }
}

async function vectorCount(params: DbCountParams, conn: ProviderConnection | null): Promise<number> {
  if (params.filter) throw new Error('Pinecone cannot count by metadata filter — describe_index_stats reports per-namespace totals only')
  const stats = await fetchStats(endpoint(conn))
  return stats?.namespaces?.[nsOf(params.collection)]?.vectorCount ?? 0
}

async function vectorUpsert(params: DbUpsertParams, conn: ProviderConnection | null): Promise<DbWriteResult> {
  if (!params.points?.length) throw new Error('upsert requires at least one point')
  const vectors = params.points.map((p) => {
    if (!Array.isArray(p.vector)) throw new Error('Pinecone has no named vectors — each point needs a flat `vector` array')
    return prune({ id: String(p.id), values: p.vector, metadata: p.payload })
  })
  const body = prune({ vectors, namespace: nsOf(params.collection) || undefined })
  const res = await pineconeFetch<{ upsertedCount?: number }>(endpoint(conn), 'POST', '/vectors/upsert', body)
  return { status: typeof res?.upsertedCount === 'number' ? 'completed' : 'unknown' }
}

async function vectorDelete(params: DbDeleteParams, conn: ProviderConnection | null): Promise<DbWriteResult> {
  if (!params.ids?.length && !params.filter) throw new Error('delete requires `ids` or a `filter`')
  // NOTE: filter deletes are a POD-index feature; serverless indexes reject them
  // upstream (delete by ids there).
  const body = prune({
    ids: params.ids?.length ? params.ids.map((id) => String(id)) : undefined,
    filter: params.ids?.length ? undefined : params.filter,
    namespace: nsOf(params.collection) || undefined
  })
  await pineconeFetch(endpoint(conn), 'POST', '/vectors/delete', body)
  return { status: 'completed' }
}

const NOT_A_FEED =
  'Pinecone is a vector database — search it with ctx.data.search({ collection, vector, provider: "pinecone" }) (and scroll/retrieve/count/upsert/delete), not history()/subscribe().'

export const pinecone: MarketProvider = {
  id: 'pinecone',
  name: 'Pinecone',
  description:
    'Managed vector database, reached over its per-index data-plane REST API. A DATABASE connector, not a market feed: store embeddings + metadata in your index (collections map to namespaces; \'\' is the default) and query them with ctx.data.search({ collection, vector, provider: "pinecone" }) for similarity search, plus scroll/retrieve/count to browse and upsert/delete to write.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const ep = { url: (meta?.indexHost || '').trim(), apiKey: (apiKey || '').trim() }
    if (!ep.apiKey) throw new Error('Pinecone API key is required')
    if (!ep.url) throw new Error('Pinecone index host is required (shown on the index page of the Pinecone console)')
    // A cheap read proves the key + host line up.
    await fetchStats(ep)
    return { accounts: [] }
  },
  // Vector surface — the real capabilities of this connector.
  listCollections,
  getCollection,
  vectorSearch,
  vectorRetrieve,
  vectorScroll,
  vectorCount,
  vectorUpsert,
  vectorDelete,
  // Pinecone is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at the vector surface instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_A_FEED)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_A_FEED)
    return () => {}
  }
}
