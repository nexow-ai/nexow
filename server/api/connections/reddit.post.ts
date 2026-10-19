// Reddit API proxy. Reddit auth is OAuth2 client-credentials: the Client ID +
// Secret of a Reddit app transit this route in the request body (never persisted)
// and are exchanged server-side for a short-lived app token, which is then used
// for one read-only GET against oauth.reddit.com. Doing the exchange here keeps
// the long-lived secret off the wire to the browser. Only the read endpoints the
// adapter uses are reachable (an allow-list of path prefixes).
//
// WHY KEYED AT ALL. The old public JSON listings (www.reddit.com/r/<sub>.json)
// are no longer usable: unauthenticated reads answer 403 for generic clients and
// the .rss fallback 429s after a handful of requests per IP — and our production
// egress is datacenter IPs, which Reddit blocks hardest. An app credential (free,
// from reddit.com/prefs/apps) is the only transport Reddit actually supports, and
// it also lifts the rate limit to 100 requests/minute.

import { proxyErrorResponse } from '../../utils/proxyError'

interface RedditProxyBody {
  clientId?: string
  clientSecret?: string
  path?: string
  params?: Record<string, string | number | boolean>
}

const TOKEN_URL = 'https://www.reddit.com/api/v1/access_token'
const BASE_URL = 'https://oauth.reddit.com'

/** Reddit requires a descriptive, unique User-Agent and throttles generic ones. */
const USER_AGENT = 'web:ai.nexow.app:v1.0 (by /u/nexow)'

// Read-only listing endpoints the adapter uses: a subreddit listing (/r/<sub>/hot)
// and site-wide search. Both are GETs; nothing here can mutate anything.
const ALLOWED_PREFIXES = ['/r/', '/search', '/user/']

interface TokenResponse {
  access_token?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<RedditProxyBody>(event)
  const clientId = body?.clientId?.trim()
  const clientSecret = body?.clientSecret?.trim()
  const path = body?.path ?? ''

  if (!clientId || !clientSecret) {
    throw createError({ statusCode: 400, statusMessage: 'Missing Reddit Client ID or Secret' })
  }
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Reddit path' })
  }

  try {
    // 1) Exchange Client ID + Secret for a short-lived app-only token.
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64')
    const token = (await $fetch<unknown>(TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT
      },
      body: 'grant_type=client_credentials'
    })) as TokenResponse
    if (!token?.access_token) throw createError({ statusCode: 401, statusMessage: 'Reddit authentication failed' })

    // 2) Read-only GET against the listing API with the bearer token.
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(body?.params ?? {})) qs.set(k, String(v))
    // raw_json=1 stops Reddit HTML-escaping &, < and > in JSON string fields.
    qs.set('raw_json', '1')
    const url = `${BASE_URL}${path}?${qs}`
    return await $fetch<unknown>(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token.access_token}`,
        'User-Agent': USER_AGENT,
        Accept: 'application/json'
      }
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'Reddit'))
  }
})
