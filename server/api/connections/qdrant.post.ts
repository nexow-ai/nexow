// Qdrant REST proxy. Qdrant is a VECTOR database reached over its REST API
// (default port 6333; Qdrant Cloud over https). The browser can't call it directly
// — a self-hosted instance is on localhost / a private network and Qdrant Cloud
// sends no CORS for our origin — so this route reaches the user-configured host
// server-side. The base URL + optional API key come from the user's stored
// connection (never from widget code), so a sandboxed widget can choose the
// operation + collection but cannot redirect the proxy at an arbitrary host.
//
// SAFETY: the path is constrained to the collection/points endpoints the adapter
// uses (isAllowedQdrantPath) and the method to GET/POST/PUT (QDRANT_METHODS) — so
// the collection-drop DELETE endpoint is unreachable. The API key, when set,
// transits as the `api-key` header and is never persisted server-side.

import { QDRANT_METHODS, isAllowedQdrantPath, qdrantBaseUrl, qdrantError } from '../../utils/qdrant'

interface QdrantProxyBody {
  /** The Qdrant base URL the connection points at (origin [+ base path]). */
  url?: string
  /** Optional Qdrant API key (Qdrant Cloud / secured instances). */
  apiKey?: string
  /** REST method; one of QDRANT_METHODS. */
  method?: string
  /** REST path under the base URL, e.g. `/collections/docs/points/search`. */
  path?: string
  /** JSON request body for POST/PUT. */
  body?: unknown
}

export default defineEventHandler(async (event) => {
  const reqBody = await readBody<QdrantProxyBody>(event)
  const method = (reqBody?.method ?? 'GET').toUpperCase()
  const path = reqBody?.path ?? ''
  const apiKey = reqBody?.apiKey?.trim()

  if (!QDRANT_METHODS.has(method)) {
    throw createError({ statusCode: 400, statusMessage: `Method not allowed: ${method}` })
  }
  if (!isAllowedQdrantPath(path)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Qdrant path' })
  }

  let base: string
  try {
    base = qdrantBaseUrl(reqBody?.url)
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: (err as Error).message })
  }

  const url = `${base}${path.startsWith('/') ? path : `/${path}`}`
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (apiKey) headers['api-key'] = apiKey
  if (method !== 'GET') headers['Content-Type'] = 'application/json'

  try {
    return await $fetch<unknown>(url, {
      method: method as 'GET' | 'POST' | 'PUT',
      headers,
      body: method === 'GET' ? undefined : (reqBody?.body ?? {})
    })
  } catch (err: unknown) {
    const { statusCode, statusMessage } = qdrantError(err)
    throw createError({ statusCode, statusMessage })
  }
})
