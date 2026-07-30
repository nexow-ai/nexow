// tastytrade Open API proxy. tastytrade authenticates with a SESSION minted
// from the user's real login + password (POST /sessions → 24h session token in
// the Authorization header). The password must never sit in browser JS to mint
// sessions, so the mint happens exclusively here — server/utils/tastytrade.ts
// mints + caches the session (keyed by a credential hash) and the token is
// NEVER returned to the browser. Credentials transit this route but are never
// persisted. Environments: live api.tastyworks.com, certification (demo)
// api.cert.tastyworks.com — separate registrations, separate credentials.

import { tastytradeServerRequest } from '../../utils/tastytrade'
import { proxyErrorResponse } from '../../utils/proxyError'

interface TastytradeProxyBody {
  /** tastytrade username/email — the connection's apiKey slot. */
  apiKey?: string
  /** tastytrade password (stored as meta.secret). */
  secret?: string
  environment?: 'practice' | 'live'
  path?: string
  query?: Record<string, string | number>
  method?: string
  body?: unknown
}

const ALLOWED_METHODS = ['GET', 'POST', 'DELETE']
// Account discovery + per-account balances/positions/orders only; the session
// endpoint itself is minted internally and not reachable through the proxy.
const ALLOWED_PREFIXES = ['/customers/me', '/accounts/']

export default defineEventHandler(async (event) => {
  const body = await readBody<TastytradeProxyBody>(event)
  const login = body?.apiKey?.trim()
  const password = body?.secret ?? ''
  const environment = body?.environment === 'live' ? 'live' : 'practice'
  const path = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()

  if (!login || !password) {
    throw createError({ statusCode: 400, statusMessage: 'Missing tastytrade username or password' })
  }
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid tastytrade path' })
  }

  try {
    return await tastytradeServerRequest({
      environment,
      login,
      password,
      method: method as 'GET' | 'POST' | 'DELETE',
      path,
      query: body?.query,
      body: body?.body
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'tastytrade'))
  }
})
