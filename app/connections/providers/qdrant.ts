// Qdrant — an open-source VECTOR database, reached over its REST API. Like
// ClickHouse it is a DATABASE connector (kind=db), not a market venue: it serves
// similarity-search results and point reads/writes over the user's OWN
// collections of embeddings + payloads, not candles. So it implements the
// optional VECTOR surface (listCollections / getCollection / vectorSearch /
// vectorRetrieve / vectorScroll / vectorCount / vectorUpsert / vectorDelete)
// instead of meaningful fetchHistory/subscribe, and a widget reads/writes it with
// ctx.data.search/retrieve/scroll/count/upsert/delete({ provider: 'qdrant', … }).
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/qdrant. A self-hosted Qdrant sits on localhost / a private
// network and Qdrant Cloud sends no CORS for our origin, so there is no
// browser-direct toggle (see DIRECT_BLOCKED_VENUES). The result mappers below are
// pure and unit-tested; the network + the SSRF/path guard live server-side in
// server/utils/qdrant.ts.
//
// The connection stores the Qdrant base URL as the `apiKey` credential (the
// always-required connect field, mirroring IQFeed's host-in-apiKey convention so
// the connect form — which gates the whole UI on an `apiKey` field — renders and a
// keyless LOCAL instance still connects) and the optional Qdrant API key as
// `secret` (meta.secret). Local Qdrant needs no key; Qdrant Cloud does.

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

const DEFAULT_URL = 'http://localhost:6333'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). Qdrant wraps every REST response as
// `{ result, status, time }`; the transport unwraps `result` and these mappers
// normalize it into the contract shapes. Exported for unit tests.
// ---------------------------------------------------------------------------

/** One raw Qdrant point, as returned by search/scroll/retrieve. */
export interface RawQdrantPoint {
  id?: string | number
  score?: number
  payload?: Record<string, unknown> | null
  vector?: number[] | Record<string, number[]> | null
}

/** Normalize a raw Qdrant point into a VectorPoint. `score` rides along only on
 *  search results; `vector` only when it was requested (withVector). */
export function mapQdrantPoint(raw: RawQdrantPoint): VectorPoint {
  const point: VectorPoint = { id: raw?.id ?? '', payload: raw?.payload ?? null }
  if (typeof raw?.score === 'number') point.score = raw.score
  if (raw?.vector !== undefined && raw?.vector !== null) point.vector = raw.vector
  return point
}

interface RawCollectionConfig {
  status?: string
  points_count?: number
  config?: {
    params?: {
      vectors?:
        | { size?: number; distance?: string }
        | Record<string, { size?: number; distance?: string }>
    }
  }
}

/** Normalize `GET /collections/{name}` into a CollectionInfo. Reads size/distance
 *  only for a single (unnamed) vector config; named-multi-vector collections leave
 *  dimension/distance unset (there is no single value to report). */
export function mapCollectionInfo(name: string, raw: RawCollectionConfig | null | undefined): CollectionInfo {
  const info: CollectionInfo = { name }
  if (typeof raw?.points_count === 'number') info.pointsCount = raw.points_count
  if (raw?.status) info.status = raw.status
  const vectors = raw?.config?.params?.vectors
  if (vectors && typeof vectors === 'object' && 'size' in vectors) {
    const v = vectors as { size?: number; distance?: string }
    if (typeof v.size === 'number') info.dimension = v.size
    if (v.distance) info.distance = v.distance
  }
  return info
}

interface RawWrite {
  operation_id?: number
  status?: string
}

/** Normalize a Qdrant write ack (`{ operation_id, status }`). */
export function mapWriteResult(raw: RawWrite | null | undefined): DbWriteResult {
  const result: DbWriteResult = { status: String(raw?.status ?? 'unknown') }
  if (typeof raw?.operation_id === 'number') result.operationId = raw.operation_id
  return result
}

/** Drop undefined keys so we never send `filter: undefined` etc. to Qdrant. */
function prune<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v
  return out as Partial<T>
}

