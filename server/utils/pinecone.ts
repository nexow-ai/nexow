// Server-only Pinecone helpers: the index-host URL normalizer (SSRF guard), the
// data-plane path/method allow-list, and the error mapper. Kept out of app/
// (browser) code so the guard is the AUTHORITATIVE transport boundary — a widget's
// request transits the proxy route, and the proxy (not the client adapter) decides
// what may run.
//
// Pinecone is a managed VECTOR database whose DATA PLANE lives on a per-index host
// (`https://<index>-<project>.svc.<region>.pinecone.io`). The proxy only ever
// reaches the six data-plane endpoints the adapter uses — the CONTROL plane
// (api.pinecone.io: create/delete indexes, API keys) is simply not in the
// allow-list, so even a request that points the proxy at it can't do anything.
// The user owns the target host (their index, or a local Pinecone Local dev
// container), so private hosts are allowed; only the scheme is policed.

/** HTTP methods the proxy will forward. The data plane deletes vectors with a
 *  POST (`/vectors/delete`), so DELETE itself is never needed nor allowed. */
export const PINECONE_METHODS = new Set(['GET', 'POST'])

/** The API version every proxied call pins (X-Pinecone-API-Version). Verified
 *  live 2026-07-28: api.pinecone.io accepts 2025-01/2025-04/2025-10/2026-04 and
 *  rejects 2026-01/2030-01; docs.pinecone.io/reference/api/versioning names
 *  2026-04 the current stable release. */
export const PINECONE_API_VERSION = '2026-04'

/** Normalize a user-supplied Pinecone index host into a base URL. The Pinecone
 *  console shows the host WITHOUT a scheme (`my-index-abc.svc.us-east-1.pinecone.io`),
 *  so a bare host is accepted and upgraded to https. Requires http/https and
 *  throws on malformed input. http stays allowed for the self-hosted Pinecone
 *  Local dev container (http://localhost:5081), mirroring the other db venues. */
export function pineconeBaseUrl(raw: string | undefined): string {
  let input = (raw || '').trim()
  if (!input) throw new Error('Pinecone index host is required (e.g. my-index-abc.svc.us-east-1.pinecone.io)')
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) input = `https://${input}`
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new Error('Pinecone index host must be a host or URL, e.g. https://my-index-abc.svc.us-east-1.pinecone.io')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Pinecone index host must use http or https')
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

/** The exact data-plane endpoints the adapter uses — nothing else resolves.
 *  Query strings (`?ids=…&namespace=…` on fetch/list) are ignored here. */
const PINECONE_PATHS = new Set([
  '/query',
  '/describe_index_stats',
  '/vectors/fetch',
  '/vectors/list',
  '/vectors/upsert',
  '/vectors/delete'
])

/** True when `path` targets one of the allow-listed data-plane endpoints. */
export function isAllowedPineconePath(path: string): boolean {
  const clean = (path || '').split('?')[0] ?? ''
  if (!clean || clean.includes('..')) return false
  return PINECONE_PATHS.has(clean)
}

/** Map an upstream Pinecone failure to a {statusCode, statusMessage}. Pinecone
 *  answers errors as `{ error: { code, message }, status }` — and occasionally as
 *  a bare string (`Invalid API key`). Keep the first line and cap the length. */
export function pineconeError(err: unknown): { statusCode: number; statusMessage: string } {
  const e = err as {
    statusCode?: number
    status?: number
    data?: { error?: { message?: string } | string; message?: string } | string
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
      typeof errField === 'object' ? errField?.message
      : typeof errField === 'string' ? errField
      : data.message
  }
  const statusMessage = (detail || e.message || 'Pinecone request failed').toString().trim().split('\n')[0]!.slice(0, 300)
  return { statusCode, statusMessage }
}
