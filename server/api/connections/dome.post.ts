// Dome REST proxy (api.domeapi.io). The API key transits this route in an
// `x-api-key` header but is never persisted server-side (the alpha-vantage
// shape). Dome is keyed prediction-market DATA — the path allow-list below
// pins the proxy to the read-only endpoints the adapter uses, so a leaked call
// shape can't be bent toward Dome's order-router surface.

interface DomeProxyBody {
  apiKey?: string
  path?: string
  query?: Record<string, string | number>
}

const BASE_URL = 'https://api.domeapi.io/v1'

// Read-only endpoints the dome adapter calls. Anything else — notably the
// order-router — is refused here regardless of what the browser asks for.
const ALLOWED_PATHS: RegExp[] = [
  /^\/polymarket\/candlesticks\/0x[0-9a-f]{64}$/,
  /^\/polymarket\/markets$/,
  /^\/polymarket\/market-price\/\d+$/,
  /^\/kalshi\/market-price\/[A-Za-z0-9._-]+$/,
  /^\/kalshi\/markets$/
]

export default defineEventHandler(async (event) => {
  const body = await readBody<DomeProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path?.trim() || ''

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing Dome API key' })
  if (!ALLOWED_PATHS.some((re) => re.test(path))) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported Dome path: ${path}` })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) qs.set(k, String(v))
  const url = qs.size ? `${BASE_URL}${path}?${qs}` : `${BASE_URL}${path}`

  try {
    return await $fetch<unknown>(url, {
      method: 'GET',
      headers: { 'x-api-key': apiKey, 'User-Agent': 'Nexow/1.0' }
    })
  } catch (err: unknown) {
    const e = err as { statusCode?: number; status?: number; data?: { message?: string; error?: string }; message?: string }
    const statusCode = e.statusCode || e.status || 502
    // Surface Dome's own message (e.g. "Invalid bearer token…") so the widget
    // sees why, not just that, the call failed.
    const statusMessage = e.data?.message || e.data?.error || e.message || 'Dome request failed'
    throw createError({ statusCode, statusMessage })
  }
})