/** Clamp a requested result size into a sane range. */
function clampLimit(limit: number | undefined, fallback: number): number {
  return Math.min(Math.max(Math.floor(limit ?? fallback) || fallback, 1), 1000)
}

// ---------------------------------------------------------------------------
// Proxy transport. The connection stores the base URL as apiKey and the optional
// API key as meta.secret. validate() runs against the raw {apiKey, meta} the
// connect form collects (same fields), so both paths funnel through one builder.
// ---------------------------------------------------------------------------

interface QdrantEnvelope<T> {
  result?: T
  status?: unknown
  time?: number
}

/** The Qdrant endpoint + optional API key a connection points at. */
function endpoint(conn: ProviderConnection | null): { url: string; apiKey: string } {
  return {
    url: (conn?.apiKey || DEFAULT_URL).trim() || DEFAULT_URL,
    apiKey: (conn?.meta?.secret || '').trim()
  }
}

/** Run one Qdrant REST call through the Nitro proxy and unwrap `result`. `path` is
 *  a Qdrant REST path like `/collections/docs/points/search` (it may carry its own
 *  query string, e.g. `?wait=true`). */
async function qdrantFetch<T>(
  conn: { url: string; apiKey: string },
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown
): Promise<T> {
  const res = (await $fetch<unknown>('/api/connections/qdrant', {
    method: 'POST',
    body: { url: conn.url, apiKey: conn.apiKey, method, path, body }
  })) as QdrantEnvelope<T>
  return res?.result as T
}

const col = (name: string) => `/collections/${encodeURIComponent(name)}`

async function listCollections(conn: ProviderConnection | null): Promise<CollectionInfo[]> {
  const result = await qdrantFetch<{ collections?: { name?: string }[] }>(endpoint(conn), 'GET', '/collections')
  return (result?.collections ?? [])
    .map((c) => ({ name: String(c?.name ?? '') }))
    .filter((c) => c.name)
}

async function getCollection(
  params: { collection: string } & DbSelector,
  conn: ProviderConnection | null
): Promise<CollectionInfo> {
  if (!params?.collection) throw new Error('A collection name is required')
  const result = await qdrantFetch<RawCollectionConfig>(endpoint(conn), 'GET', col(params.collection))
  return mapCollectionInfo(params.collection, result)
}

async function vectorSearch(params: DbSearchParams, conn: ProviderConnection | null): Promise<VectorPoint[]> {
  if (!params?.collection) throw new Error('A collection name is required')
  const ep = endpoint(conn)
  const withPayload = params.withPayload ?? true
  const withVector = params.withVector ?? false
  const limit = clampLimit(params.limit, 10)
  // Search-by-example (recommend) when given an existing point id and no raw vector.
  if (params.id !== undefined && params.vector === undefined) {
    const body = prune({
      positive: [params.id],
      using: params.using,
      limit,
      filter: params.filter,
      score_threshold: params.scoreThreshold,
      with_payload: withPayload,
      with_vector: withVector
    })
    const result = await qdrantFetch<RawQdrantPoint[]>(ep, 'POST', `${col(params.collection)}/points/recommend`, body)
    return (result ?? []).map(mapQdrantPoint)
  }
  if (!params.vector) throw new Error('search requires a `vector` (or an `id` to search by example)')
  const body = prune({
    // Named-vector collections take `{ name, vector }`; the common case is a flat array.
    vector: params.using ? { name: params.using, vector: params.vector } : params.vector,
    limit,
    filter: params.filter,
    score_threshold: params.scoreThreshold,
    with_payload: withPayload,
    with_vector: withVector
  })
  const result = await qdrantFetch<RawQdrantPoint[]>(ep, 'POST', `${col(params.collection)}/points/search`, body)
  return (result ?? []).map(mapQdrantPoint)
}

