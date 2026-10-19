// Strava API v3 proxy. Strava auth is OAuth2 with a long-lived refresh token: the
// Client ID + Client Secret + Refresh Token transit this route in the request body
// (never persisted) and are exchanged server-side for a short-lived bearer token,
// which is then used for one read-only GET. Doing the exchange here keeps the
// long-lived secrets off the wire to the browser. Only the read endpoints the
// adapter uses are reachable (an allow-list of path prefixes).

import { proxyErrorResponse } from '../../utils/proxyError'

interface StravaProxyBody {
  clientId?: string
  clientSecret?: string
  refreshToken?: string
  /** One-time authorization code from the guided connect flow (consent popup →
   *  /oauth/strava). When present the route exchanges it and returns
   *  { refreshToken } instead of reading data. */
  code?: string
  path?: string
  params?: Record<string, string | number | boolean>
}

const TOKEN_URL = 'https://www.strava.com/oauth/token'
const BASE_URL = 'https://www.strava.com/api/v3'

// Read-only endpoints the adapter uses (profile + activity feed and lookups).
const ALLOWED_PREFIXES = ['/athlete', '/activities', '/segments', '/clubs']

interface TokenResponse {
  access_token?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<StravaProxyBody>(event)
  const clientId = body?.clientId?.trim()
  const clientSecret = body?.clientSecret?.trim()
  const refreshToken = body?.refreshToken?.trim()
  const code = body?.code?.trim()
  const path = body?.path ?? ''

  if (!clientId || !clientSecret) {
    throw createError({ statusCode: 400, statusMessage: 'Missing Strava Client ID, Secret, or Refresh Token' })
  }

  // Guided connect flow: exchange the one-time consent code for the long-lived
  // refresh token and hand ONLY that back — the short-lived access token minted
  // alongside it is discarded (reads mint their own per call, below).
  if (code) {
    try {
      const form = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code
      })
      const token = (await $fetch<unknown>(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString()
      })) as { refresh_token?: string }
      if (!token?.refresh_token) {
        throw createError({ statusCode: 401, statusMessage: 'Strava authorization failed' })
      }
      return { refreshToken: token.refresh_token }
    } catch (err: unknown) {
      throw createError(proxyErrorResponse(err, 'Strava'))
    }
  }

  if (!refreshToken) {
    throw createError({ statusCode: 400, statusMessage: 'Missing Strava Client ID, Secret, or Refresh Token' })
  }
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Strava path' })
  }

  try {
    // 1) Exchange the refresh token for a short-lived access token.
    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken
    })
    const token = (await $fetch<unknown>(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString()
    })) as TokenResponse
    if (!token?.access_token) throw createError({ statusCode: 401, statusMessage: 'Strava authentication failed' })

    // 2) Read-only GET with the bearer token.
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(body?.params ?? {})) qs.set(k, String(v))
    const url = `${BASE_URL}${path}${qs.toString() ? `?${qs}` : ''}`
    return await $fetch<unknown>(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token.access_token}`,
        'User-Agent': 'Nexow/1.0',
        Accept: 'application/json'
      }
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'Strava'))
  }
})
