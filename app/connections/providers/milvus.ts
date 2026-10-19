// Milvus — an open-source VECTOR database, reached over its POST-only RESTful
// API v2 (`/v2/vectordb/…`). Like Qdrant it is a DATABASE connector (kind=db,
// dbType=vector), not a market venue: it serves similarity-search results and
// entity reads/writes over the user's OWN collections of embeddings + fields,
// not candles. So it implements the optional VECTOR surface (listCollections /
// getCollection / vectorSearch / vectorRetrieve / vectorScroll / vectorCount /
// vectorUpsert / vectorDelete) instead of meaningful fetchHistory/subscribe, and
// a widget reads/writes it with ctx.data.search/retrieve/scroll/count/upsert/
// delete({ provider: 'milvus', … }).
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/milvus. A self-hosted Milvus sits on localhost / a private
// network and Zilliz Cloud sends no CORS for our origin, so there is no
// browser-direct toggle (see DIRECT_BLOCKED_VENUES). The result mappers below
// are pure and unit-tested; the network + the SSRF/path guard live server-side
// in server/utils/milvus.ts.
//
// The connection stores the Milvus URI as `uri` (meta.uri), the optional token
// (`user:password`, or a Zilliz Cloud API key) as the `apiKey` credential, and
// the optional database as `database` (meta.database) — sent as `dbName` on
// every call when set.
//
// Venue-specific semantics (verified live against Milvus v2.4.15 standalone):
// - Milvus answers application errors as HTTP 200 `{ code != 0, message }`; the
//   transport unwraps that envelope and throws the message.
// - FILTERS are Milvus boolean-expression STRINGS, not JSON — our Record-shaped
//   `filter` accepts the expr under the key `expr`, passed verbatim:
//   filter: { expr: "wordCount > 1000 and title like 'a%'" }. Anything else
//   throws rather than guessing a translation.
// - SCORE: search reports `distance`, passed through as `score` unchanged. For
//   COSINE/IP metrics it IS a similarity (higher = closer, verified live); for
//   L2 it is a true distance (lower = closer) — so `scoreThreshold` (kept as
//   score >= threshold, applied client-side) only makes sense on COSINE/IP
//   collections.
// - COUNT uses `entities/query` with outputFields ['count(*)'] — get_stats'
//   rowCount lags until segments flush (observed 0 vs a true 3 live), so the
//   query path is the accurate one.
// - DELETE-BY-IDS assumes the primary key is named `id` (the Milvus default);
//   collections with a custom pk name should delete via filter:
//   { expr: "myPk in [1, 2]" }. Upsert rows spread payload fields flat next to
//   `id` + `vector` (dynamic fields land in $meta when the collection enables
//   them). `wait` is ignored: Milvus applies writes asynchronously.
// - Search-by-example (`id` instead of `vector`) is not supported by the REST
//   v2 search — retrieve the point first and search with its vector.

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

const DEFAULT_URL = 'http://localhost:19530'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). Milvus wraps every response as
// `{ code, data, message? }`; the transport unwraps `data` and these mappers
// normalize it into the contract shapes. Exported for unit tests.
// ---------------------------------------------------------------------------

/** One raw Milvus row from search/get/query: pk + optional distance + fields. */
export type RawMilvusRow = Record<string, unknown> & { id?: string | number; distance?: number }

/** Normalize a raw Milvus row into a VectorPoint. `distance` (search only)
 *  becomes `score` unchanged (see the metric caveat in the header). A field
 *  named `vector` — the Milvus default vector field — is promoted to the
 *  point's vector when asked and dropped from the payload either way; custom
 *  -named vector fields simply stay in the payload. */
export function mapMilvusRow(raw: RawMilvusRow | null | undefined, opts?: { withPayload?: boolean; withVector?: boolean }): VectorPoint {
  const { id, distance, vector, ...fields } = raw ?? {}
  const point: VectorPoint = { id: (id as string | number | undefined) ?? '', payload: null }
  if (typeof distance === 'number') point.score = distance
  if (opts?.withPayload ?? true) point.payload = fields
  if ((opts?.withVector ?? false) && Array.isArray(vector)) point.vector = vector as number[]
  return point
}

/** Raw `collections/describe` payload (the interesting subset). */
export interface RawMilvusCollection {
  collectionName?: string
  fields?: { name?: string; type?: string; primaryKey?: boolean; params?: { key?: string; value?: string | number }[] }[]
  indexes?: { fieldName?: string; indexName?: string; metricType?: string }[]
  load?: string
}

/** Normalize `collections/describe` into a CollectionInfo: dimension from the
 *  first vector field's `dim` param, distance from the first index's metricType,
 *  status from the load state (e.g. 'LoadStateLoaded'). */
