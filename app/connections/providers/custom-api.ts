// Custom API — a generic "bring your own REST API" connector. Every other venue in
// this registry talks to a HOST FIXED IN CODE (a hardcoded BASE_URL); this one's
// host is USER-CONFIGURED (the connection's own `meta.baseUrl`), so a widget can
// pull data from ANY REST API, not just the curated catalog. A SERVICE connector,
// not a market feed — read from it with ctx.data.customApi({ path, params }), not
// history()/subscribe().
//
// The generated widget's code never chooses the host, headers, or auth type — only
// the human filled in the connect form does that, once. Generated code only ever
// supplies `path`/`params`, exactly like ctx.data.venueGet(). That's what keeps
// this from being "attacker-authored code injects arbitrary headers": the
// header/auth SHAPE is human-configured and trusted; only the path is code-supplied,
// and the server route (server/api/connections/custom-api.post.ts) pins it under
// the connection's configured base URL and revalidates the resolved URL as an SSRF
// boundary on every request — the one thing no other venue proxy needs, since every
// other proxy's upstream host is fixed in code, not chosen by the connection owner.
//
// GET-only in v1: a generic POST-to-arbitrary-endpoint is a materially bigger
// primitive (an outbound webhook/relay) and is explicit future scope, not this.

import type { Candle, CustomApiParams, DataParams, HttpResult } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'

export type CustomApiAuthType = 'none' | 'header' | 'bearer' | 'query'

interface CustomApiAuth {
  baseUrl: string
  authType: CustomApiAuthType
  authHeaderName: string
  authQueryParam: string
  apiKey: string
}

function authFromConn(conn: ProviderConnection | null): CustomApiAuth {
  const rawType = conn?.meta?.authType ?? 'none'
  const authType: CustomApiAuthType =
    rawType === 'header' || rawType === 'bearer' || rawType === 'query' ? rawType : 'none'
  return {
    baseUrl: conn?.meta?.baseUrl ?? '',
    authType,
    authHeaderName: conn?.meta?.authHeaderName ?? '',
    authQueryParam: conn?.meta?.authQueryParam ?? '',
    apiKey: conn?.apiKey ?? ''
  }
}

const NOT_A_FEED =
  'This is a custom API connection — read from it with ctx.data.customApi({ provider: "custom_api", path, params }), not history()/subscribe().'

export const customApi: MarketProvider = {
  id: 'custom_api',
  name: 'Custom API',
  description:
    'Bring your own REST API: point at any base URL, optionally with a header/bearer/query API key, and read from it in widgets with ctx.data.customApi({ path, params }). GET-only.',
  // A connection is required even when the key itself is blank (authType 'none') —
  // the base URL has to be configured somewhere before this venue does anything.
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  // Connecting the SAME custom API twice (a staging + prod key, say) already works
  // the way every venue supports multiple connections — separate Connection rows,
  // distinguished by label. `multiAccount` is a narrower, different thing (one key
  // auto-discovering several sub-accounts, e.g. OANDA); doesn't apply here.
  multiAccount: false,
  async validate({ meta }) {
    const baseUrl = (meta.baseUrl ?? '').trim()
    let url: URL
    try {
      url = new URL(baseUrl)
    } catch {
      throw new Error('Enter a valid base URL, e.g. https://api.example.com')
    }
    if (url.protocol !== 'https:') throw new Error('The base URL must be https')
    // The authoritative SSRF/own-origin boundary lives server-side (re-checked on
    // every request, not just here) — this is a fast, readable failure only.
    return { accounts: [] }
  },
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(NOT_A_FEED)
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(NOT_A_FEED)
    return () => {}
  },
  async restCustomApi(params: CustomApiParams, conn): Promise<HttpResult> {
    if (!conn) throw new Error('Connect a custom API to use this data')
    const auth = authFromConn(conn)
    if (!auth.baseUrl) throw new Error('This custom API connection has no base URL configured')
    const path = (params.path || '').trim()
    // Light client-side shape check for a fast, readable failure; the authoritative
    // GET-only + base-URL-prefix boundary lives in the proxy (server route).
    if (!path.startsWith('/') || path.includes('..')) {
      throw new Error(`Invalid path '${path}' — pass a path like /v1/items, relative to the connection's base URL`)
    }
    const query: Record<string, string> = {}
    for (const [k, v] of Object.entries(params.params ?? {})) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') query[k] = String(v)
    }
    return (await $fetch<unknown>('/api/connections/custom-api', {
      method: 'POST',
      body: {
        baseUrl: auth.baseUrl,
        authType: auth.authType,
        authHeaderName: auth.authHeaderName,
        authQueryParam: auth.authQueryParam,
        apiKey: auth.apiKey,
        path,
        params: query
      }
    })) as HttpResult
  }
}
