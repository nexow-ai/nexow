// Trading Economics REST proxy. The API key transits this route as the `c` query
// parameter but is never persisted server-side. Trading Economics is keyed by a
// single `c` query param across all endpoints; this proxy validates the requested
// path against an allow-list of prefixes so only the read-only markets endpoints
// the adapter uses are reachable.

interface TeProxyBody {
  apiKey?: string
  path?: string
  params?: Record<string, string | number>
}

const BASE_URL = 'https://api.tradingeconomics.com'

// Only the read-only markets endpoints the adapter uses (historical / intraday
// bars and the symbol quote used for validation).
const ALLOWED_PREFIXES = ['/markets/']

export default defineEventHandler(async (event) => {
  const body = await readBody<TeProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Trading Economics API key' })
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Trading Economics path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.params ?? {})) {
    if (k !== 'c') qs.set(k, String(v))
  }
  qs.set('c', apiKey)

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
    const statusMessage = e.data?.message || e.data?.error || e.message || 'Trading Economics request failed'
    throw createError({ statusCode, statusMessage })
  }
})