export function mapMilvusCollectionInfo(name: string, raw: RawMilvusCollection | null | undefined): CollectionInfo {
  const info: CollectionInfo = { name }
  const vectorField = (raw?.fields ?? []).find((f) => (f?.type ?? '').endsWith('Vector'))
  const dim = Number(vectorField?.params?.find((p) => p?.key === 'dim')?.value)
  if (Number.isFinite(dim) && dim > 0) info.dimension = dim
  const metric = raw?.indexes?.[0]?.metricType
  if (metric) info.distance = metric
  if (raw?.load) info.status = raw.load
  return info
}

/** Turn our Record-shaped `filter` into the Milvus boolean-expression string:
 *  only { expr: '…' } passes through; anything else throws (Milvus filters are
 *  expr strings — there is no JSON filter dialect to translate faithfully). */
export function milvusFilterExpr(filter: Record<string, unknown> | undefined): string | undefined {
  if (filter === undefined) return undefined
  const keys = Object.keys(filter)
  if (keys.length === 1 && keys[0] === 'expr' && typeof filter.expr === 'string') return filter.expr
  throw new Error("Milvus filters are boolean expression strings — pass filter: { expr: \"wordCount > 1000\" }")
}

/** Build the pk-in-list expression for delete-by-ids: `id in [1, "a"]`. Assumes
 *  the default pk name `id`; JSON list syntax matches Milvus expr literals. */
export function buildMilvusIdExpr(ids: (string | number)[]): string {
  return `id in ${JSON.stringify(ids)}`
}

/** Drop undefined keys so we never send `filter: undefined` etc. upstream. */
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
// Proxy transport. The connection stores the URI as meta.uri, the optional token
// as apiKey and the optional database as meta.database. validate() runs against
// the raw {apiKey, meta} the connect form collects (same fields), so both paths
// funnel through one builder.
// ---------------------------------------------------------------------------

interface MilvusEndpoint {
  url: string
  token: string
  dbName: string
}

/** The Milvus endpoint + optional token/database a connection points at. */
function endpoint(conn: ProviderConnection | null): MilvusEndpoint {
  return {
    url: (conn?.meta?.uri || DEFAULT_URL).trim() || DEFAULT_URL,
    token: (conn?.apiKey || '').trim(),
    dbName: (conn?.meta?.database || '').trim()
  }
}

/** Run one RESTful-v2 call through the Nitro proxy, stamp dbName when the
 *  connection names one, and unwrap the `{ code, data, message }` envelope —
 *  Milvus reports failures as HTTP 200 with a non-zero code. */
async function milvusFetch<T>(ep: MilvusEndpoint, path: string, body: Record<string, unknown>): Promise<T> {
  const res = (await $fetch<unknown>('/api/connections/milvus', {
    method: 'POST',
    body: { url: ep.url, apiKey: ep.token, method: 'POST', path, body: prune({ ...body, dbName: ep.dbName || undefined }) }
  })) as { code?: number; data?: T; message?: string }
  if (typeof res?.code === 'number' && res.code !== 0) {
    throw new Error(res.message || `Milvus request failed (code ${res.code})`)
  }
  return res?.data as T
}

const requireCollection = (name: string | undefined): string => {
  if (!name) throw new Error('A collection name is required')
  return name
}

async function listCollections(conn: ProviderConnection | null): Promise<CollectionInfo[]> {
  const data = await milvusFetch<string[]>(endpoint(conn), '/v2/vectordb/collections/list', {})
  return (data ?? []).map((name) => ({ name: String(name) })).filter((c) => c.name)
}

/** The accurate point count: `count(*)` over entities/query — get_stats'
 *  rowCount lags until segments flush (verified live) and is only the fallback
 *  for collections the query can't reach (e.g. not loaded). */
async function countPoints(ep: MilvusEndpoint, collectionName: string, expr?: string): Promise<number | undefined> {
  try {
    const data = await milvusFetch<Record<string, unknown>[]>(ep, '/v2/vectordb/entities/query', {
      collectionName,
      filter: expr ?? '',
      outputFields: ['count(*)']
    })
    const count = Number(data?.[0]?.['count(*)'])
    return Number.isFinite(count) ? count : undefined
  } catch (err) {
    if (expr !== undefined) throw err // a filtered count has no honest fallback
    const stats = await milvusFetch<{ rowCount?: number | string }>(ep, '/v2/vectordb/collections/get_stats', { collectionName })
    const count = Number(stats?.rowCount)
    return Number.isFinite(count) ? count : undefined
  }
}

async function getCollection(
  params: { collection: string } & DbSelector,
  conn: ProviderConnection | null
): Promise<CollectionInfo> {
  const collectionName = requireCollection(params?.collection)
  const ep = endpoint(conn)
  const [raw, count] = await Promise.all([
    milvusFetch<RawMilvusCollection>(ep, '/v2/vectordb/collections/describe', { collectionName }),
    countPoints(ep, collectionName).catch(() => undefined)
  ])
  const info = mapMilvusCollectionInfo(collectionName, raw)
  if (typeof count === 'number') info.pointsCount = count
  return info
}

