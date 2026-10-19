// FXCM REST proxy. FXCM's REST API is unusual: every HTTP call must carry an
// `Authorization: Bearer <socket_id><token>` header, where the socket_id is the
// session id handed out by a socket.io (engine.io) handshake. FXCM also serves no
// CORS that whitelists Authorization for our origin, so the browser cannot call it
// directly — the client forwards requests here with the user's own access token.
// The token transits this route but is never persisted server-side.
//
// For each request we run the engine.io polling handshake to mint a fresh
// socket_id, then make the actual REST call within the session's ping window. This
// keeps the proxy stateless (no long-lived sockets) while satisfying FXCM's auth.

interface FxcmProxyBody {
  apiKey?: string
  environment?: 'practice' | 'live'
  path?: string
  /** Query/body params; arrays are repeated (e.g. models=Account&models=Offer). */
  params?: Record<string, string | number | (string | number)[]>
  method?: string
}

const ALLOWED_METHODS = ['GET', 'POST']

const BASE: Record<string, string> = {
  practice: 'https://api-demo.fxcm.com',
  live: 'https://api.fxcm.com'
}

// Only the endpoints the adapter actually uses are reachable through the proxy.
const ALLOWED_PREFIXES = ['/trading/', '/candles/']

/** Append every param to the search string, repeating array values as FXCM expects. */
function buildParams(params: FxcmProxyBody['params']): URLSearchParams {
  const usp = new URLSearchParams()
  for (const [k, v] of Object.entries(params ?? {})) {
    if (Array.isArray(v)) for (const item of v) usp.append(k, String(item))
    else usp.set(k, String(v))
  }
  return usp
}

/** Run the engine.io polling handshake and pull the session id out of the reply.
 *  The body looks like `96:0{"sid":"…","upgrades":[…],…}` (EIO=3) — we just scrape
 *  the sid, which is immediately usable as the socket_id in the bearer header. */
async function fxcmSocketId(base: string, token: string): Promise<string> {
  const url = `${base}/socket.io/?EIO=3&transport=polling&access_token=${encodeURIComponent(token)}`
  const text = (await $fetch<unknown>(url, {
    headers: { 'User-Agent': 'request', Accept: '*/*' },
    responseType: 'text'
  })) as string
  const m = String(text).match(/"sid"\s*:\s*"([^"]+)"/)
  if (!m) throw createError({ statusCode: 401, statusMessage: 'FXCM rejected the access token' })
  return m[1]!
}

export default defineEventHandler(async (event) => {
  const body = await readBody<FxcmProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''
  const environment = body?.environment === 'live' ? 'live' : 'practice'
  const method = (body?.method ?? 'GET').toUpperCase()

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: 'Missing FXCM access token' })
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid FXCM path' })
  }

  const base = BASE[environment]!
  const usp = buildParams(body?.params)

  try {
    const socketId = await fxcmSocketId(base, apiKey)
    const qs = usp.toString()
    const url = `${base}${path}${method === 'GET' && qs ? `?${qs}` : ''}`
    // Explicit <unknown>: with the response left to inference, Nitro's typed $fetch
    // matches the url against every route in the app and overflows the checker's stack.
    return await $fetch<unknown>(url, {
      method: method as 'GET' | 'POST',
      headers: {
        'User-Agent': 'request',
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Bearer ${socketId}${apiKey}`
      },
      body: method === 'GET' ? undefined : qs
    })
  } catch (err: unknown) {
    const e = err as {
      statusCode?: number
      status?: number
      data?: { error?: string; errorMessage?: string; response?: { error?: string } }
      message?: string
    }
    const statusCode = e.statusCode || e.status || 502
    const statusMessage =
      e.data?.response?.error || e.data?.error || e.data?.errorMessage || e.message || 'FXCM request failed'
    throw createError({ statusCode, statusMessage })
  }
})
