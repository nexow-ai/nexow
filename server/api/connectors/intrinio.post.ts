// Intrinio REST proxy. The API key transits this route as a query parameter but
// is never persisted server-side. Intrinio is keyed by a single `api_key` query
// param across all endpoints; this proxy validates the requested path against an
// allow-list of prefixes so only the endpoints the adapter uses are reachable.

interface IntrinioProxyBody {
  apiKey?: string
  path?: string
  params?: Record<string, string | number>
}

const BASE_URL = 'https://api-v2.intrinio.com'

// Only the read-only price endpoints the adapter actually uses are reachable.
const ALLOWED_PREFIXES = ['/securities/']

export default defineEventHandler(async (event) => {
  const body = await readBody<IntrinioProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Intrinio API key' })
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Intrinio path' })
  }

  const qs = new URLSearchParams()
  qs.set('api_key', apiKey)
  for (const [k, v] of Object.entries(body?.params ?? {})) {
    if (k !== 'api_key') qs.set(k, String(v))
  }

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
    const statusMessage = e.data?.message || e.data?.error || e.message || 'Intrinio request failed'
    throw createError({ statusCode, statusMessage })
  }
})
