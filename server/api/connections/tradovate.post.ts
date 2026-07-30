// Tradovate futures API proxy. Tradovate auth needs the FULL credential set —
// username, password, API key cid + secret — exchanged for an ~80-minute access
// token, plus a deviceId. All of that happens server-side in
// server/utils/tradovate.ts (token cached by credential hash; deviceId DERIVED
// deterministically from username+cid so every Nexow call counts as one stable
// "device" — see the util header). Credentials transit this route but are
// never persisted; the minted token is never returned to the browser.
//
// Hosts: demo demo.tradovateapi.com, live live.tradovateapi.com. Market data is
// NOT reachable here — Tradovate serves it only over the md.tradovateapi.com
// WebSocket (subscription entitlement required), which v1 does not wire.

import { tradovateServerRequest } from '../../utils/tradovate'
import { proxyErrorResponse } from '../../utils/proxyError'

interface TradovateProxyBody {
  /** Tradovate username — the connection's apiKey slot. */
  apiKey?: string
  /** Tradovate password (stored as meta.secret). */
  secret?: string
  /** API key CID (stored as meta.cid). */
  cid?: string
  /** API key secret (stored as meta.sec). */
  sec?: string
  /** Optional registered app id (stored as meta.appId). */
  appId?: string
  environment?: 'practice' | 'live'
  path?: string
  query?: Record<string, string | number>
  method?: string
  body?: unknown
}

const ALLOWED_METHODS = ['GET', 'POST']
// Accounts, balances, positions, contract lookups and order routing only; the
// auth endpoint is minted internally and not reachable through the proxy.
const ALLOWED_PREFIXES = [
  '/v1/account/',
  '/v1/cashBalance/',
  '/v1/position/',
  '/v1/contract/',
  '/v1/product/',
  '/v1/order/'
]

export default defineEventHandler(async (event) => {
  const body = await readBody<TradovateProxyBody>(event)
  const name = body?.apiKey?.trim()
  const password = body?.secret ?? ''
  const cid = body?.cid?.trim()
  const sec = body?.sec?.trim()
  const environment = body?.environment === 'live' ? 'live' : 'practice'
  const path = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()

  if (!name || !password) {
    throw createError({ statusCode: 400, statusMessage: 'Missing Tradovate username or password' })
  }
  if (!cid || !sec) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Missing Tradovate API key CID or secret (create one under Tradovate → API Access)'
    })
  }
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Tradovate path' })
  }

  try {
    return await tradovateServerRequest({
      environment,
      name,
      password,
      cid,
      sec,
      appId: body?.appId?.trim() || undefined,
      method: method as 'GET' | 'POST',
      path,
      query: body?.query,
      body: body?.body
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'Tradovate'))
  }
})
