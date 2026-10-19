// Spotify Web API proxy. Spotify auth is OAuth2 client-credentials: the Client ID
// + Client Secret transit this route in the request body (never persisted) and are
// exchanged server-side for a short-lived bearer token, which is then used for one
// read-only GET. Doing the exchange here keeps the long-lived secret off the wire
// to the browser. Only the read endpoints the adapter uses are reachable
// (an allow-list of path prefixes).

import { proxyErrorResponse } from '../../utils/proxyError'

interface SpotifyProxyBody {
  clientId?: string
  clientSecret?: string
  path?: string
  params?: Record<string, string | number | boolean>
}

const TOKEN_URL = 'https://accounts.spotify.com/api/token'
const BASE_URL = 'https://api.spotify.com/v1'

// Read-only catalog endpoints the adapter uses (search, new releases, and lookups).
const ALLOWED_PREFIXES = ['/search', '/browse/new-releases', '/artists/', '/albums/', '/tracks/', '/playlists/']

interface TokenResponse {
  access_token?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<SpotifyProxyBody>(event)
  const clientId = body?.clientId?.trim()
  const clientSecret = body?.clientSecret?.trim()
  const path = body?.path ?? ''

  if (!clientId || !clientSecret) {
    throw createError({ statusCode: 400, statusMessage: 'Missing Spotify Client ID or Secret' })
  }
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Spotify path' })
  }

  try {
    // 1) Exchange Client ID + Secret for a short-lived app token.
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64')
    const token = (await $fetch<unknown>(TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: 'grant_type=client_credentials'
    })) as TokenResponse
    if (!token?.access_token) throw createError({ statusCode: 401, statusMessage: 'Spotify authentication failed' })

    // 2) Read-only GET against the catalog with the bearer token.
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
    throw createError(proxyErrorResponse(err, 'Spotify'))
  }
})
