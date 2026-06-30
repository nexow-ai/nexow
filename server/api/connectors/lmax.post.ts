// LMAX Account API proxy. The DEFAULT route for LMAX's keyed calls (trading +
// account): the client forwards the request here with its own client_key_id +
// secret; the proxy HMAC-signs the auth challenge, caches the bearer token, and
// forwards to the venue. The secret transits this route but is never persisted.
// (When the per-venue browser-direct flag is on, the client signs + calls LMAX
// itself and never hits this route.)
//
// Public market data (instruments/ticker/orderbook/WS) is keyless and CORS-`*`, so
// it never comes through here — it's called straight from the browser.

import { lmaxServerRequest } from '../../utils/lmax'

interface LmaxProxyBody {
  venueId?: string
  environment?: 'practice' | 'live'
  clientKeyId?: string
  secret?: string
  method?: string
  path?: string
  query?: Record<string, string | number>
  body?: unknown
}

const ALLOWED_METHODS = ['GET', 'POST', 'PUT']
const ALLOWED_VENUES = ['lmax', 'lmax_digital']

export default defineEventHandler(async (event) => {
  const body = await readBody<LmaxProxyBody>(event)
  const venueId = body?.venueId ?? ''
  const clientKeyId = body?.clientKeyId?.trim()
  const secret = body?.secret?.trim()
  const path = body?.path ?? ''
  const environment = body?.environment === 'live' ? 'live' : 'practice'
  const method = (body?.method ?? 'GET').toUpperCase()

  if (!ALLOWED_VENUES.includes(venueId)) {
    throw createError({ statusCode: 400, statusMessage: `Unknown LMAX venue ${venueId}` })
  }
  if (!clientKeyId || !secret) {
    throw createError({ statusCode: 400, statusMessage: 'Missing LMAX API key or secret' })
  }
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  // Only the authenticated account endpoints are reachable through the proxy.
  if (!path.startsWith('/v1/account/') || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid LMAX path' })
  }

  try {
    return await lmaxServerRequest({
      venueId,
      environment,
      clientKeyId,
      secret,
      method: method as 'GET' | 'POST' | 'PUT',
      path,
      query: body?.query,
      body: body?.body
    })
  } catch (err: unknown) {
    const e = err as {
      statusCode?: number
      status?: number
      data?: { message?: string; error?: string }
      message?: string
    }
    const statusCode = e.statusCode || e.status || 502
    const statusMessage = e.data?.message || e.data?.error || e.message || 'LMAX request failed'
    throw createError({ statusCode, statusMessage })
  }
})
