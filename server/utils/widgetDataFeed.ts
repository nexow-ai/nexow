// Serving a published widget data feed: match, cache, lease, execute.
//
// This is the only place in the codebase where a credential is decrypted for a
// request the credential's owner did not make. Everything here exists to keep that
// narrow:
//
//   • The endpoint row is the contract. It names one method, one venue, one of the
//     owner's connections, a frozen `opaque` literal, and a `param_enum` of the
//     scalar values the author approved. Nothing about an incoming request can
//     widen any of that — matchParams() rejects before openConnection() is reached.
//   • Upstream is called at most once per (endpoint, params) per ttl, guarded by a
//     database lease. Concurrent readers serve stale data rather than piling onto
//     the author's venue quota. Visitor count does not appear in that equation.
//   • Plaintext lives for the duration of one fetch, as in openCloudConnection.
//
// Execution reuses the REAL venue adapters (app/connections/providers). They call
// their Nitro proxy with a relative url, which resolves inside a request handler —
// see server/plugins/internalFetchLength.ts for the one header that makes it work.
// Reusing them is what makes all 91 venues available without per-venue server code,
// and means a published feed returns byte-identical shapes to what the widget saw
// when the author built it.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { H3Event } from 'h3'
import type { Database } from '~/types/database.types'
import type { ProviderConnection } from '~/connections/providers/lib/types'
import {
  isPublishableDataMethod,
  scalarParamsFor,
  paramKey,
  type PublishableDataMethod,
  type ScalarParam
} from '~/widgets/dataSignature'
import { decryptSecret } from './secretBox'

/** How long a failed refresh is served before we try upstream again. Short: a
 *  broken venue must not become an amplifier, but must not outlive its outage. */
const ERROR_TTL_SECONDS = 30
/** A lease older than this is assumed dead (the request that took it crashed). */
const LEASE_TIMEOUT_SECONDS = 60

export interface FeedRow {
  lineage_id: string
  owner_id: string
  enabled: boolean
  audience: string
  audience_tag: string | null
  ttl_seconds: number
}

export interface EndpointRow {
  id: string
  slug: string
  method: string
  venue_id: string
  connection_id: string
  param_enum: Record<string, unknown>
  opaque: Record<string, unknown>
}

export class FeedError extends Error {
  readonly statusCode: number
  constructor(statusCode: number, message: string) {
    super(message)
    this.statusCode = statusCode
    this.name = 'FeedError'
  }
}

/** Not-found for every refusal a caller could use to probe: an unknown endpoint,
 *  a param outside the enum, and an audience they are not in all look identical.
 *  The existence of a friends-only feed is itself information. */
export function notFound(): FeedError {
  return new FeedError(404, 'Not found')
}

/**
 * Validate a request's query against the endpoint's frozen enum.
 *
 * Returns the accepted scalars, or throws notFound(). Comparison is by STRING
 * because a query string cannot preserve `5` vs `'5'` — paramKey() normalizes the
 * same way, so a match here and a cache key there always agree.
 */
export function matchParams(
  endpoint: Pick<EndpointRow, 'method' | 'param_enum'>,
  query: Record<string, unknown>
): Record<string, ScalarParam> {
  if (!isPublishableDataMethod(endpoint.method)) throw notFound()
  const allowedNames = new Set(scalarParamsFor(endpoint.method as PublishableDataMethod))
  const spec = endpoint.param_enum ?? {}
  const out: Record<string, ScalarParam> = {}

  for (const [key, raw] of Object.entries(query)) {
    // Nitro gives repeated keys as an array; a published endpoint takes one value.
    if (Array.isArray(raw)) throw notFound()
    if (raw === undefined || raw === null) continue
    // A param the method does not declare, or one the author did not publish.
    if (!allowedNames.has(key)) throw notFound()
    const allowed = spec[key]
    if (!Array.isArray(allowed)) throw notFound()
    const value = String(raw)
    if (!allowed.some((v) => String(v) === value)) throw notFound()
    out[key] = value
  }

  // Every published param must be supplied: a variant is a whole call, and
  // silently defaulting one would serve data the author never approved.
  for (const key of Object.keys(spec)) {
    if (!(key in out)) throw notFound()
  }
  return out
}

/** The owner's connection, decrypted for this call only. Mirrors toRuntimeConn
 *  (app/connections/connectionTypes.ts) so the adapter sees exactly what it would
 *  in the author's browser. */
