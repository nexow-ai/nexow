// OANDA REST proxy. This is the DEFAULT route: the client forwards requests here
// with the user's own bearer token, which transits this route but is never
// persisted server-side. OANDA does reflect our origin, so it is also one of the
// browser-direct venues (`DIRECT_FLAG_KEYS.oanda` / `nexow:oanda-direct`, see
// docs/browser-direct-connectors.md) — with that opt-in flag on, the client calls
// OANDA itself and never reaches this route. (This comment used to claim the
// browser *cannot* call OANDA directly, which the adapter has contradicted since
// the direct flag shipped.)
//
// Supports GET reads (candles, account, positions) and write methods
// (POST/PUT/PATCH) for order execution and position management under /v3/.

interface OandaProxyBody {
  apiKey?: string
  environment?: 'practice' | 'live'
  path?: string
  query?: Record<string, string | number>
  method?: string
  body?: unknown
}

const ALLOWED_METHODS = ['GET', 'POST', 'PUT', 'PATCH']

const BASE: Record<string, string> = {
  practice: 'https://api-fxpractice.oanda.com',
  live: 'https://api-fxtrade.oanda.com'
}

import { proxyErrorResponse } from '../../utils/proxyError'

export default defineEventHandler(async (event) => {
  const body = await readBody<OandaProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''
  const environment = body?.environment === 'live' ? 'live' : 'practice'

  const method = (body?.method ?? 'GET').toUpperCase()
  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing OANDA API key' })
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  if (!path.startsWith('/v3/') || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid OANDA path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) qs.set(k, String(v))
  const url = `${BASE[environment]}${path}${qs.toString() ? `?${qs}` : ''}`

  try {
    // Explicit <unknown>: with the response left to inference, Nitro's typed $fetch
    // matches the url against every route in the app and overflows the checker's stack.
    return await $fetch<unknown>(url, {
      method: method as 'GET' | 'POST' | 'PUT' | 'PATCH',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Accept-Datetime-Format': 'RFC3339'
      },
      body: method === 'GET' ? undefined : (body?.body ?? {})
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'OANDA'))
  }
})