async function vectorRetrieve(params: DbRetrieveParams, conn: ProviderConnection | null): Promise<VectorPoint[]> {
  if (!params?.collection) throw new Error('A collection name is required')
  if (!params.ids?.length) throw new Error('retrieve requires at least one id')
  const body = prune({ ids: params.ids, with_payload: params.withPayload ?? true, with_vector: params.withVector ?? false })
  const result = await qdrantFetch<RawQdrantPoint[]>(endpoint(conn), 'POST', `${col(params.collection)}/points`, body)
  return (result ?? []).map(mapQdrantPoint)
}

async function vectorScroll(params: DbScrollParams, conn: ProviderConnection | null): Promise<DbScrollResult> {
  if (!params?.collection) throw new Error('A collection name is required')
  const body = prune({
    limit: clampLimit(params.limit, 50),
    offset: params.offset ?? undefined,
    filter: params.filter,
    with_payload: params.withPayload ?? true,
    with_vector: params.withVector ?? false
  })
  const result = await qdrantFetch<{ points?: RawQdrantPoint[]; next_page_offset?: string | number | null }>(
    endpoint(conn),
    'POST',
    `${col(params.collection)}/points/scroll`,
    body
  )
  return { points: (result?.points ?? []).map(mapQdrantPoint), nextOffset: result?.next_page_offset ?? null }
}

async function vectorCount(params: DbCountParams, conn: ProviderConnection | null): Promise<number> {
  if (!params?.collection) throw new Error('A collection name is required')
  const body = prune({ filter: params.filter, exact: true })
  const result = await qdrantFetch<{ count?: number }>(endpoint(conn), 'POST', `${col(params.collection)}/points/count`, body)
  return result?.count ?? 0
}

async function vectorUpsert(params: DbUpsertParams, conn: ProviderConnection | null): Promise<DbWriteResult> {
  if (!params?.collection) throw new Error('A collection name is required')
  if (!params.points?.length) throw new Error('upsert requires at least one point')
  const wait = params.wait ?? true
  const body = { points: params.points.map((p) => prune({ id: p.id, vector: p.vector, payload: p.payload })) }
  const result = await qdrantFetch<RawWrite>(endpoint(conn), 'PUT', `${col(params.collection)}/points?wait=${wait}`, body)
  return mapWriteResult(result)
}

async function vectorDelete(params: DbDeleteParams, conn: ProviderConnection | null): Promise<DbWriteResult> {
  if (!params?.collection) throw new Error('A collection name is required')
  if (!params.ids?.length && !params.filter) throw new Error('delete requires `ids` or a `filter`')
  const wait = params.wait ?? true
  // Qdrant's delete body is either `{ points: [...ids] }` or `{ filter }`.
  const body = params.ids?.length ? { points: params.ids } : { filter: params.filter }
  const result = await qdrantFetch<RawWrite>(endpoint(conn), 'POST', `${col(params.collection)}/points/delete?wait=${wait}`, body)
  return mapWriteResult(result)
}

const NOT_A_FEED =
  'Qdrant is a vector database — search it with ctx.data.search({ collection, vector, provider: "qdrant" }) (and scroll/retrieve/count/upsert/delete), not history()/subscribe().'

export const qdrant: MarketProvider = {
  id: 'qdrant',
  name: 'Qdrant',
  description:
    'Vector database, reached over its REST API. A DATABASE connector, not a market feed: store embeddings + JSON payloads in your own collections and query them with ctx.data.search({ collection, vector, provider: "qdrant" }) for similarity search, plus scroll/retrieve/count to browse and upsert/delete to write.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const ep = { url: (apiKey || DEFAULT_URL).trim() || DEFAULT_URL, apiKey: (meta?.secret || '').trim() }
    if (!apiKey?.trim()) throw new Error('Qdrant URL is required (e.g. http://localhost:6333)')
    // A cheap read proves the endpoint (and API key, when set) line up.
    await qdrantFetch<{ collections?: unknown[] }>(ep, 'GET', '/collections')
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
  // Qdrant is not a candle source; the two market methods exist only to satisfy the
  // provider interface and point the caller at the vector surface instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_A_FEED)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_A_FEED)
    return () => {}
  }
}