export async function openOwnerConnection(
  supabase: SupabaseClient<Database>,
  ownerId: string,
  connectionId: string,
  event: H3Event
): Promise<ProviderConnection> {
  const { data, error } = await (supabase as unknown as {
    from: (t: string) => {
      select: (c: string) => {
        eq: (a: string, b: string) => {
          eq: (a: string, b: string) => { maybeSingle: () => Promise<{ data: { ciphertext: string; iv: string } | null; error: unknown }> }
        }
      }
    }
  })
    .from('user_secrets')
    .select('ciphertext, iv')
    .eq('user_id', ownerId)
    .eq('name', `connection:${connectionId}`)
    .maybeSingle()

  if (error || !data) {
    // The author is in privacy mode, revoked the connection, or never had a cloud
    // vault row. Not the caller's business, and not a 500 — the feed is simply not
    // serving.
    throw new FeedError(503, 'This data is temporarily unavailable')
  }

  let raw: string
  try {
    raw = await decryptSecret(data.ciphertext, data.iv, event)
  } catch {
    // Rotated NUXT_SECRETS_KEY / wrong deployment. Same trap openCloudConnection
    // documents; say nothing useful to the caller, log for the operator.
    console.error('[nexow] widget data feed: credential could not be decrypted', { ownerId, connectionId })
    throw new FeedError(503, 'This data is temporarily unavailable')
  }

  let credentials: Record<string, string> = {}
  try {
    credentials = JSON.parse(raw) as Record<string, string>
  } catch {
    throw new FeedError(503, 'This data is temporarily unavailable')
  }

  const { apiKey, ...extra } = credentials
  const meta: Record<string, string> = { ...extra }
  return { providerId: '', apiKey: apiKey ?? '', meta }
}

/**
 * Call the venue through its real adapter.
 *
 * The method allow-list is re-checked here even though the DB CHECK constraint
 * already enforces it: this function takes a plain string, and a future caller
 * that skips the constraint must not reach a provider method by name.
 */
export async function executeEndpoint(
  endpoint: EndpointRow,
  scalars: Record<string, ScalarParam>,
  conn: ProviderConnection
): Promise<unknown> {
  if (!isPublishableDataMethod(endpoint.method)) throw notFound()
  const { PROVIDERS } = await import('~/connections')
  const provider = PROVIDERS[endpoint.venue_id]
  if (!provider) throw new FeedError(503, 'This data is temporarily unavailable')

  const params = {
    ...endpoint.opaque,
    ...scalars,
    provider: endpoint.venue_id
  } as Record<string, unknown>

  const runtime: ProviderConnection = { ...conn, providerId: endpoint.venue_id }

  // Map the ctx.data method onto the MarketProvider capability that backs it —
  // the same routing useWidgetBridge does, minus everything that writes.
  const call = (() => {
    switch (endpoint.method as PublishableDataMethod) {
      case 'history': return () => provider.fetchHistory(params as never, runtime)
      case 'query': return provider.query && (() => provider.query!(params as never, runtime))
      case 'sheet': return provider.fetchSheet && (() => provider.fetchSheet!(params as never, runtime))
      case 'sheetTabs': return provider.listSheetTabs && (() => provider.listSheetTabs!(params as never, runtime))
      // listCollections is the one publishable method that takes no params — it
      // lists what the connection can see, so there is nothing to vary.
      case 'collections': return provider.listCollections && (() => provider.listCollections!(runtime))
      case 'collection': return provider.getCollection && (() => provider.getCollection!(params as never, runtime))
      case 'search': return provider.vectorSearch && (() => provider.vectorSearch!(params as never, runtime))
      case 'retrieve': return provider.vectorRetrieve && (() => provider.vectorRetrieve!(params as never, runtime))
      case 'scroll': return provider.vectorScroll && (() => provider.vectorScroll!(params as never, runtime))
      case 'count': return provider.vectorCount && (() => provider.vectorCount!(params as never, runtime))
      case 'feed': return provider.fetchFeed && (() => provider.fetchFeed!(params as never, runtime))
      case 'optionsChain': return provider.fetchOptionsChain && (() => provider.fetchOptionsChain!(params as never, runtime))
      case 'economy': return provider.fetchEconomic && (() => provider.fetchEconomic!(params as never, runtime))
      case 'venueGet': return provider.restGet && (() => provider.restGet!(params as never, runtime))
      case 'customApi': return provider.restCustomApi && (() => provider.restCustomApi!(params as never, runtime))
    }
  })()

  if (!call) throw new FeedError(503, 'This data is temporarily unavailable')
  return await call()
}

export interface CacheRow {
  payload: unknown
  error: string | null
  fetched_at: string | null
}

export interface ServeResult {
  payload: unknown
  fetchedAt: string
  /** Age in seconds when served, so the route can set an honest max-age. */
  ageSeconds: number
  stale: boolean
}

function ageSeconds(fetchedAt: string | null, now: number): number {
  if (!fetchedAt) return Number.POSITIVE_INFINITY
  return Math.max(0, Math.floor((now - Date.parse(fetchedAt)) / 1000))
}

/**
 * Take the refresh lease for one (endpoint, params), or report that someone else
 * holds it. One conditional UPDATE, so two concurrent misses cannot both call
 * upstream: whoever the row lands on wins and the other serves stale.
 */
export async function takeRefreshLease(
  supabase: SupabaseClient<Database>,
  endpointId: string,
  key: string,
  ttlSeconds: number
): Promise<boolean> {
  const { data, error } = await (supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: boolean | null; error: unknown }>
  }).rpc('take_widget_data_lease', {
    p_endpoint_id: endpointId,
    p_param_key: key,
    p_ttl_seconds: ttlSeconds,
    p_lease_seconds: LEASE_TIMEOUT_SECONDS
  })
  if (error) return false
  return data === true
}

export { ERROR_TTL_SECONDS, LEASE_TIMEOUT_SECONDS, ageSeconds, paramKey }
