// Charles Schwab Trader API proxy. Schwab auth is OAuth2: the connection's
// long-lived credentials (app key + app secret + 7-day refresh token) are
// exchanged for a 30-minute access token — SERVER-SIDE, via
// server/utils/schwab.ts, which caches the minted token (~25 min, keyed by a
// hash of the credentials) so the browser never holds secrets to mint tokens.
// That is exactly TradeStation's posture, so Schwab is proxy-only too. The
// credentials transit this route but are never persisted.
//
// Flow per request: (1) mint/reuse an access token from the refresh token,
// (2) call the requested /marketdata/v1/* or /trader/v1/* path with
// `Authorization: Bearer <token>`, retrying once on 401 with a fresh token.
//
// One Schwab quirk: a successful order POST returns 201 with an EMPTY body and
// the new order's URL in the `Location` header. $fetch would swallow that, so
// this route uses $fetch.raw and, when the body is empty, returns
// `{ location }` so the adapter can extract the order id.

import { schwabAccessToken, SCHWAB_API_HOST } from '../../utils/schwab'
import { proxyErrorResponse } from '../../utils/proxyError'

interface SchwabProxyBody {
  /** Schwab app key (OAuth client id) — the connection's apiKey. */
  apiKey?: string
  /** Schwab app secret (stored as meta.secret). */
  secret?: string
  /** 7-day OAuth refresh token (stored as meta.refreshToken). */
  refreshToken?: string
  path?: string
  query?: Record<string, string | number>
  method?: string
  body?: unknown
}

const ALLOWED_METHODS = ['GET', 'POST', 'PUT', 'DELETE']
const ALLOWED_PREFIXES = ['/marketdata/v1/', '/trader/v1/']

function statusOf(err: unknown): number | undefined {
  const e = err as { status?: number; statusCode?: number; response?: { status?: number } }
  return e.status ?? e.statusCode ?? e.response?.status
}

export default defineEventHandler(async (event) => {
  const body = await readBody<SchwabProxyBody>(event)
  const appKey = body?.apiKey?.trim()
  const appSecret = body?.secret?.trim()
  const refreshToken = body?.refreshToken?.trim()
  const path = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()

  if (!appKey || !appSecret || !refreshToken) {
    throw createError({ statusCode: 400, statusMessage: 'Missing Schwab app key, app secret or refresh token' })
  }
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  if (!ALLOWED_PREFIXES.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Schwab path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) qs.set(k, String(v))
  const url = `${SCHWAB_API_HOST}${path}${qs.toString() ? `?${qs}` : ''}`

  const call = async (token: string) => {
    const res = await $fetch.raw(url, {
      method: method as 'GET' | 'POST' | 'PUT' | 'DELETE',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: method === 'GET' ? undefined : (body?.body ?? {})
    })
    // Order placement answers 201 + empty body + Location: .../orders/{id}.
    if (res._data === undefined || res._data === null || res._data === '') {
      const location = res.headers.get('location')
      return location ? { location } : {}
    }
    return res._data
  }

  try {
    let token = await schwabAccessToken({ appKey, appSecret, refreshToken })
    try {
      return await call(token)
    } catch (err) {
      // A cached token can outlive a revocation — mint fresh once and retry.
      if (statusOf(err) === 401) {
        token = await schwabAccessToken({ appKey, appSecret, refreshToken, force: true })
        return await call(token)
      }
      throw err
    }
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'Schwab'))
  }
})
