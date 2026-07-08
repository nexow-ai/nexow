// X (Twitter) API v2 proxy. The app-only bearer token transits this route in the
// request body but is never persisted server-side; it is attached here as the
// `Authorization: Bearer` header so it never reaches the browser-run widget. Only
// the read-only endpoints the adapter uses are reachable — the requested path is
// validated against an allow-list of prefixes — so the proxy can't be turned into
// a write relay; params ride as the query string.

interface TwitterProxyBody {
  apiKey?: string
  path?: string
  params?: Record<string, string | number | boolean>
}

const BASE_URL = 'https://api.twitter.com/2'

// Only the read-only v2 endpoints the adapter uses: recent tweet search, and the
// user lookup + timeline endpoints (both under /users/).
const ALLOWED_PREFIXES = ['/tweets/search/recent', '/users/']

import { proxyErrorResponse } from '../../utils/proxyError'

export default defineEventHandler(async (event) => {
  const body = await readBody<TwitterProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing X bearer token' })
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid X path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.params ?? {})) qs.set(k, String(v))

  const url = `${BASE_URL}${path}${qs.toString() ? `?${qs}` : ''}`

  try {
    return await $fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'User-Agent': 'Nexow/1.0',
        Accept: 'application/json'
      }
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'X (Twitter)'))
  }
})
