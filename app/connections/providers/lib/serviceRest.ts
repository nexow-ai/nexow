// Client half of the keyed monitoring/analytics venues (Grafana, Prometheus,
// Datadog, Sentry, PagerDuty, PostHog, Amplitude, Metabase). Like
// ./venueRest's venues they have no candles: widgets read them through
// ctx.data.venueGet, routed to POST /api/connections/services (body.service = id), where
// server/utils/serviceRest.ts attaches the credential and enforces the
// read-only allow-list. The difference from venueRest is that these send the
// connection's region / instance URL / second key along with the key.

import type { Candle, DataParams, VenueRestParams } from '~/connections/contract'
import type { MarketProvider, ProviderConnection, ValidateResult } from './types'

export interface ServiceRestProviderOpts {
  id: string
  name: string
  description: string
  /** A cheap authenticated read proving the connection works. */
  ping: { path: string; params?: Record<string, string | number> }
  /** Throw a readable Error when the ping answered 200 but is not usable. */
  checkPingResponse?: (data: unknown) => void
  /** Applied to EVERY read (ping included): for APIs that report errors in a
   *  200 body, such as Slack's { ok: false, error }. */
  checkResponse?: (data: unknown) => void
}

function notRestData(name: string, id: string): string {
  return `${name} has no candle data — use ctx.data.venueGet({ provider: '${id}', path, params }) instead of ctx.data.history()/subscribe().`
}

/** The proxy body for one call: key plus the connection's region/URL/secret. */
export function serviceRestBody(
  apiKey: string,
  meta: Record<string, string> | undefined,
  path: string,
  params?: Record<string, string | number>
): Record<string, unknown> {
  return {
    apiKey: (apiKey || '').trim(),
    secret: (meta?.secret || '').trim() || undefined,
    baseUrl: (meta?.baseUrl || '').trim() || undefined,
    region: (meta?.region || '').trim() || undefined,
    tenant: (meta?.tenantId || '').trim() || undefined,
    refreshToken: (meta?.refreshToken || '').trim() || undefined,
    issuer: (meta?.issuer || '').trim() || undefined,
    account: (meta?.account || '').trim() || undefined,
    path,
    params
  }
}

async function callProxy(id: string, body: Record<string, unknown>): Promise<unknown> {
  return $fetch<unknown>('/api/connections/services', { method: 'POST', body: { ...body, service: id } })
}

/** One read through the services proxy with a connection's credentials, for
 *  adapters that build account/positions on top of these REST reads. */
export function callService(
  id: string,
  apiKey: string,
  meta: Record<string, string> | undefined,
  path: string,
  params?: Record<string, string | number>
): Promise<unknown> {
  return callProxy(id, serviceRestBody(apiKey, meta, path, params))
}

export function serviceRestProvider(opts: ServiceRestProviderOpts): MarketProvider {
  return {
    id: opts.id,
    name: opts.name,
    description: opts.description,
    requiresKey: true,
    fields: [],
    scopes: ['data'],
    multiAccount: false,
    async validate({ apiKey, meta }): Promise<ValidateResult> {
      const res = await callProxy(opts.id, serviceRestBody(apiKey, meta, opts.ping.path, opts.ping.params))
      opts.checkResponse?.(res)
      opts.checkPingResponse?.(res)
      return {}
    },
    fetchHistory: (_params: DataParams): Promise<Candle[]> => {
      throw new Error(notRestData(opts.name, opts.id))
    },
    subscribe: (_params, _conn, _cb, onError) => {
      onError?.(notRestData(opts.name, opts.id))
      return () => {}
    },
    async restGet(params: VenueRestParams, conn: ProviderConnection | null): Promise<unknown> {
      if (!conn) throw new Error(`Connect ${opts.name} to use this data`)
      const path = (params.path || '').trim()
      if (!path.startsWith('/') || path.includes('..')) {
        throw new Error(`Invalid ${opts.name} path '${path}' — pass an absolute REST path`)
      }
      const query: Record<string, string | number> = {}
      for (const [k, v] of Object.entries(params.params ?? {})) {
        if (typeof v === 'string' || typeof v === 'number') query[k] = v
        else if (typeof v === 'boolean') query[k] = String(v)
      }
      const res = await callProxy(opts.id, serviceRestBody(conn.apiKey, conn.meta, path, query))
      opts.checkResponse?.(res)
      return res
    }
  }
}
