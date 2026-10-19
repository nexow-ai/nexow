// Weaviate — an open-source VECTOR database, reached over its REST v1 API plus
// GraphQL for search/aggregation. Like Qdrant it is a DATABASE connector
// (kind=db, dbType=vector), not a market venue: it serves similarity-search
// results and object reads/writes over the user's OWN classes ("collections") of
// embeddings + properties, not candles. So it implements the optional VECTOR
// surface (listCollections / getCollection / vectorSearch / vectorRetrieve /
// vectorScroll / vectorCount / vectorUpsert / vectorDelete) instead of meaningful
// fetchHistory/subscribe, and a widget reads/writes it with
// ctx.data.search/retrieve/scroll/count/upsert/delete({ provider: 'weaviate', … }).
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/weaviate. A self-hosted Weaviate sits on localhost / a private
// network and Weaviate Cloud sends no CORS for our origin, so there is no
// browser-direct toggle (see DIRECT_BLOCKED_VENUES). The mappers + GraphQL query
// builders below are pure and unit-tested; the network + the SSRF/path guard live
// server-side in server/utils/weaviate.ts.
//
// The connection stores the Weaviate base URL as the `apiKey` credential (the
// always-required connect field, mirroring Qdrant's URL-in-apiKey convention so
// the connect form renders and a keyless LOCAL instance still connects) and the
// optional Weaviate API key as `secret` (meta.secret). Local anonymous-access
// Weaviate needs no key; Weaviate Cloud does.
//
// Venue-specific semantics (verified live against Weaviate 1.27):
// - `collection` is the Weaviate CLASS name; object ids must be UUIDs.
// - SCORE: Weaviate reports `_additional.distance` (0 = identical). We map it to
//   `score = 1 - distance` for higher-is-better, cosine-ish semantics. Caveat:
//   cosine distance spans [0, 2], so score can go negative for opposed vectors —
//   and for L2/dot metrics the subtraction is only a monotonic re-ordering, not a
//   bounded similarity. `scoreThreshold` is translated to a nearVector
//   `distance: 1 - scoreThreshold` bound.
// - FILTERS (`filter` in search/count/delete) take Weaviate's own where-filter
//   JSON verbatim, e.g. { path: ['wordCount'], operator: 'GreaterThan',
//   valueInt: 1000 } — it is serialized into GraphQL arguments with `operator`
//   emitted as a bare enum. Scroll does NOT accept a filter (the /v1/objects list
//   endpoint has no where support) and throws instead of silently ignoring it.
// - SEARCH PROPS: GraphQL requires an explicit selection set, so vectorSearch
//   first reads the class schema (one extra call per search) and selects every
//   primitive property; object/geo/phone/cross-reference properties need nested
//   sub-selections and are left out of the payload.
// - UPSERT: REST POST /v1/objects only creates (422 on an existing id) and PUT
//   only replaces (500 on a missing id) — so upsert POSTs first and falls back to
//   PUT when the id already exists. `wait` is ignored: Weaviate writes are
//   synchronous.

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

const DEFAULT_URL = 'http://localhost:8080'

// ---------------------------------------------------------------------------
// Pure helpers (browser-safe): GraphQL query builders + result mappers.
// Exported for unit tests.
// ---------------------------------------------------------------------------

/** Weaviate class names are GraphQL type names — pin to a safe shape so a
 *  collection name can never smuggle GraphQL syntax into a built query. */
const CLASS_RE = /^[A-Za-z][_0-9A-Za-z]*$/
/** Same idea for property names used in a selection set. */
const PROP_RE = /^[A-Za-z_][_0-9A-Za-z]*$/

function assertClassName(name: string | undefined): string {
  if (!name || !CLASS_RE.test(name)) throw new Error('A Weaviate class name is required (letters/digits/underscore, e.g. "Article")')
  return name
}

/** Serialize a JS value into a GraphQL argument literal. Object keys are emitted
 *  bare; the `operator` key of Weaviate's where-filter JSON is emitted as a bare
 *  ENUM (GraphQL rejects it quoted), everything else follows JSON quoting. */
