// Deribit JSON-RPC proxy — signed calls plus the ONE public method that CORS
// blocks.
//
// Most of Deribit's REST is CORS-friendly (it echoes our origin and whitelists
// Authorization), which is why the chart WEBSOCKET and other public reads happen
// straight from the browser. But `public/get_tradingview_chart_data` — the candle
// HISTORY endpoint — answers 200 with NO `Access-Control-Allow-Origin` at all
// (re-probed 2026-07-29 against localhost and the deployed origin; sibling
// `public/get_time` reflects the origin fine). A browser therefore receives the
// response and refuses to let JS read it, so chart history silently failed in the
// real app while working in any non-browser test. That one method is allowed
// through this route WITHOUT credentials; everything else still requires them.
//
// The AUTHENTICATED calls (account / positions / orders) come here for a
// different reason:
// Deribit auth is OAuth2 client-credentials, so the long-lived client secret is
// exchanged for a short-lived bearer token. Doing that exchange server-side keeps
// the secret from being held in the browser to mint tokens on every call. The
// secret transits this route but is never persisted.
//
// Flow per request: (1) POST public/auth { grant_type: client_credentials } to
// mint an access token, (2) call the requested private/* method with
// `Authorization: Bearer <token>`. Deribit returns HTTP 400 with a JSON-RPC error
// body on failure, so we unwrap `error` from both the throw and the success paths.

interface DeribitProxyBody {
  /** Deribit API client id (stored as the connection's apiKey). */
  apiKey?: string
  /** Deribit API client secret (stored as meta.secret). */
  secret?: string
  environment?: 'practice' | 'live'
  /** A private JSON-RPC method, e.g. 'private/get_account_summary'. */
  method?: string
  params?: Record<string, unknown>
}

// test.deribit.com mirrors www.deribit.com (same /api/v2 paths); separate keys.
const BASE: Record<'practice' | 'live', string> = {
  practice: 'https://test.deribit.com',
  live: 'https://www.deribit.com'
}

/** Public methods this route relays WITHOUT credentials, because the browser
 *  cannot read them itself (no CORS header on the response). Deliberately a
 *  one-entry allow-list, not a `public/` prefix: every other public method is
 *  readable browser-direct and must stay that way. */
export const DERIBIT_PUBLIC_METHODS = new Set(['public/get_tradingview_chart_data'])

/** A Deribit JSON-RPC envelope (success carries `result`, failure `error`). */
interface DeribitEnvelope {
  result?: unknown
  error?: { code?: number; message?: string; data?: { reason?: string; param?: string } }
}

/** Human-readable message from a Deribit JSON-RPC error object. */
function deribitErrorMessage(err: DeribitEnvelope['error']): string {
  if (!err) return 'Deribit request failed'
  const reason = err.data?.reason
  return reason && reason !== err.message ? `${err.message} (${reason})` : err.message || 'Deribit request failed'
}

/** Surface a thrown $fetch error as an H3 error. Deribit replies HTTP 400 with the
 *  JSON-RPC error envelope in the body, so prefer that message; fall back to the
 *  network-level one. Typed `never` so callers can treat it as terminal. */
function rethrowDeribit(err: unknown): never {
  const e = err as { statusCode?: number; status?: number; data?: DeribitEnvelope; message?: string }
  const rpc = e.data?.error
  const statusCode = e.statusCode || e.status || 502
  const statusMessage = rpc ? deribitErrorMessage(rpc) : e.message || 'Deribit request failed'
  throw createError({ statusCode, statusMessage })
}

/** POST a JSON-RPC call to Deribit and return its parsed envelope. */
function deribitCall(base: string, method: string, params: Record<string, unknown>, token?: string) {
  return $fetch<unknown>(`${base}/api/v2/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: { jsonrpc: '2.0', id: 1, method, params }
  }) as Promise<DeribitEnvelope>
}

export default defineEventHandler(async (event) => {
  const body = await readBody<DeribitProxyBody>(event)
  const clientId = body?.apiKey?.trim()
  const clientSecret = body?.secret?.trim()
  const environment = body?.environment === 'live' ? 'live' : 'practice'
  const method = body?.method ?? ''

  const base = BASE[environment]

  if (method.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Deribit method' })
  }

  // Keyless passthrough for the CORS-blocked candle-history method (see header).
  // No credentials are read, minted, or forwarded on this branch.
  if (DERIBIT_PUBLIC_METHODS.has(method)) {
    let pub: DeribitEnvelope
    try {
      pub = await deribitCall(base, method, body?.params ?? {})
    } catch (err) {
      rethrowDeribit(err)
    }
    if (pub.error) throw createError({ statusCode: 400, statusMessage: deribitErrorMessage(pub.error) })
    return pub.result
  }

  if (!clientId || !clientSecret) {
    throw createError({ statusCode: 400, statusMessage: 'Missing Deribit client id or secret' })
  }
  // Everything else must be a SIGNED call — the guard blocks arbitrary upstreams.
  if (!method.startsWith('private/')) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Deribit method' })
  }

  // 1) Mint a short-lived bearer token from the client credentials.
  let auth: DeribitEnvelope
  try {
    auth = await deribitCall(base, 'public/auth', {
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret
    })
  } catch (err) {
    rethrowDeribit(err)
  }
  if (auth.error) throw createError({ statusCode: 401, statusMessage: deribitErrorMessage(auth.error) })
  const token = (auth.result as { access_token?: string } | undefined)?.access_token
  if (!token) throw createError({ statusCode: 401, statusMessage: 'Deribit did not return an access token' })

  // 2) Call the requested private method with the bearer token.
  let res: DeribitEnvelope
  try {
    res = await deribitCall(base, method, body?.params ?? {}, token)
  } catch (err) {
    rethrowDeribit(err)
  }
  if (res.error) throw createError({ statusCode: 400, statusMessage: deribitErrorMessage(res.error) })
  return res.result
})
