// Weaviate REST/GraphQL proxy. Weaviate is a VECTOR database reached over its
// REST v1 API plus GraphQL at POST /v1/graphql (default port 8080; Weaviate Cloud
// over https). The browser can't call it directly — a self-hosted instance is on
// localhost / a private network and Weaviate Cloud sends no CORS for our origin —
// so this route reaches the user-configured host server-side. The base URL +
// optional API key come from the user's stored connection (never from widget
// code), so a sandboxed widget can choose the operation + class but cannot
// redirect the proxy at an arbitrary host.
//
// SAFETY: the method+path pair is constrained to the schema/objects/graphql
// surface the adapter uses (isAllowedWeaviatePath). Weaviate deletes objects with
// a real HTTP DELETE (`/v1/objects/<class>/<id>`, and by-filter as
// `DELETE /v1/batch/objects` WITH a JSON body — verified live on 1.27), so unlike
// the Qdrant proxy DELETE is forwarded — but only for those two paths; the
// class-drop `DELETE /v1/schema/<class>` is unreachable. The API key, when set,
// transits as the `Authorization: Bearer` header and is never persisted
// server-side.

import { WEAVIATE_METHODS, isAllowedWeaviatePath, weaviateBaseUrl, weaviateError } from '../../utils/weaviate'

interface WeaviateProxyBody {
  /** The Weaviate base URL the connection points at (origin [+ base path]). */
  url?: string
  /** Optional Weaviate API key (Weaviate Cloud / secured instances). */
  apiKey?: string
  /** REST method; one of WEAVIATE_METHODS (path rules are method-aware). */
  method?: string
  /** REST path under the base URL, e.g. `/v1/graphql` or `/v1/objects?class=Docs`. */
  path?: string
  /** JSON request body for POST/PUT. */
  body?: unknown
}

export default defineEventHandler(async (event) => {
  const reqBody = await readBody<WeaviateProxyBody>(event)
  const method = (reqBody?.method ?? 'GET').toUpperCase()
  const path = reqBody?.path ?? ''
  const apiKey = reqBody?.apiKey?.trim()

  if (!WEAVIATE_METHODS.has(method)) {
    throw createError({ statusCode: 400, statusMessage: `Method not allowed: ${method}` })
  }
  if (!isAllowedWeaviatePath(method, path)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Weaviate path' })
  }

  let base: string
  try {
    base = weaviateBaseUrl(reqBody?.url)
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: (err as Error).message })
  }

  const url = `${base}${path.startsWith('/') ? path : `/${path}`}`
  // POST/PUT always carry JSON; DELETE only for the batch (by-filter) endpoint —
  // a per-object DELETE sends no body at all.
  const body: Record<string, unknown> | undefined =
    method === 'GET' ? undefined
    : method === 'DELETE' ? (reqBody?.body as Record<string, unknown> | undefined)
    : ((reqBody?.body ?? {}) as Record<string, unknown>)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'

  try {
    // Per-object DELETE answers 204 No Content; $fetch resolves that as an empty body.
    return await $fetch<unknown>(url, {
      method: method as 'GET' | 'POST' | 'PUT' | 'DELETE',
      headers,
      body
    })
  } catch (err: unknown) {
    const { statusCode, statusMessage } = weaviateError(err)
    throw createError({ statusCode, statusMessage })
  }
})
