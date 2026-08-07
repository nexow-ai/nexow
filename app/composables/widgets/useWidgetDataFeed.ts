// Reading a widget author's published data feed, when the viewer has no
// connection of their own.
//
// This is what makes a shared keyed widget work for a stranger. The author
// published the specific reads their widget performs (see ~/widgets/dataSignature
// and migration 0132); this resolves one outgoing ctx.data call to the matching
// public endpoint and fetches it.
//
// Two rules the rest of the app depends on:
//
//   THE VIEWER'S OWN CONNECTION ALWAYS WINS. Nothing here runs until the bridge
//   has failed to resolve a connection. Someone with their own OANDA key reads
//   their own OANDA account, never the author's cache — see useWidgetBridge, where
//   this is only reached from the ConnectRequiredError path.
//
//   A MISS IS SILENT. Every failure returns null so the bridge surfaces the
//   original "Connect <venue> to use this data". A feed that does not exist, an
//   audience the viewer is not in, and a param the author did not publish must all
//   look the same, and none of them is a new error class for widget code to learn.

import { getWidgetRecord } from '~/widgets/db'
import {
  dataSignature,
  scalarParamsFor,
  isPublishableDataMethod,
  type PublishableDataMethod,
  type ScalarParam
} from '~/widgets/dataSignature'

export interface FeedEndpoint {
  slug: string
  method: string
  venueId: string
  paramEnum: Record<string, unknown>
}

export interface FeedInfo {
  enabled: boolean
  canRead: boolean
  ttlSeconds?: number
  ownerUsername?: string | null
  ownerName?: string | null
  endpoints: FeedEndpoint[]
}

const EMPTY: FeedInfo = { enabled: false, canRead: false, endpoints: [] }

// One in-flight/completed lookup per lineage, shared app-wide. A dashboard of ten
// copies of the same published widget asks once.
const cache = new Map<string, Promise<FeedInfo>>()

/** Drop memoized feed info — used when the account changes, since canRead is
 *  evaluated against the SIGNED-IN viewer's social graph. */
export function resetWidgetDataFeeds(): void {
  cache.clear()
}

export function useWidgetDataFeed() {
  const supabase = useSupabaseClient()

  function feedInfo(lineageId: string): Promise<FeedInfo> {
    const hit = cache.get(lineageId)
    if (hit) return hit
    const p = (async (): Promise<FeedInfo> => {
      try {
        const { data, error } = await supabase.rpc('widget_data_feed_info' as never, {
          p_lineage: lineageId
        } as never)
        if (error || !data) return EMPTY
        const row = data as unknown as FeedInfo
        return {
          enabled: row.enabled === true,
          canRead: row.canRead === true,
          ttlSeconds: row.ttlSeconds,
          ownerUsername: row.ownerUsername ?? null,
          ownerName: row.ownerName ?? null,
          endpoints: Array.isArray(row.endpoints) ? row.endpoints : []
        }
      } catch {
        return EMPTY
      }
    })()
    cache.set(lineageId, p)
    return p
  }

  /** The endpoint that answers this exact call, or null. Matching mirrors the
   *  server's matchParams: same method, same venue, and every scalar within the
   *  published enum — compared as strings, because a URL cannot preserve 5 vs '5'. */
  function endpointFor(
    info: FeedInfo,
    method: PublishableDataMethod,
    venueId: string,
    scalars: Record<string, ScalarParam>
  ): FeedEndpoint | null {
    for (const ep of info.endpoints) {
      if (ep.method !== method) continue
      if (venueId && ep.venueId && ep.venueId !== venueId) continue
      const spec = ep.paramEnum ?? {}
      const specKeys = Object.keys(spec)
      const ours = Object.keys(scalars)
      // A published endpoint is a whole call: every param it declares must be
      // supplied, and no extra may be.
      if (specKeys.length !== ours.length) continue
      if (!ours.every((k) => specKeys.includes(k))) continue
      const inEnum = ours.every((k) => {
        const allowed = spec[k]
        return Array.isArray(allowed) && allowed.some((v) => String(v) === String(scalars[k]))
      })
      if (inEnum) return ep
    }
    return null
  }

  /**
   * Try to answer one ctx.data call from the author's feed.
   *
   * Returns null when there is nothing to serve — the caller then surfaces its
   * original error unchanged.
   */
  async function tryFeed(
    widgetId: string,
    method: string,
    venueId: string,
    params: unknown
  ): Promise<{ result: unknown; author: string | null } | null> {
    const normalized = method === 'subscribe' ? 'history' : method
    if (!isPublishableDataMethod(normalized)) return null

    const call = dataSignature(method, venueId, (params ?? {}) as Record<string, unknown>)
    if (!call) return null

    let lineageId: string | undefined
    try {
      lineageId = (await getWidgetRecord(widgetId))?.lineage?.id
    } catch {
      return null
    }
    if (!lineageId) return null

    const info = await feedInfo(lineageId)
    if (!info.enabled || !info.canRead || !info.ownerUsername) return null

    const ep = endpointFor(info, call.method, call.venueId, call.scalars)
    if (!ep) return null

    // Only the scalar half travels; the opaque half (a SQL string, a query vector)
    // is replayed server-side from what the author froze.
    const query = new URLSearchParams()
    for (const key of scalarParamsFor(call.method)) {
      const v = call.scalars[key]
      if (v !== undefined) query.set(key, String(v))
    }

    try {
      const res = await $fetch<{ data: unknown }>(
        `/${info.ownerUsername}/api/w/${encodeURIComponent(lineageId)}/${ep.slug}`,
        { params: Object.fromEntries(query) }
      )
      return { result: res?.data ?? null, author: info.ownerUsername ?? null }
    } catch {
      return null
    }
  }

  return { feedInfo, endpointFor, tryFeed }
}
