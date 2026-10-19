// Databento REST proxy. Auth is HTTP Basic with the API key as the username and
// an empty password — the credential rides an Authorization header this route
// builds, so unlike the query-param venues this proxy is Databento's ONLY
// transport (no browser-direct flag; Databento also serves no
// Access-Control-Allow-Origin). The key transits this route but is never
// persisted server-side. Responses are forwarded as RAW TEXT because
// timeseries.get_range answers JSON lines, not a JSON document — the adapter
// owns the parsing.

interface DatabentoProxyBody {
  apiKey?: string
  path?: string
  params?: Record<string, string | number>
}

const BASE_URL = 'https://hist.databento.com'

// Only the read-only endpoints the adapter uses (bar range reads plus the
// dataset listing used for validation).
const ALLOWED_PATHS = new Set(['/v0/timeseries.get_range', '/v0/metadata.list_datasets'])

import { proxyErrorResponse } from '../../utils/proxyError'

export default defineEventHandler(async (event) => {
  const body = await readBody<DatabentoProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Databento API key' })
  if (!ALLOWED_PATHS.has(path)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Databento path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.params ?? {})) {
    qs.set(k, String(v))
  }

  const query = qs.toString()
  const url = `${BASE_URL}${path}${query ? `?${query}` : ''}`

  try {
    return await $fetch<unknown>(url, {
      method: 'GET',
      responseType: 'text',
      headers: {
        Authorization: `Basic ${btoa(`${apiKey}:`)}`,
        'User-Agent': 'Nexow/1.0'
      }
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'Databento'))
  }
})
