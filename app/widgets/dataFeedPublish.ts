// Turning a widget's RECORDED calls into the endpoints a profile data API publishes.
//
// The recorded calls (WidgetRecord.dataCalls) are one row per exact call the widget
// made. Endpoints are coarser: several calls that differ only in a scalar collapse
// into ONE endpoint whose param_enum lists the values seen, so a widget that charted
// EUR/USD and GBP/USD publishes one `history-oanda` answering both rather than two
// endpoints a viewer cannot tell apart.
//
// Three rules, all of them here rather than in the dialog that renders the result:
//
//   1. GROUPED BY WHAT A URL CAN DISTINGUISH. Calls merge when they share method,
//      venue AND opaque half. Two SQL queries are two endpoints — the SQL never
//      reaches the URL, so one endpoint could not tell them apart. That is also why
//      colliding groups get a hashed slug suffix.
//
//   2. EVERY ENDPOINT NAMES A CREDENTIAL. The signature deliberately drops
//      connectionId (it must never appear in a public URL), so publishing resolves
//      it from the venue. An endpoint with no resolvable connection is DROPPED, not
//      published pointing at nothing.
//
//   3. NOTHING KEYLESS IS PUBLISHED. A keyless venue is already reachable by any
//      viewer through their own runtime; republishing it would burn the author's
//      cache for data nobody needed them for.

import {
  endpointSlug,
  signatureKey,
  stableStringify,
  scalarParamsFor,
  type WidgetDataCall,
  type ScalarParam
} from '~/widgets/dataSignature'

/** How many values one param may offer. Bounds the reachable combinations, and
 *  therefore the author's upstream bill. Mirrored by the SQL size constraint. */
export const MAX_ENUM_VALUES = 12
/** Mirrors the cap in publish_widget_data_feed. */
export const MAX_FEED_ENDPOINTS = 12

/** One endpoint as the publish RPC takes it. */
export interface FeedEndpointDraft {
  slug: string
  method: string
  venueId: string
  connectionId: string
  paramEnum: Record<string, ScalarParam[]>
  opaque: Record<string, unknown>
  /** How many recorded calls folded into this endpoint — shown in the dialog so an
   *  author can see what they are about to hand over. */
  callCount: number
}

export interface BuildFeedOptions {
  /** Which of the author's connections backs a venue. Null/undefined → drop it. */
  connectionIdFor: (venueId: string) => string | null | undefined
  /** Whether a venue needs a key at all. Keyless venues are never published. */
  requiresKey: (venueId: string) => boolean | undefined
}

/**
 * Group recorded calls into publishable endpoints.
 *
 * Deterministic: same input, same slugs, same order — so re-publishing a widget
 * that has not changed produces the same URLs, and an installed copy keeps working.
 */
export function buildFeedEndpoints(
  calls: WidgetDataCall[],
  opts: BuildFeedOptions
): FeedEndpointDraft[] {
  const groups = new Map<string, { call: WidgetDataCall; calls: WidgetDataCall[] }>()

  for (const call of calls) {
    // Unknown venue → treated as keyed (the safe direction, matching
    // detectWidgetShareMode), but it still needs a connection to be published.
    if (opts.requiresKey(call.venueId) === false) continue
    const connectionId = opts.connectionIdFor(call.venueId)
    if (!connectionId) continue

    // Group identity: everything a URL cannot vary.
    const key = [call.method, call.venueId, stableStringify(call.opaque ?? {})].join('|')
    const existing = groups.get(key)
    if (existing) {
      // Dedupe identical calls so a widget polling one symbol does not inflate the count.
      const seen = new Set(existing.calls.map(signatureKey))
      if (!seen.has(signatureKey(call))) existing.calls.push(call)
    } else {
      groups.set(key, { call, calls: [call] })
    }
  }

  // A slug is method+venue; two groups collide when they differ only in opaque.
  const slugCounts = new Map<string, number>()
  for (const { call } of groups.values()) {
    const base = endpointSlug(call)
    slugCounts.set(base, (slugCounts.get(base) ?? 0) + 1)
  }

  const drafts: FeedEndpointDraft[] = []
  for (const { call, calls: members } of groups.values()) {
    const connectionId = opts.connectionIdFor(call.venueId)
    if (!connectionId) continue

    const paramEnum: Record<string, ScalarParam[]> = {}
    for (const name of scalarParamsFor(call.method)) {
      const values: ScalarParam[] = []
      const seen = new Set<string>()
      for (const member of members) {
        const v = member.scalars[name]
        if (v === undefined) continue
        const s = String(v)
        if (seen.has(s)) continue
        seen.add(s)
        values.push(v)
      }
      // A param only some members supplied cannot be enumerated coherently: the
      // server requires every published param on every request, so publishing it
      // would 404 the members that omitted it. Skip the whole endpoint instead of
      // silently serving a subset.
      if (values.length && values.length <= MAX_ENUM_VALUES) {
        if (members.every((mm) => mm.scalars[name] !== undefined)) paramEnum[name] = values
        else { paramEnum.__invalid = []; break }
      } else if (values.length > MAX_ENUM_VALUES) {
        paramEnum.__invalid = []
        break
      }
    }
    if ('__invalid' in paramEnum) continue

    drafts.push({
      slug: endpointSlug(call, (slugCounts.get(endpointSlug(call)) ?? 0) > 1),
      method: call.method,
      venueId: call.venueId,
      connectionId,
      paramEnum,
      opaque: call.opaque ?? {},
      callCount: members.length
    })
  }

  // Stable order, and a hard cap so a runaway widget cannot publish more than the
  // RPC would accept (which would fail the whole publish rather than trim).
  drafts.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
  return drafts.slice(0, MAX_FEED_ENDPOINTS)
}

/** The venues a set of drafts would serve — for the dialog's plain-words summary. */
export function feedVenues(drafts: FeedEndpointDraft[]): string[] {
  return [...new Set(drafts.map((d) => d.venueId))]
}
