// EODHD REST proxy. The API token transits this route as the `api_token` query
// parameter but is never persisted server-side. This proxy is EODHD's ONLY
// transport (its responses carry no Access-Control-Allow-Origin, so the browser
// can never call it directly — see the adapter header). The requested path is
// validated against an allow-list of prefixes so only the read-only bar/quote
// endpoints the adapter uses are reachable, and `fmt=json` is forced so an
// upstream default can never switch the body to CSV.

interface EodhdProxyBody {
  apiKey?: string
  path?: string
  params?: Record<string, string | number>
}

const BASE_URL = 'https://eodhd.com/api'

// Only the read-only endpoints the adapter uses (EOD + intraday bars and the
// real-time quote used for validation). Each prefix is followed by a symbol.
const ALLOWED_PREFIXES = ['/eod/', '/intraday/', '/real-time/']

import { proxyErrorResponse } from '../../utils/proxyError'

export default defineEventHandler(async (event) => {
  const body = await readBody<EodhdProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing EODHD API token' })
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid EODHD path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.params ?? {})) {
    if (k !== 'api_token' && k !== 'fmt') qs.set(k, String(v))
  }
  qs.set('fmt', 'json')
  qs.set('api_token', apiKey)

  const url = `${BASE_URL}${path}?${qs}`

  try {
    return await $fetch<unknown>(url, {
      method: 'GET',
      headers: { 'User-Agent': 'Nexow/1.0', Accept: 'application/json' }
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'EODHD'))
  }
})
