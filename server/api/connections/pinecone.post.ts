// Pinecone data-plane proxy. Pinecone is a managed VECTOR database whose data
// plane lives on a per-index host (`https://<index>.svc.<region>.pinecone.io`).
// The browser can't call it directly — Pinecone sends no CORS for our origin and
// the request must carry the user's API key — so this route reaches the
// user-configured index host server-side. The host + API key come from the user's
// stored connection (never from widget code), so a sandboxed widget can choose
// the operation + namespace but cannot redirect the proxy at an arbitrary host.
//
// SAFETY: the path is constrained to the six data-plane endpoints the adapter
// uses (isAllowedPineconePath) and the method to GET/POST (PINECONE_METHODS) —
// the control plane (api.pinecone.io: index create/delete, key management) is
// simply not in the allow-list. Every call pins X-Pinecone-API-Version so a
// future default-version bump can't silently change response shapes. The API key
// transits as the `Api-Key` header and is never persisted server-side.

import { PINECONE_API_VERSION, PINECONE_METHODS, isAllowedPineconePath, pineconeBaseUrl, pineconeError } from '../../utils/pinecone'

interface PineconeProxyBody {
  /** The Pinecone index host (bare host or full URL; https assumed when bare). */
  url?: string
  /** The Pinecone API key. */
  apiKey?: string
  /** REST method; one of PINECONE_METHODS. */
  method?: string
  /** Data-plane path, e.g. `/query` or `/vectors/list?namespace=ns&limit=50`. */
  path?: string
  /** JSON request body for POST. */
  body?: unknown
}

export default defineEventHandler(async (event) => {
  const reqBody = await readBody<PineconeProxyBody>(event)
  const method = (reqBody?.method ?? 'GET').toUpperCase()
  const path = reqBody?.path ?? ''
  const apiKey = reqBody?.apiKey?.trim()

  if (!PINECONE_METHODS.has(method)) {
    throw createError({ statusCode: 400, statusMessage: `Method not allowed: ${method}` })
  }
  if (!isAllowedPineconePath(path)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Pinecone path' })
  }
  if (!apiKey) {
    throw createError({ statusCode: 400, statusMessage: 'Pinecone API key is required' })
  }

  let base: string
  try {
    base = pineconeBaseUrl(reqBody?.url)
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: (err as Error).message })
  }

  const url = `${base}${path.startsWith('/') ? path : `/${path}`}`
  const headers: Record<string, string> = {
    'Accept': 'application/json',
    'Api-Key': apiKey,
    'X-Pinecone-API-Version': PINECONE_API_VERSION
  }
  if (method !== 'GET') headers['Content-Type'] = 'application/json'

  try {
    return await $fetch<unknown>(url, {
      method: method as 'GET' | 'POST',
      headers,
      body: method === 'GET' ? undefined : (reqBody?.body ?? {})
    })
  } catch (err: unknown) {
    const { statusCode, statusMessage } = pineconeError(err)
    throw createError({ statusCode, statusMessage })
  }
})
