// Milvus RESTful-v2 proxy. Milvus is a VECTOR database reached over its POST-only
// RESTful API v2 under `/v2/vectordb/…` (default port 19530; Zilliz Cloud over
// https). The browser can't call it directly — a self-hosted instance is on
// localhost / a private network and Zilliz Cloud sends no CORS for our origin —
// so this route reaches the user-configured host server-side. The URI + optional
// token come from the user's stored connection (never from widget code), so a
// sandboxed widget can choose the operation + collection but cannot redirect the
// proxy at an arbitrary host.
//
// SAFETY: the path is pinned to the exact eight endpoints the adapter uses
// (isAllowedMilvusPath) and the method to POST (MILVUS_METHODS) — so
// `/v2/vectordb/collections/drop` and the partition/user/role management
// endpoints are unreachable. Milvus reports most failures as HTTP 200 with
// `{ code != 0, message }`; that envelope passes through verbatim and is
// unwrapped by the client adapter. The token, when set, transits as the
// `Authorization: Bearer` header and is never persisted server-side.

import { MILVUS_METHODS, isAllowedMilvusPath, milvusBaseUrl, milvusError } from '../../utils/milvus'

interface MilvusProxyBody {
  /** The Milvus URI the connection points at (origin [+ base path]). */
  url?: string
  /** Optional Milvus token (`user:password`) or Zilliz Cloud API key. */
  apiKey?: string
  /** REST method; the RESTful v2 API is POST-only. */
  method?: string
  /** REST path under the base URL, e.g. `/v2/vectordb/entities/search`. */
  path?: string
  /** JSON request body. */
  body?: unknown
}

export default defineEventHandler(async (event) => {
  const reqBody = await readBody<MilvusProxyBody>(event)
  const method = (reqBody?.method ?? 'POST').toUpperCase()
  const path = reqBody?.path ?? ''
  const apiKey = reqBody?.apiKey?.trim()

  if (!MILVUS_METHODS.has(method)) {
    throw createError({ statusCode: 400, statusMessage: `Method not allowed: ${method}` })
  }
  if (!isAllowedMilvusPath(path)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Milvus path' })
  }

  let base: string
  try {
    base = milvusBaseUrl(reqBody?.url)
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: (err as Error).message })
  }

  const url = `${base}${path.startsWith('/') ? path : `/${path}`}`
  const headers: Record<string, string> = { 'Accept': 'application/json', 'Content-Type': 'application/json' }
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`

  try {
    return await $fetch<unknown>(url, { method: 'POST', headers, body: reqBody?.body ?? {} })
  } catch (err: unknown) {
    const { statusCode, statusMessage } = milvusError(err)
    throw createError({ statusCode, statusMessage })
  }
})
