// Robinhood Crypto API proxy — the OFFICIAL crypto trading API only
// (docs.robinhood.com/crypto/trading), never the unofficial equities API.
// Every request is signed with the user's Ed25519 private key over
// `api_key + timestamp + path + method + body` (see server/utils/robinhood.ts);
// that raw key must never sit in browser-reachable JS, so signing happens
// exclusively here. The key transits this route but is never persisted.
//
// Two byte-exactness rules shape this route:
//   - The signed `path` INCLUDES the query string, so the URL is assembled
//     once and that exact string is signed.
//   - The signed `body` must byte-match the transmitted body, so POST bodies
//     are JSON.stringify'd once here and sent verbatim as a string.
//
// Robinhood errors are text/plain one-liners ("Timestamp is invalid.",
// verified by probe) with proper 4xx statuses — proxyErrorResponse forwards
// them as-is.

import { robinhoodAuthMessage, robinhoodSign, ROBINHOOD_HOST } from '../../utils/robinhood'
import { proxyErrorResponse } from '../../utils/proxyError'

interface RobinhoodProxyBody {
  /** Robinhood API key from the crypto API portal. */
  apiKey?: string
  /** Base64 Ed25519 private key seed (stored as meta.secret). */
  secret?: string
  path?: string
  /** Query values; arrays repeat the key (best_bid_ask takes many `symbol`s). */
  query?: Record<string, string | number | (string | number)[]>
  method?: string
  body?: unknown
}

const ALLOWED_METHODS = ['GET', 'POST']
const ALLOWED_PREFIX = '/api/v1/crypto/'

export default defineEventHandler(async (event) => {
  const body = await readBody<RobinhoodProxyBody>(event)
  const apiKey = body?.apiKey?.trim()
  const secret = body?.secret?.trim()
  const path = body?.path ?? ''
  const method = (body?.method ?? 'GET').toUpperCase()

  if (!apiKey || !secret) {
    throw createError({ statusCode: 400, statusMessage: 'Missing Robinhood API key or private key' })
  }
  if (!ALLOWED_METHODS.includes(method)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported method ${method}` })
  }
  if (!path.startsWith(ALLOWED_PREFIX) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Robinhood path' })
  }

  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(body?.query ?? {})) {
    for (const item of Array.isArray(v) ? v : [v]) qs.append(k, String(item))
  }
  const pathWithQuery = `${path}${qs.toString() ? `?${qs}` : ''}`
  const bodyText = method === 'GET' ? '' : JSON.stringify(body?.body ?? {})

  const timestamp = String(Math.floor(Date.now() / 1000)) // unix SECONDS, ±30s window
  let signature: string
  try {
    signature = robinhoodSign(secret, robinhoodAuthMessage(apiKey, timestamp, pathWithQuery, method, bodyText))
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: (err as Error).message || 'Invalid Robinhood private key' })
  }

  try {
    return await $fetch<unknown>(`${ROBINHOOD_HOST}${pathWithQuery}`, {
      method: method as 'GET' | 'POST',
      headers: {
        'x-api-key': apiKey,
        'x-timestamp': timestamp,
        'x-signature': signature,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: method === 'GET' ? undefined : bodyText
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'Robinhood'))
  }
})
