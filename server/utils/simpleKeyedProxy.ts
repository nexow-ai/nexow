// Shared handler for "one venue, one fixed host, key injected server-side,
// GET-only, JSON passthrough" proxies (FRED, NASA, Guardian, Data.gov,
// OpenAQ). This is the same shape as the Trading Economics / Intrinio proxies
// (see server/api/connections/trading-economics.post.ts) — factored out
// because five near-identical hand-copies is exactly where a typo in one
// venue's allow-list or auth param slips through unnoticed. Anything with
// its own quirks (rate-gating/retries like Massive, a `function` enum
// allow-list like Alpha Vantage) stays a bespoke file; this is only for the
// plain case.
//
// Like every other connector proxy, the real security boundary is HOST +
// METHOD: every request is a GET against the one venue host, using the
// caller's OWN key. `allowedPrefixes` gates typos and path probing, not
// privileges — see the same reasoning in massive.post.ts.

import { proxyErrorResponse } from './proxyError'

export interface SimpleKeyedProxyAuth {
  /** 'query': the key is appended as a query param (name = `key`). 'header':
   *  the key is sent as a request header (name = `key`) — the one thing a
   *  per-venue proxy can do that the generic keyless ctx.data.http() proxy
   *  cannot, since that one only forwards Accept/Accept-Language/User-Agent. */
  mode: 'query' | 'header'
  key: string
}

export interface SimpleKeyedProxyConfig {
  /** Venue name for error messages and proxy-error logging. */
  label: string
  baseUrl: string
  /** A request path must start with one of these, and must not contain `..`. */
  allowedPrefixes: string[]
  auth: SimpleKeyedProxyAuth
  /** Query params force-set on every request, e.g. FRED's `file_type: 'json'`
   *  (the default is XML) — always wins over anything the caller passed. */
  forcedParams?: Record<string, string>
}

export interface SimpleKeyedProxyBody {
  apiKey?: string
  path?: string
  params?: Record<string, string | number>
}

export async function handleSimpleKeyedProxy(body: SimpleKeyedProxyBody, cfg: SimpleKeyedProxyConfig): Promise<unknown> {
  const apiKey = body?.apiKey?.trim()
  const path = body?.path ?? ''

  if (!apiKey) throw createError({ statusCode: 400, statusMessage: `Missing ${cfg.label} API key` })
  if (!cfg.allowedPrefixes.some((p) => path.startsWith(p)) || path.includes('..')) {
    throw createError({ statusCode: 400, statusMessage: `Invalid ${cfg.label} path` })
  }

  // Strip any caller-supplied copy of the auth query param / forced params so
  // the trusted server-held values always win — mirrors massive.post.ts /
  // trading-economics.post.ts stripping a caller-supplied `apiKey`/`c`.
  const qs = new URLSearchParams()
  const reservedKeys = new Set(Object.keys(cfg.forcedParams ?? {}))
  if (cfg.auth.mode === 'query') reservedKeys.add(cfg.auth.key)
  for (const [k, v] of Object.entries(body?.params ?? {})) {
    if (reservedKeys.has(k)) continue
    qs.set(k, String(v))
  }
  for (const [k, v] of Object.entries(cfg.forcedParams ?? {})) qs.set(k, v)

  const headers: Record<string, string> = { 'User-Agent': 'Nexow/1.0', Accept: 'application/json' }
  if (cfg.auth.mode === 'query') {
    qs.set(cfg.auth.key, apiKey)
  } else {
    headers[cfg.auth.key] = apiKey
  }

  const queryString = qs.toString()
  const url = `${cfg.baseUrl}${path}${queryString ? `?${queryString}` : ''}`

  try {
    // Timeout mirrors openHttp's 10s: FRED/Data.gov are prone to hanging, and a
    // proxy with no deadline occupies the Worker for as long as the platform allows.
    return await $fetch<unknown>(url, { method: 'GET', headers, timeout: 10_000 })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, cfg.label))
  }
}
