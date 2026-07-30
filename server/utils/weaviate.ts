// Server-only Weaviate helpers: the endpoint URL normalizer (SSRF guard), the REST
// path/method allow-list, and the error mapper. Kept out of app/ (browser) code so
// the guard is the AUTHORITATIVE transport boundary — a widget's request transits
// the proxy route, and the proxy (not the client adapter) decides what may run.
//
// Weaviate is a VECTOR database reached over REST v1 + GraphQL (POST /v1/graphql).
// Unlike Qdrant, per-object deletion is a real HTTP DELETE — so the allow-list is
// METHOD-AWARE: DELETE is permitted ONLY on `/v1/objects/<class>/<id>` and never on
// `/v1/schema/<class>` (the class-drop endpoint), which stays unreachable. The user
// owns the target host (their own Weaviate / Weaviate Cloud cluster), so private
// hosts are allowed; only non-http(s) schemes and unparseable input are rejected.

/** HTTP methods the proxy will forward. DELETE is included (Weaviate deletes
 *  objects with `DELETE /v1/objects/<class>/<id>` and by filter with
 *  `DELETE /v1/batch/objects`) but the path rule below pins it to those two —
 *  the schema/class-drop DELETE endpoints can't be reached. */
export const WEAVIATE_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE'])

/** Normalize a user-supplied Weaviate endpoint into a base URL (origin + any base
 *  path, trailing slash stripped) that REST paths are prefixed onto. Requires
 *  http/https and throws on malformed or non-http(s) input — an SSRF foot-gun
 *  otherwise. The user owns the target (their own Weaviate), so private hosts
 *  (localhost, LAN, Weaviate Cloud) are all allowed; only the scheme is policed. */
export function weaviateBaseUrl(raw: string | undefined): string {
  const input = (raw || '').trim()
  if (!input) throw new Error('Weaviate URL is required (e.g. http://localhost:8080)')
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new Error('Weaviate URL must be a full URL, e.g. http://localhost:8080')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Weaviate URL must use http or https')
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

/** True when `method` + `path` target the schema / objects / graphql surface the
 *  adapter uses. Method-aware on purpose: GET may read the schema and objects,
 *  POST may run GraphQL and create objects, PUT may replace one object, and
 *  DELETE may remove ONE object (`/v1/objects/<class>/<id>`) or run the
 *  filter-scoped batch delete (`DELETE /v1/batch/objects` — Weaviate's
 *  delete-by-where IS an HTTP DELETE with a body, verified live on 1.27) — never
 *  a class: `DELETE /v1/schema/<class>` stays unreachable. Rejects path
 *  traversal; the query string (`?include=vector`, cursor params) is ignored. */
export function isAllowedWeaviatePath(method: string, path: string): boolean {
  const clean = (path || '').split('?')[0] ?? ''
  if (!clean || clean.includes('..')) return false
  const seg = clean.split('/').filter(Boolean)
  if (seg[0] !== 'v1') return false
  const m = (method || '').toUpperCase()
  const rest = seg.slice(1)
  if (m === 'GET') {
    if (rest[0] === 'schema' && rest.length <= 2) return true // /v1/schema[/<class>]
    if (rest[0] === 'objects' && (rest.length === 1 || rest.length === 3)) return true // list | one object
    return false
  }
  if (m === 'POST') {
    return clean === '/v1/graphql' || clean === '/v1/objects'
  }
  if (m === 'PUT') {
    return rest[0] === 'objects' && rest.length === 3 // /v1/objects/<class>/<id> only
  }
  if (m === 'DELETE') {
    if (clean === '/v1/batch/objects') return true // filter-scoped batch delete
    return rest[0] === 'objects' && rest.length === 3 // one object
  }
  return false
}

/** Map an upstream Weaviate failure to a {statusCode, statusMessage}. Weaviate
 *  REST errors arrive as `{ error: [{ message }] }` (occasionally `{ message }` or
 *  a plain string). Keep the first line and cap the length. */
export function weaviateError(err: unknown): { statusCode: number; statusMessage: string } {
  const e = err as {
    statusCode?: number
    status?: number
    data?: { error?: { message?: string }[] | string; message?: string } | string
    message?: string
  }
  const statusCode = e.statusCode || e.status || 502
  let detail: string | undefined
  const data = e.data
  if (typeof data === 'string') {
    detail = data
  } else if (data && typeof data === 'object') {
    const errField = data.error
    detail =
      Array.isArray(errField) ? errField[0]?.message
      : typeof errField === 'string' ? errField
      : data.message
  }
  const statusMessage = (detail || e.message || 'Weaviate request failed').toString().trim().split('\n')[0]!.slice(0, 300)
  return { statusCode, statusMessage }
}