export function gqlValue(value: unknown, key?: string): string {
  if (key === 'operator' && typeof value === 'string' && /^[A-Za-z]+$/.test(value)) return value
  if (value === null) return 'null'
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((v) => gqlValue(v, key)).join(', ')}]`
  if (typeof value === 'object') {
    const inner = Object.entries(value as Record<string, unknown>)
      .filter(([k, v]) => PROP_RE.test(k) && v !== undefined)
      .map(([k, v]) => `${k}: ${gqlValue(v, k)}`)
      .join(', ')
    return `{${inner}}`
  }
  return 'null'
}

/** Primitive (selectable-without-subselection) property names of a class schema.
 *  Cross-references (dataType = another class), `object`, `geoCoordinates` and
 *  `phoneNumber` props need nested GraphQL sub-selections, so they are skipped. */
export function scalarProps(cls: { properties?: { name?: string; dataType?: string[] }[] } | null | undefined): string[] {
  const PRIMITIVE = /^(text|string|int|number|boolean|date|uuid|blob)(\[\])?$/
  return (cls?.properties ?? [])
    .filter((p) => p?.name && PROP_RE.test(p.name) && PRIMITIVE.test(p?.dataType?.[0] ?? ''))
    .map((p) => p.name as string)
}

export interface WeaviateSearchArgs {
  className: string
  /** Primitive property names to select into the payload. */
  props: string[]
  limit: number
  /** Raw query vector — mutually exclusive with `nearObjectId`. */
  vector?: number[]
  /** Search-by-example: an existing object's UUID (GraphQL nearObject). */
  nearObjectId?: string
  /** Named target vector, for multi-vector classes. */
  targetVector?: string
  /** Weaviate where-filter JSON, passed through verbatim. */
  where?: Record<string, unknown>
  /** Max distance bound (translated from scoreThreshold as 1 - score). */
  maxDistance?: number
  withVector?: boolean
}

/** Build the GraphQL Get query for a nearVector / nearObject search. */
export function buildSearchQuery(args: WeaviateSearchArgs): string {
  const cls = assertClassName(args.className)
  const near: Record<string, unknown> = args.nearObjectId !== undefined ? { id: args.nearObjectId } : { vector: args.vector }
  if (args.targetVector) near.targetVectors = [args.targetVector]
  if (typeof args.maxDistance === 'number') near.distance = args.maxDistance
  const opArgs = [
    `${args.nearObjectId !== undefined ? 'nearObject' : 'nearVector'}: ${gqlValue(near)}`,
    `limit: ${Math.floor(args.limit)}`
  ]
  if (args.where) opArgs.push(`where: ${gqlValue(args.where)}`)
  const additional = `_additional { id distance${args.withVector ? ' vector' : ''} }`
  const fields = [...args.props.filter((p) => PROP_RE.test(p)), additional].join(' ')
  return `{ Get { ${cls}(${opArgs.join(', ')}) { ${fields} } } }`
}

/** Build the GraphQL Aggregate query that counts a class (optionally filtered). */
export function buildAggregateQuery(className: string, where?: Record<string, unknown>): string {
  const cls = assertClassName(className)
  const args = where ? `(where: ${gqlValue(where)})` : ''
  return `{ Aggregate { ${cls}${args} { meta { count } } } }`
}

/** One raw GraphQL Get hit: selected props + the _additional block. */
export interface RawWeaviateHit {
  _additional?: { id?: string; distance?: number; vector?: number[] }
  [prop: string]: unknown
}

/** Normalize a GraphQL Get hit into a VectorPoint. score = 1 - distance (see the
 *  header caveat); the selected props become the payload (null when none were
 *  selected, e.g. withPayload: false). */
export function mapWeaviateHit(raw: RawWeaviateHit | null | undefined): VectorPoint {
  const { _additional, ...props } = raw ?? {}
  const point: VectorPoint = { id: _additional?.id ?? '', payload: Object.keys(props).length ? props : null }
  if (typeof _additional?.distance === 'number') point.score = 1 - _additional.distance
  if (Array.isArray(_additional?.vector)) point.vector = _additional.vector
  return point
}

/** One raw REST object, as returned by GET /v1/objects[/class/id]. */
export interface RawWeaviateObject {
  id?: string
  class?: string
  properties?: Record<string, unknown> | null
  vector?: number[] | null
  vectors?: Record<string, number[]> | null
}

/** Normalize a REST object into a VectorPoint. */
export function mapWeaviateObject(
  raw: RawWeaviateObject | null | undefined,
  opts?: { withPayload?: boolean; withVector?: boolean }
): VectorPoint {
  const point: VectorPoint = { id: raw?.id ?? '', payload: (opts?.withPayload ?? true) ? (raw?.properties ?? null) : null }
  if (opts?.withVector) {
    if (Array.isArray(raw?.vector)) point.vector = raw.vector
    else if (raw?.vectors && Object.keys(raw.vectors).length) point.vector = raw.vectors
  }
  return point
}

/** Normalize a class schema entry (GET /v1/schema) into a CollectionInfo.
 *  Dimension only exists in the schema when a vectorizer module declares it
 *  (`moduleConfig.<vectorizer>.dimensions`); vectorizer "none" reports nothing. */
export function mapWeaviateClassInfo(
  cls: {
    class?: string
    vectorIndexConfig?: { distance?: string }
    moduleConfig?: Record<string, { dimensions?: unknown } | undefined> | null
  } | null | undefined
): CollectionInfo {
  const info: CollectionInfo = { name: String(cls?.class ?? '') }
  const distance = cls?.vectorIndexConfig?.distance
  if (distance) info.distance = distance
  for (const mod of Object.values(cls?.moduleConfig ?? {})) {
    if (typeof mod?.dimensions === 'number') {
      info.dimension = mod.dimensions
      break
    }
  }
  return info
}

/** Normalize a batch-delete ack (`DELETE /v1/batch/objects` → results). */
export function mapBatchDeleteResult(raw: { results?: { failed?: number } } | null | undefined): DbWriteResult {
  return { status: (raw?.results?.failed ?? 0) > 0 ? 'partial' : 'completed' }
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

/** The Weaviate endpoint + optional API key a connection points at. */
function endpoint(conn: ProviderConnection | null): { url: string; apiKey: string } {
  return {
    url: (conn?.apiKey || DEFAULT_URL).trim() || DEFAULT_URL,
    apiKey: (conn?.meta?.secret || '').trim()
  }
}

/** Run one Weaviate REST call through the Nitro proxy. `path` may carry its own
 *  query string, e.g. `/v1/objects?class=Docs&limit=50`. */
async function weaviateFetch<T>(
  conn: { url: string; apiKey: string },
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown
): Promise<T> {
  return (await $fetch<unknown>('/api/connections/weaviate', {
    method: 'POST',
    body: { url: conn.url, apiKey: conn.apiKey, method, path, body }
  })) as T
}

/** Run a GraphQL query and unwrap `data`, surfacing Weaviate's in-band errors
 *  (GraphQL failures ride in an HTTP 200 body as `{ errors: [{ message }] }`). */
async function graphql<T>(conn: { url: string; apiKey: string }, query: string): Promise<T> {
  const res = await weaviateFetch<{ data?: T; errors?: { message?: string }[] }>(conn, 'POST', '/v1/graphql', { query })
  if (res?.errors?.length) throw new Error(res.errors[0]?.message || 'Weaviate GraphQL error')
  return res?.data as T
}

/** Read one class schema (for the search selection set / getCollection). */
async function fetchClassSchema(
  conn: { url: string; apiKey: string },
  className: string
): Promise<{ class?: string; properties?: { name?: string; dataType?: string[] }[] }> {
  return await weaviateFetch(conn, 'GET', `/v1/schema/${encodeURIComponent(className)}`)
}

const statusOf = (err: unknown): number | undefined => {
  const e = err as { statusCode?: number; status?: number }
  return e?.statusCode ?? e?.status
}

async function listCollections(conn: ProviderConnection | null): Promise<CollectionInfo[]> {
  const res = await weaviateFetch<{ classes?: Parameters<typeof mapWeaviateClassInfo>[0][] }>(endpoint(conn), 'GET', '/v1/schema')
  return (res?.classes ?? []).map(mapWeaviateClassInfo).filter((c) => c.name)
}

async function getCollection(
  params: { collection: string } & DbSelector,
  conn: ProviderConnection | null
): Promise<CollectionInfo> {
  const cls = assertClassName(params?.collection)
  const ep = endpoint(conn)
  const [schema, agg] = await Promise.all([
    fetchClassSchema(ep, cls),
    graphql<{ Aggregate?: Record<string, { meta?: { count?: number } }[]> }>(ep, buildAggregateQuery(cls))
  ])
  const info = mapWeaviateClassInfo(schema)
  info.name = cls
  const count = agg?.Aggregate?.[cls]?.[0]?.meta?.count
  if (typeof count === 'number') info.pointsCount = count
  return info
}

async function vectorSearch(params: DbSearchParams, conn: ProviderConnection | null): Promise<VectorPoint[]> {
  const cls = assertClassName(params?.collection)
  if (params.id === undefined && !params.vector) throw new Error('search requires a `vector` (or an `id` to search by example)')
  const ep = endpoint(conn)
  const schema = await fetchClassSchema(ep, cls)
  const query = buildSearchQuery({
    className: cls,
    props: (params.withPayload ?? true) ? scalarProps(schema) : [],
    limit: clampLimit(params.limit, 10),
    vector: params.vector,
    nearObjectId: params.id !== undefined && params.vector === undefined ? String(params.id) : undefined,
    targetVector: params.using,
    where: params.filter,
    maxDistance: typeof params.scoreThreshold === 'number' ? 1 - params.scoreThreshold : undefined,
    withVector: params.withVector ?? false
  })
  const data = await graphql<{ Get?: Record<string, RawWeaviateHit[]> }>(ep, query)
  return (data?.Get?.[cls] ?? []).map(mapWeaviateHit)
}

async function vectorRetrieve(params: DbRetrieveParams, conn: ProviderConnection | null): Promise<VectorPoint[]> {
  const cls = assertClassName(params?.collection)
  if (!params.ids?.length) throw new Error('retrieve requires at least one id')
  const ep = endpoint(conn)
  const include = params.withVector ? '?include=vector' : ''
  const results = await Promise.all(
    params.ids.map(async (id) => {
      try {
        return await weaviateFetch<RawWeaviateObject>(ep, 'GET', `/v1/objects/${encodeURIComponent(cls)}/${encodeURIComponent(String(id))}${include}`)
      } catch (err) {
        if (statusOf(err) === 404) return null // missing ids are simply skipped
        throw err
      }
    })
  )
  return results.filter((r): r is RawWeaviateObject => !!r).map((r) => mapWeaviateObject(r, params))
}

async function vectorScroll(params: DbScrollParams, conn: ProviderConnection | null): Promise<DbScrollResult> {
  const cls = assertClassName(params?.collection)
  if (params.filter) throw new Error('Weaviate cannot filter a scroll (the objects list endpoint has no where support) — use search with a where filter instead')
  const limit = clampLimit(params.limit, 50)
  const qs = new URLSearchParams({ class: cls, limit: String(limit) })
  if (params.offset != null && params.offset !== '') qs.set('after', String(params.offset))
  if (params.withVector) qs.set('include', 'vector')
  const res = await weaviateFetch<{ objects?: RawWeaviateObject[] }>(endpoint(conn), 'GET', `/v1/objects?${qs.toString()}`)
  const objects = res?.objects ?? []
  const points = objects.map((o) => mapWeaviateObject(o, params))
  // Cursor pagination: `after` is the last object's uuid; a full page means there
  // may be more (the endpoint reports no total to compare against).
  const nextOffset = objects.length === limit ? (objects[objects.length - 1]?.id ?? null) : null
  return { points, nextOffset }
}

async function vectorCount(params: DbCountParams, conn: ProviderConnection | null): Promise<number> {
  const cls = assertClassName(params?.collection)
  const data = await graphql<{ Aggregate?: Record<string, { meta?: { count?: number } }[]> }>(
    endpoint(conn),
    buildAggregateQuery(cls, params.filter)
  )
  return data?.Aggregate?.[cls]?.[0]?.meta?.count ?? 0
}

async function vectorUpsert(params: DbUpsertParams, conn: ProviderConnection | null): Promise<DbWriteResult> {
  const cls = assertClassName(params?.collection)
  if (!params.points?.length) throw new Error('upsert requires at least one point')
  const ep = endpoint(conn)
  await Promise.all(
    params.points.map(async (p) => {
      const id = String(p.id)
      const body: Record<string, unknown> = { class: cls, id, properties: p.payload ?? {} }
      if (Array.isArray(p.vector)) body.vector = p.vector
      else if (p.vector) body.vectors = p.vector // named vectors (Weaviate 1.24+)
      try {
        await weaviateFetch(ep, 'POST', '/v1/objects', body)
      } catch (err) {
        // POST only creates (422 "already exists" on a taken id, verified live) —
        // fall back to PUT, which replaces the existing object.
        if (statusOf(err) !== 422) throw err
        await weaviateFetch(ep, 'PUT', `/v1/objects/${encodeURIComponent(cls)}/${encodeURIComponent(id)}`, body)
      }
    })
  )
  return { status: 'completed' }
}

async function vectorDelete(params: DbDeleteParams, conn: ProviderConnection | null): Promise<DbWriteResult> {
  const cls = assertClassName(params?.collection)
  if (!params.ids?.length && !params.filter) throw new Error('delete requires `ids` or a `filter`')
  const ep = endpoint(conn)
  if (params.ids?.length) {
    await Promise.all(
      params.ids.map((id) => weaviateFetch(ep, 'DELETE', `/v1/objects/${encodeURIComponent(cls)}/${encodeURIComponent(String(id))}`))
    )
    return { status: 'completed' }
  }
  // Filter delete: Weaviate's delete-by-where is an HTTP DELETE with a body.
  const res = await weaviateFetch<Parameters<typeof mapBatchDeleteResult>[0]>(ep, 'DELETE', '/v1/batch/objects', {
    match: { class: cls, where: params.filter },
    output: 'minimal'
  })
  return mapBatchDeleteResult(res)
}

const NOT_A_FEED =
  'Weaviate is a vector database — search it with ctx.data.search({ collection, vector, provider: "weaviate" }) (and scroll/retrieve/count/upsert/delete), not history()/subscribe().'

export const weaviate: MarketProvider = {
  id: 'weaviate',
  name: 'Weaviate',
  description:
    'Vector database, reached over its REST + GraphQL API. A DATABASE connector, not a market feed: store embeddings + properties in your own classes and query them with ctx.data.search({ collection, vector, provider: "weaviate" }) for similarity search, plus scroll/retrieve/count to browse and upsert/delete to write.',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  async validate({ apiKey, meta }) {
    const ep = { url: (apiKey || DEFAULT_URL).trim() || DEFAULT_URL, apiKey: (meta?.secret || '').trim() }
    if (!apiKey?.trim()) throw new Error('Weaviate URL is required (e.g. http://localhost:8080)')
    // A cheap read proves the endpoint (and API key, when set) line up.
    await weaviateFetch<{ classes?: unknown[] }>(ep, 'GET', '/v1/schema')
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
  // Weaviate is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at the vector surface instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_A_FEED)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_A_FEED)
    return () => {}
  }
}
