// Server-only Qdrant helpers: the endpoint URL normalizer (SSRF guard), the REST
// path/method allow-list, and the error mapper. Kept out of app/ (browser) code so
// the guard is the AUTHORITATIVE transport boundary — a widget's request transits
// the proxy route, and the proxy (not the client adapter) decides what may run.
//
// Qdrant is a VECTOR database reached over its REST API. Unlike the SQL connectors
// (ClickHouse / Postgres) there is no SQL string to vet; instead we constrain the
// reachable surface to the collection + points endpoints the adapter uses, and the
// HTTP methods that read or write points (GET/POST/PUT) — never DELETE, so a
// collection can't be dropped through the proxy. The user owns the target host
// (their own Qdrant), so private hosts are allowed; only non-http(s) schemes and
// unparseable input are rejected.

/** HTTP methods the proxy will forward. DELETE is intentionally excluded so the
 *  collection-drop / delete-point-by-id endpoints can't be reached; Qdrant's
 *  point deletion is a POST (`/points/delete`), which an adapter can still use. */
export const QDRANT_METHODS = new Set(['GET', 'POST', 'PUT'])

/** Normalize a user-supplied Qdrant endpoint into a base URL (origin + any base
 *  path, trailing slash stripped) that REST paths are prefixed onto. Requires
 *  http/https and throws on malformed or non-http(s) input — an SSRF foot-gun
 *  otherwise. The user owns the target (their own Qdrant), so private hosts
 *  (localhost, LAN, Qdrant Cloud) are all allowed; only the scheme is policed. */
export function qdrantBaseUrl(raw: string | undefined): string {
  const input = (raw || '').trim()
  if (!input) throw new Error('Qdrant URL is required (e.g. http://localhost:6333)')
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new Error('Qdrant URL must be a full URL, e.g. http://localhost:6333')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Qdrant URL must use http or https')
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

/** True when `path` targets the collection / points REST surface the adapter uses.
 *  Pins to `/collections` and `/collections/...` (the only endpoints we expose) and
 *  rejects path traversal. The query string (e.g. `?wait=true`) is ignored here. */
export function isAllowedQdrantPath(path: string): boolean {
  const clean = (path || '').split('?')[0] ?? ''
  if (!clean || clean.includes('..')) return false
  return clean === '/collections' || clean.startsWith('/collections/')
}

/** Map an upstream Qdrant failure to a {statusCode, statusMessage}. Qdrant returns
 *  errors as `{ status: { error: "..." } }` (or occasionally a plain string), so
 *  prefer that text, falling back to the thrown message. Keep the first line and
 *  cap the length — Qdrant validation errors can be verbose. */
export function qdrantError(err: unknown): { statusCode: number; statusMessage: string } {
  const e = err as {
    statusCode?: number
    status?: number
    data?: { status?: { error?: string } | string; message?: string } | string
    message?: string
  }
  const statusCode = e.statusCode || e.status || 502
  let detail: string | undefined
  const data = e.data
  if (typeof data === 'string') {
    detail = data
  } else if (data && typeof data === 'object') {
    const status = data.status
    detail =
      typeof status === 'object' ? status?.error
      : typeof status === 'string' ? status
      : data.message
  }
  const statusMessage = (detail || e.message || 'Qdrant request failed').toString().trim().split('\n')[0]!.slice(0, 300)
  return { statusCode, statusMessage }
}
