// Polygon.io REST proxy. The API key transits this route as a query parameter but
// is never persisted server-side. Polygon is keyed by a single `apiKey` query
// param across all endpoints; this proxy validates the requested path against an
// allow-list of prefixes so only the read-only aggregate endpoints the adapter
// uses are reachable.

interface PolygonProxyBody {
  apiKey?: string
  path?: string
  params?: Record<string, string | number>
}

const BASE_URL = 'https://api.polygon.io'

// Only the read-only aggregate (bars / previous-close) endpoints the adapter uses.
const ALLOWED_PREFIXES = ['/v2/aggs/']

export default defineEventHandler(async (event) => {
  const body = await readBody<PolygonProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Polygon.io API key' })
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Polygon.io path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.params ?? {})) {
    if (k !== 'apiKey' && k !== 'apikey') qs.set(k, String(v))
  }
  qs.set('apiKey', apiKey)

  const url = `${BASE_URL}${path}?${qs}`

  try {
    return await $fetch(url, {
      method: 'GET',
      headers: { 'User-Agent': 'Nexow/1.0', Accept: 'application/json' }
    })
  } catch (err: unknown) {
    const e = err as {
      statusCode?: number
      status?: number
      data?: { message?: string; error?: string }
      message?: string
    }
    const statusCode = e.statusCode || e.status || 502
    const statusMessage = e.data?.message || e.data?.error || e.message || 'Polygon.io request failed'
    throw createError({ statusCode, statusMessage })
  }
})
