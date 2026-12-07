// TopstepX (ProjectX Gateway API) proxy. The platform username + API key transit
// this route in the body, are exchanged server-side for a 24 h session token
// (server/utils/topstepx.ts, cached by credential hash) and are never persisted;
// the token never travels back to the browser.
//
// READ-ONLY by design: only the account / position / order / trade search
// endpoints are reachable. Order placement is deliberately not wired — this
// connector exists to watch prop-firm evaluation and funded accounts, and an
// automated order on a prop account can breach the firm's rules.

import { topstepxRequest } from '../../utils/topstepx'
import { proxyErrorResponse } from '../../utils/proxyError'

interface TopstepxProxyBody {
  /** Platform username — the connection's apiKey slot. */
  apiKey?: string
  /** API key from TopstepX → Settings → API (stored as meta.secret). */
  secret?: string
  path?: string
  body?: Record<string, unknown>
}

const ALLOWED_PATHS = new Set([
  '/api/Account/search',
  '/api/Position/searchOpen',
  '/api/Order/searchOpen',
  '/api/Trade/search'
])

export default defineEventHandler(async (event) => {
  const body = await readBody<TopstepxProxyBody>(event)
  const userName = body?.apiKey?.trim()
  const apiKey = body?.secret?.trim()
  const path = body?.path ?? ''

  if (!userName || !apiKey) {
    throw createError({ statusCode: 400, statusMessage: 'Missing TopstepX username or API key' })
  }
  if (!ALLOWED_PATHS.has(path)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid TopstepX path' })
  }
  const payload = body?.body && typeof body.body === 'object' && !Array.isArray(body.body) ? body.body : {}

  try {
    return await topstepxRequest({ userName, apiKey, path, body: payload })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'TopstepX'))
  }
})
