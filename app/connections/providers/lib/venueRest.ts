// Shared factory for keyed "REST-only" venues: no candle data of their own,
// just a fixed-host read API reachable via the restGet capability
// (ctx.data.venueGet on the widget side — see ./types.ts and
// docs/provider-capabilities.md). Counterpart to ./openData.ts, which is for
// the KEYLESS case where a widget calls the generic ctx.data.http() proxy
// directly; these venues need a credential attached server-side (some, like
// OpenAQ, need it as a header — something the generic keyless proxy cannot
// do at all, see server/utils/openHttp.ts's fixed ALLOWED_HEADERS), so each
// gets its own server/api/connections/<id>.post.ts built on
// server/utils/simpleKeyedProxy.ts.

import type { Candle, DataParams, VenueRestParams } from '~/connections/contract'
import type { MarketProvider, ProviderConnection, ValidateResult } from './types'

function notRestData(name: string): string {
  return `${name} has no candle data — use ctx.data.venueGet({ provider: '...', path, params }) against its documented REST endpoints instead of ctx.data.history()/subscribe().`
}

export interface VenueRestProviderOpts {
  id: string
  name: string
  description: string
  /** Nitro proxy route name: POST /api/connections/<proxyRoute>. */
  proxyRoute: string
  /** A cheap read used to prove the key works at connect time. */
  ping: { path: string; params?: Record<string, string | number> }
  /** Optional extra check on the ping response; throw a human-readable Error
   *  on failure. The proxy itself already throws on a transport-level auth
   *  failure (401/403) — this is for venues that answer 200 with an
   *  error/empty body instead (mirrors massiveCheckError's role for Massive). */
  checkPingResponse?: (data: unknown) => void
}

async function callProxy(proxyRoute: string, apiKey: string, path: string, params?: Record<string, string | number>): Promise<unknown> {
  return $fetch<unknown>(`/api/connections/${proxyRoute}`, {
    method: 'POST',
    body: { apiKey, path, params }
  })
}

/** Build a MarketProvider for a keyed, REST-only (no candles) venue. */
export function venueRestProvider(opts: VenueRestProviderOpts): MarketProvider {
  return {
    id: opts.id,
    name: opts.name,
    description: opts.description,
    requiresKey: true,
    fields: [],
    scopes: ['data'],
    multiAccount: false,
    async validate({ apiKey }): Promise<ValidateResult> {
      const key = apiKey?.trim()
      if (!key) throw new Error(`${opts.name} API key is required`)
      const res = await callProxy(opts.proxyRoute, key, opts.ping.path, opts.ping.params)
      opts.checkPingResponse?.(res)
      return {}
    },
    fetchHistory: (_params: DataParams): Promise<Candle[]> => {
      throw new Error(notRestData(opts.name))
    },
    subscribe: (_params, _conn, _cb, onError) => {
      onError?.(notRestData(opts.name))
      return () => {}
    },
    async restGet(params: VenueRestParams, conn: ProviderConnection | null): Promise<unknown> {
      if (!conn) throw new Error(`Connect ${opts.name} to use this data`)
      const path = (params.path || '').trim()
      // Cheap client-side shape check for a fast, readable failure; the
      // authoritative GET-only + allow-list boundary lives in the proxy
      // (server/utils/simpleKeyedProxy.ts), same split as Massive's restGet.
      if (!path.startsWith('/') || path.includes('..')) {
        throw new Error(`Invalid ${opts.name} path '${path}' — pass an absolute REST path`)
      }
      const query: Record<string, string | number> = {}
      for (const [k, v] of Object.entries(params.params ?? {})) {
        if (typeof v === 'string' || typeof v === 'number') query[k] = v
        else if (typeof v === 'boolean') query[k] = String(v)
      }
      return callProxy(opts.proxyRoute, conn.apiKey, path, query)
    }
  }
}
