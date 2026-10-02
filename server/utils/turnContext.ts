// The venue context of a chat turn the server assembles (utils/widgetTurn.ts).
//
// The web's chat turn opens with the user's connections: a one-line summary of what
// is connected, a capability card per venue (symbol format, intervals, what it can
// do), the authoritative brief of each venue the request targets, and the index of
// reference docs get_venue_doc may read. The mobile app sends none of that — it
// sends `turn` and lets this route build the messages — and until this module the
// route built them with NO providers at all. The model was then told "The user has
// no data connections connected yet … use clearly-labelled demo data", whatever the
// account had connected, never saw an `oanda` card, and could not read a single
// venue doc. An "EUR/USD live price" asked from the phone came back as a widget that
// never names OANDA: it cannot work however the frame is wired.
//
// So the route derives the same context from the caller's own `connection` docs —
// metadata only, read through RLS as the caller, never a credential — with the same
// pure functions the web tab uses (~/connections/providerCards), and the briefs and
// doc paths from the bundled docs tree the get_venue_doc tool already reads.

import type { H3Event } from 'h3'
import type { GenProvider } from '~/codegen/widgetPrompt'
import { PROVIDERS } from '~/connections/providers'
import { canonicalVenueId } from '~/connections/connectionTypes'
import { rawVenue as getVenue } from '~/connections/venueRelevance'
import { contextVenueIds, docIndexFor, providerCards } from '~/connections/providerCards'
import { listServerDocs, loadServerBrief } from './connectionDocs'
import { requestClient } from './requestUser'

export interface TurnVenueContext {
  providers: GenProvider[]
  docIndex: { id: string; name: string; paths: string[] }[]
}

export interface TurnContextDeps {
  loadBrief?: (path: string, maxChars: number) => Promise<string | null>
  listDocs?: () => Promise<string[]>
}

/** The venue ids of the caller's live `connection` docs, canonicalised. */
export function connectedVenueIdsFromDocs(rows: readonly { data?: unknown }[]): string[] {
  const ids = new Set<string>()
  for (const row of rows) {
    const data = row?.data
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue
    const venueId = (data as { venueId?: unknown }).venueId
    if (typeof venueId === 'string' && venueId) ids.add(canonicalVenueId(venueId))
  }
  return [...ids]
}

/**
 * The providers (with briefs) and doc index for a turn by a user who has connections
 * for [storedVenueIds], about [relevantTo] (the request plus the current code).
 * Mirrors useWidgetChat's assembly; a brief that cannot be read is left out, never
 * fatal.
 */
export async function turnVenueContext(
  storedVenueIds: readonly string[],
  relevantTo: string,
  deps: TurnContextDeps = {}
): Promise<TurnVenueContext> {
  const loadBrief = deps.loadBrief ?? loadServerBrief
  const listDocs = deps.listDocs ?? listServerDocs
  const stored = new Set(storedVenueIds)

  const providers = providerCards({
    isVenueConnected: (id) => {
      const provider = PROVIDERS[id]
      if (provider && !provider.requiresKey) return true
      return stored.has(id)
    },
    hasConnection: (id) => stored.has(id)
  })

  const venueIds = contextVenueIds(storedVenueIds, relevantTo)
  const briefs = new Map<string, string>()
  for (const id of venueIds) {
    const path = getVenue(id)?.docs?.[0]
    if (!path) continue
    try {
      const brief = await loadBrief(path, 3000)
      if (brief) briefs.set(id, brief)
    } catch {
      // A missing brief costs the model a summary, not the build.
    }
  }

  let docIndex: TurnVenueContext['docIndex'] = []
  try {
    docIndex = docIndexFor(venueIds, await listDocs())
  } catch {
    docIndex = []
  }

  return {
    providers: providers.map((p) => (briefs.has(p.id) ? { ...p, brief: briefs.get(p.id) } : p)),
    docIndex
  }
}

/**
 * The caller's turn context, read as the caller (cookie or Bearer). Null when the
 * connections cannot be read — the turn then builds as it did before, without one.
 *
 * An aal1 session on an account with a second factor reads no docs here (the same
 * RLS policy the frame's listing meets): the cards then say "not connected" for
 * keyed venues, exactly what the web tab would know in that state.
 */
export async function turnVenueContextFor(event: H3Event, relevantTo: string): Promise<TurnVenueContext | null> {
  try {
    const client = await requestClient(event)
    const { data, error } = await client
      .from('user_docs')
      .select('data')
      .eq('collection', 'connection')
      .eq('deleted', false)
    if (error) return null
    return await turnVenueContext(connectedVenueIdsFromDocs(data ?? []), relevantTo)
  } catch {
    return null
  }
}
