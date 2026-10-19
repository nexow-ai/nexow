// Finnhub REST proxy. The API key transits this route as the `token` query
// parameter but is never persisted server-side. Finnhub is keyed by that single
// query param across all endpoints; this proxy validates the requested path
// against an allow-list so only the read-only quote/candle endpoints the adapter
// uses are reachable.

interface FinnhubProxyBody {
  apiKey?: string
  path?: string
  params?: Record<string, string | number>
}

const BASE_URL = 'https://finnhub.io/api/v1'

// Only the read-only endpoints the adapter uses (candles per asset class plus
// the quote used for validation).
const ALLOWED_PATHS = new Set(['/quote', '/stock/candle', '/crypto/candle', '/forex/candle'])

import { proxyErrorResponse } from '../../utils/proxyError'

export default defineEventHandler(async (event) => {
  const body = await readBody<FinnhubProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Finnhub API key' })
  if (!ALLOWED_PATHS.has(path)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Finnhub path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.params ?? {})) {
    if (k !== 'token') qs.set(k, String(v))
  }
  qs.set('token', apiKey)

  const url = `${BASE_URL}${path}?${qs}`

  try {
    return await $fetch<unknown>(url, {
      method: 'GET',
      headers: { 'User-Agent': 'Nexow/1.0', Accept: 'application/json' }
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'Finnhub'))
  }
})
