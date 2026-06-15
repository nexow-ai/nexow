// OANDA REST proxy. The browser cannot call OANDA directly (no CORS headers for
// our origin), so the client forwards read requests here with the user's own
// bearer token. The token transits this route but is never persisted server-side.
//
// Restricted to GET reads under /v3/ — Phase 2 is data only, no trading.

interface OandaProxyBody {
  apiKey?: string
  environment?: 'practice' | 'live'
  path?: string
  query?: Record<string, string | number>
}

const BASE: Record<string, string> = {
  practice: 'https://api-fxpractice.oanda.com',
  live: 'https://api-fxtrade.oanda.com'
}

export default defineEventHandler(async (event) => {
  const body = await readBody<OandaProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''
  const environment = body?.environment === 'live' ? 'live' : 'practice'

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing OANDA API key' })
  if (!path.startsWith('/v3/') || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid OANDA path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) qs.set(k, String(v))
  const url = `${BASE[environment]}${path}${qs.toString() ? `?${qs}` : ''}`

  try {
    return await $fetch(url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Accept-Datetime-Format': 'RFC3339'
      }
    })
  } catch (err: unknown) {
    const e = err as { statusCode?: number; status?: number; data?: { errorMessage?: string }; message?: string }
    const statusCode = e.statusCode || e.status || 502
    const statusMessage = e.data?.errorMessage || e.message || 'OANDA request failed'
    throw createError({ statusCode, statusMessage })
  }
})
