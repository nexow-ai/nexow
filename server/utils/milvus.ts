// Server-only Milvus helpers: the endpoint URL normalizer (SSRF guard), the
// RESTful-v2 path/method allow-list, and the error mapper. Kept out of app/
// (browser) code so the guard is the AUTHORITATIVE transport boundary — a widget's
// request transits the proxy route, and the proxy (not the client adapter) decides
// what may run.
//
// Milvus is a VECTOR database; its RESTful API v2 is POST-only JSON under
// `/v2/vectordb/…` (default port 19530, same as gRPC; Zilliz Cloud over https).
// The reachable surface is pinned to the exact eight endpoints the adapter uses —
// `/collections/drop`, partition/user/role management and everything else under
// `/v2/vectordb` stay unreachable. NOTE: Milvus reports most failures as HTTP 200
// with `{ code != 0, message }`; that envelope is unwrapped client-side in the
// adapter, so the error mapper here only handles transport-level failures. The
// user owns the target host (their own Milvus / Zilliz Cloud), so private hosts
// are allowed; only non-http(s) schemes and unparseable input are rejected.

/** HTTP methods the proxy will forward. The Milvus RESTful v2 API is POST-only —
 *  even reads (list/describe/get/query) are POSTs — so nothing else is needed. */
export const MILVUS_METHODS = new Set(['POST'])

/** Normalize a user-supplied Milvus URI into a base URL (origin + any base path,
 *  trailing slash stripped) that REST paths are prefixed onto. Requires http/https
 *  and throws on malformed or non-http(s) input — an SSRF foot-gun otherwise. The
 *  user owns the target (their own Milvus), so private hosts (localhost, LAN,
 *  Zilliz Cloud) are all allowed; only the scheme is policed. */
export function milvusBaseUrl(raw: string | undefined): string {
  const input = (raw || '').trim()
  if (!input) throw new Error('Milvus URI is required (e.g. http://localhost:19530)')
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new Error('Milvus URI must be a full URL, e.g. http://localhost:19530')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Milvus URI must use http or https')
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

/** The exact RESTful-v2 endpoints the adapter uses — nothing else resolves, so
 *  `/v2/vectordb/collections/drop` (and every other management endpoint) is
 *  unreachable through the proxy. */
const MILVUS_PATHS = new Set([
  '/v2/vectordb/collections/list',
  '/v2/vectordb/collections/describe',
  '/v2/vectordb/collections/get_stats',
  '/v2/vectordb/entities/search',
  '/v2/vectordb/entities/get',
  '/v2/vectordb/entities/query',
  '/v2/vectordb/entities/upsert',
  '/v2/vectordb/entities/delete'
])

/** True when `path` targets one of the allow-listed RESTful-v2 endpoints. */
export function isAllowedMilvusPath(path: string): boolean {
  const clean = (path || '').split('?')[0] ?? ''
  if (!clean || clean.includes('..')) return false
  return MILVUS_PATHS.has(clean)
}

/** Map an upstream transport failure to a {statusCode, statusMessage}. Milvus
 *  puts application errors in a 200 body (`{ code, message }`, unwrapped in the
 *  adapter); what lands here is auth/proxy/HTTP-level trouble — still try the
 *  `{ message }` body shape first. Keep the first line and cap the length. */
export function milvusError(err: unknown): { statusCode: number; statusMessage: string } {
  const e = err as {
    statusCode?: number
    status?: number
    data?: { message?: string } | string
    message?: string
  }
  const statusCode = e.statusCode || e.status || 502
  let detail: string | undefined
  const data = e.data
  if (typeof data === 'string') detail = data
  else if (data && typeof data === 'object') detail = data.message
  const statusMessage = (detail || e.message || 'Milvus request failed').toString().trim().split('\n')[0]!.slice(0, 300)
  return { statusCode, statusMessage }
}
