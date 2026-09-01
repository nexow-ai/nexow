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
import { callVenueRead, VenueReadError } from './venueRead'
import { decryptOwnerConnection, OwnerConnectionError } from './ownerConnection'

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

/**
 * The owner's connection, decrypted for this call only.
 *
 * The decryption itself lives in ./ownerConnection, shared with the widget API
 * executor (0148) so there is exactly one place where a credential is opened for
 * a request its owner did not make. This wrapper only restates the failure as a
 * FeedError, so the route's error handling still sees a single error type.
 */
export async function openOwnerConnection(
  supabase: SupabaseClient<Database>,
  ownerId: string,
  connectionId: string,
  event: H3Event
): Promise<ProviderConnection> {
  try {
    return await decryptOwnerConnection(supabase, ownerId, connectionId, event)
  } catch (err) {
    if (err instanceof OwnerConnectionError) throw new FeedError(err.statusCode, err.message)
    throw err
  }
}

/**
 * Call the venue through its real adapter.
 *
 * The method-to-capability mapping lives in ./venueRead, shared with the widget
 * API executor (0148) so a new ctx.data method cannot be wired up in one and
 * forgotten in the other. The allow-list check stays here too: this function
 * takes a plain string, and a caller that skipped the DB constraint must not
 * reach a provider method by name.
 *
 * A venue-level refusal is re-thrown as a FeedError so the route's error
 * handling sees one error type — and, as before, an unimplemented capability
 * and an outage are the same 503 to the caller.
 */
export async function executeEndpoint(
  endpoint: EndpointRow,
  scalars: Record<string, ScalarParam>,
  conn: ProviderConnection
): Promise<unknown> {
  if (!isPublishableDataMethod(endpoint.method)) throw notFound()

  const params = {
    ...endpoint.opaque,
    ...scalars
  } as Record<string, unknown>

  try {
    return await callVenueRead(endpoint.method, endpoint.venue_id, params, conn)
  } catch (err) {
    if (err instanceof VenueReadError) throw new FeedError(err.statusCode, err.message)
    throw err
  }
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
