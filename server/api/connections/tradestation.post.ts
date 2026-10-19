// TradeStation v3 REST proxy. TradeStation's API IS CORS-friendly, but its auth is
// OAuth2: a long-lived refresh token (+ client id/secret) is exchanged for a
// short-lived (20-minute) access token. We do that exchange SERVER-SIDE so the
// refresh token and client secret are never held in the browser to mint tokens on
// every call (see DIRECT_BLOCKED_VENUES). The credentials transit this route but
// are never persisted.
//
// Flow per request: (1) POST signin.tradestation.com/oauth/token
// { grant_type: refresh_token } to mint an access token, (2) call the requested
// /v3/* path with `Authorization: Bearer <token>`. Supports GET reads (bars,
// balances, positions) and write methods (order execution).

interface TradeStationProxyBody {
  /** OAuth client id (the connection's apiKey). */
  apiKey?: string
  /** OAuth client secret (stored as meta.secret). */
  secret?: string
  /** Long-lived OAuth refresh token (stored as meta.refreshToken). */
  refreshToken?: string
  environment?: 'practice' | 'live'
  path?: string
  query?: Record<string, string | number>
  method?: string
  body?: unknown
}

const ALLOWED_METHODS = ['GET', 'POST', 'PUT', 'DELETE']
const TOKEN_URL = 'https://signin.tradestation.com/oauth/token'

// The simulator (paper) host mirrors live on the same /v3 paths; separate creds.
const BASE: Record<'practice' | 'live', string> = {
  practice: 'https://sim-api.tradestation.com',
  live: 'https://api.tradestation.com'
}

/** Surface a thrown $fetch error as an H3 error. TradeStation REST returns a JSON
 *  body with `Message`; the OAuth endpoint returns `error` / `error_description`.
 *  Typed `never` so callers treat it as terminal. */
function rethrowTradeStation(err: unknown, fallback: string): never {
  const e = err as {
    statusCode?: number
    status?: number
    data?: { Message?: string; error_description?: string; error?: string }
    message?: string
  }
  const statusCode = e.statusCode || e.status || 502
  const statusMessage = e.data?.Message || e.data?.error_description || e.data?.error || e.message || fallback
  throw createError({ statusCode, statusMessage })
}

export default defineEventHandler(async (event) => {
  const body = await readBody<TradeStationProxyBody>(event)
  const clientId = body?.apiKey?.trim()
  const clientSecret = body?.secret?.trim()
  const refreshToken = body?.refreshToken?.trim()
  const environment = body?.environment === 'live' ? 'live' : 'practice'
  const path = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()

  if (!clientId || !clientSecret || !refreshToken) {
    throw createError({ statusCode: 400, statusMessage: 'Missing TradeStation credentials' })
  }
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  if (!path.startsWith('/v3/') || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid TradeStation path' })
  }

  // 1) Mint a short-lived access token from the refresh token.
  let token: string | undefined
  try {
    const auth = await $fetch<{ access_token?: string }>(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken
      }).toString()
    })
    token = auth?.access_token
  } catch (err) {
    rethrowTradeStation(err, 'TradeStation token request failed')
  }
  if (!token) throw createError({ statusCode: 401, statusMessage: 'TradeStation did not return an access token' })

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) qs.set(k, String(v))
  const url = `${BASE[environment]}${path}${qs.toString() ? `?${qs}` : ''}`

  // 2) Call the requested v3 endpoint with the bearer token.
  try {
    return await $fetch<unknown>(url, {
      method: method as 'GET' | 'POST' | 'PUT' | 'DELETE',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : (body?.body ?? {})
    })
  } catch (err) {
    rethrowTradeStation(err, 'TradeStation request failed')
  }
})
