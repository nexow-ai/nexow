// Twelve Data REST proxy. The API key transits this route as the `apikey` query
// parameter but is never persisted server-side. Twelve Data is keyed by that
// single query param across all endpoints; this proxy validates the requested
// path against an allow-list so only the read-only time-series/quote endpoints
// the adapter uses are reachable. (Failures often arrive as HTTP 200 with an
// embedded { status: 'error' } body — those pass through verbatim for the
// adapter's tdCheckError to translate.)

interface TwelveDataProxyBody {
  apiKey?: string
  path?: string
  params?: Record<string, string | number>
}

const BASE_URL = 'https://api.twelvedata.com'

// Only the read-only endpoints the adapter uses.
const ALLOWED_PATHS = new Set(['/time_series', '/quote'])

import { proxyErrorResponse } from '../../utils/proxyError'

export default defineEventHandler(async (event) => {
  const body = await readBody<TwelveDataProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Twelve Data API key' })
  if (!ALLOWED_PATHS.has(path)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Twelve Data path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.params ?? {})) {
    if (k !== 'apikey') qs.set(k, String(v))
  }
  qs.set('apikey', apiKey)

  const url = `${BASE_URL}${path}?${qs}`

  try {
    return await $fetch<unknown>(url, {
      method: 'GET',
      headers: { 'User-Agent': 'Nexow/1.0', Accept: 'application/json' }
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'Twelve Data'))
  }
})