async function vectorSearch(params: DbSearchParams, conn: ProviderConnection | null): Promise<VectorPoint[]> {
  const collectionName = requireCollection(params?.collection)
  if (!params.vector) {
    throw new Error('Milvus cannot search by example id over REST — retrieve the point and search with its `vector`')
  }
  const body = prune({
    collectionName,
    data: [params.vector],
    annsField: params.using,
    limit: clampLimit(params.limit, 10),
    filter: milvusFilterExpr(params.filter),
    outputFields: ['*']
  })
  const data = await milvusFetch<RawMilvusRow[]>(endpoint(conn), '/v2/vectordb/entities/search', body)
  let points = (data ?? []).map((row) => mapMilvusRow(row, params))
  // No native threshold param — apply client-side (COSINE/IP metrics only, see header).
  if (typeof params.scoreThreshold === 'number') {
    const min = params.scoreThreshold
    points = points.filter((p) => typeof p.score === 'number' && p.score >= min)
  }
  return points
}

async function vectorRetrieve(params: DbRetrieveParams, conn: ProviderConnection | null): Promise<VectorPoint[]> {
  const collectionName = requireCollection(params?.collection)
  if (!params.ids?.length) throw new Error('retrieve requires at least one id')
  const data = await milvusFetch<RawMilvusRow[]>(endpoint(conn), '/v2/vectordb/entities/get', {
    collectionName,
    id: params.ids,
    outputFields: ['*']
  })
  return (data ?? []).map((row) => mapMilvusRow(row, params))
}

async function vectorScroll(params: DbScrollParams, conn: ProviderConnection | null): Promise<DbScrollResult> {
  const collectionName = requireCollection(params?.collection)
  const limit = clampLimit(params.limit, 50)
  const offset = Math.max(Math.floor(Number(params.offset ?? 0)) || 0, 0)
  const data = await milvusFetch<RawMilvusRow[]>(endpoint(conn), '/v2/vectordb/entities/query', {
    collectionName,
    filter: milvusFilterExpr(params.filter) ?? '',
    limit,
    offset,
    outputFields: ['*']
  })
  const points = (data ?? []).map((row) => mapMilvusRow(row, params))
  // Numeric paging: a full page means there may be more. Milvus caps
  // offset + limit at 16384 — deep scrolls fail upstream with its own message.
  return { points, nextOffset: points.length === limit ? offset + limit : null }
}

async function vectorCount(params: DbCountParams, conn: ProviderConnection | null): Promise<number> {
  const collectionName = requireCollection(params?.collection)
  return (await countPoints(endpoint(conn), collectionName, milvusFilterExpr(params.filter))) ?? 0
}

async function vectorUpsert(params: DbUpsertParams, conn: ProviderConnection | null): Promise<DbWriteResult> {
  const collectionName = requireCollection(params?.collection)
  if (!params.points?.length) throw new Error('upsert requires at least one point')
  const data = params.points.map((p) => {
    if (!Array.isArray(p.vector)) throw new Error('Milvus upsert needs a flat `vector` array per point (write named vector fields via their own field names in `payload`)')
    return { ...(p.payload ?? {}), id: p.id, vector: p.vector }
  })
  const res = await milvusFetch<{ upsertCount?: number }>(endpoint(conn), '/v2/vectordb/entities/upsert', { collectionName, data })
  return { status: typeof res?.upsertCount === 'number' ? 'completed' : 'unknown' }
}

async function vectorDelete(params: DbDeleteParams, conn: ProviderConnection | null): Promise<DbWriteResult> {
  const collectionName = requireCollection(params?.collection)
  if (!params.ids?.length && !params.filter) throw new Error('delete requires `ids` or a `filter`')
  const filter = params.ids?.length ? buildMilvusIdExpr(params.ids) : milvusFilterExpr(params.filter)
  await milvusFetch(endpoint(conn), '/v2/vectordb/entities/delete', { collectionName, filter })
  return { status: 'completed' }
}

const NOT_A_FEED =
  'Milvus is a vector database — search it with ctx.data.search({ collection, vector, provider: "milvus" }) (and scroll/retrieve/count/upsert/delete), not history()/subscribe().'

export const milvus: MarketProvider = {
  id: 'milvus',
  name: 'Milvus',
  description:
    'Vector database, reached over its RESTful API v2. A DATABASE connector, not a market feed: store embeddings + fields in your own collections and query them with ctx.data.search({ collection, vector, provider: "milvus" }) for similarity search, plus scroll/retrieve/count to browse and upsert/delete to write (filters are Milvus expr strings under { expr: "…" }).',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const ep: MilvusEndpoint = {
      url: (meta?.uri || DEFAULT_URL).trim() || DEFAULT_URL,
      token: (apiKey || '').trim(),
      dbName: (meta?.database || '').trim()
    }
    if (!meta?.uri?.trim()) throw new Error('Milvus URI is required (e.g. http://localhost:19530)')
    // A cheap read proves the endpoint (and token/database, when set) line up.
    await milvusFetch<string[]>(ep, '/v2/vectordb/collections/list', {})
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
  // Milvus is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at the vector surface instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_A_FEED)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_A_FEED)
    return () => {}
  }
}
