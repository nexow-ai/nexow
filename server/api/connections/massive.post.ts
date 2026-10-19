// Massive (ex Polygon.io) REST proxy. The API key transits this route as a query
// parameter but is never persisted server-side. Massive is keyed by a single
// `apiKey` query param across all endpoints; this proxy forwards GET-only requests
// whose path sits under a known read family (see ALLOWED_PREFIXES below) — both
// the typed adapter calls and the generic venueGet surface go through here.

interface MassiveProxyBody {
  apiKey?: string
  path?: string
  params?: Record<string, string | number>
}

const BASE_URL = 'https://api.massive.com'

// The security boundary here is HOST + METHOD: every request is a GET against
// api.massive.com with the user's own key — Massive is a data-only venue with no
// write or account-management API on this host. The prefixes below therefore
// document its READ families (they gate typos and path probing, not privileges):
//   /v1 /v2 /v3      — legacy-numbered families: aggregates, snapshots, last
//                      trade/quote, reference (tickers, news, options contracts),
//                      market status, indicators, currency conversion
//   /stocks          — newer stocks families: corporate actions (/stocks/v1/*),
//                      fundamentals (/stocks/financials/v1/*), filings
//   /futures         — futures aggregates, contracts, products, schedules
//   /fed             — macro-economic series (yields, inflation, labor)
//   /benzinga /etf-global /tmx /alternative — partner & alternative datasets
const ALLOWED_PREFIXES = [
  '/v1/',
  '/v2/',
  '/v3/',
  '/stocks/',
  '/futures/',
  '/fed/',
  '/benzinga/',
  '/etf-global/',
  '/tmx/',
  '/alternative/'
]

import { proxyErrorResponse } from '../../utils/proxyError'

export default defineEventHandler(async (event) => {
  const body = await readBody<MassiveProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Massive API key' })
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Massive path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.params ?? {})) {
    if (k !== 'apiKey' && k !== 'apikey') qs.set(k, String(v))
  }
  qs.set('apiKey', apiKey)

  const url = `${BASE_URL}${path}?${qs}`

  try {
    return await $fetch<unknown>(url, {
      method: 'GET',
      headers: { 'User-Agent': 'Nexow/1.0', Accept: 'application/json' }
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'Massive'))
  }
})
