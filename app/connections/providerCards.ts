// The capability cards and context venues the widget builder is given, as pure
// functions of "which venues does this user have a connection for".
//
// useConnections builds them from the tab's reactive store; the server builds them
// from the caller's `connection` docs for a client that cannot assemble a chat turn
// itself (the mobile app — see server/utils/turnContext.ts). One implementation, so
// a phone's build and a browser's build describe the same venues the same way.

import { PROVIDERS, PROVIDER_LIST } from '~/connections/providers'
import { rawVenue as getVenue, venueMatchesQuery } from '~/connections/venueRelevance'
import type { GenProvider } from '~/codegen/widgetPrompt'

export interface ProviderCardInputs {
  /** A venue is usable: keyless, or at least one stored connection. */
  isVenueConnected: (venueId: string) => boolean
  /** The user actually holds a stored connection (a credential) for the venue. */
  hasConnection: (venueId: string) => boolean
}

/**
 * Provider capability cards with live connection status, for the codegen prompt.
 * See useConnections.providerInfo for why each filter and capability is what it is.
 */
export function providerCards({ isVenueConnected, hasConnection }: ProviderCardInputs): GenProvider[] {
  return PROVIDER_LIST.filter((p) => {
    // An AI provider's key (OpenAI, Gemini, …) is a model credential, not a data
    // source: no ctx.data method can call it, so the builder never sees one.
    if (getVenue(p.id)?.kind === 'ai') return false
    // A service venue with no typed capability of its own (Browserbase: browser
    // sessions, not data) serves nothing to a widget until it needs an unmet key
    // — advertise it only when keyless (open-data services). A service venue
    // that DOES expose a typed capability (custom_api's restCustomApi) is useful
    // once connected, so it's advertised regardless of requiresKey.
    if (getVenue(p.id)?.kind !== 'service') return true
    if (p.restCustomApi) return true
    // A scraping or venue-REST venue (Firecrawl; FRED/NASA/Guardian/Data.gov/
    // OpenAQ) is only useful once the user has actually connected it — unlike
    // custom_api, ctx.data.scrape()/venueGet() genuinely cannot run without a
    // stored key, so advertising it while disconnected would produce the exact
    // "code that 401s" outcome this filter otherwise guards against.
    if (p.scrape && isVenueConnected(p.id)) return true
    if (p.restGet && isVenueConnected(p.id)) return true
    return p.requiresKey === false
  }).map((p) => {
    // Open-data services throw from fetchHistory/subscribe by construction
    // (providers/lib/openData.ts and lib/venueRest.ts), so they must NOT
    // advertise candle `data` — that is what would send the model to
    // ctx.data.history() for the weather. custom_api is ALSO a service venue
    // but is not "open data" in that sense (it's keyed, per-connection, and
    // has its own typed capability) — excluded here so it gets the
    // `customApi` capability below instead of `http`.
    const openData = getVenue(p.id)?.kind === 'service' && !p.restCustomApi && !p.scrape
    return {
      id: p.id,
      name: p.name,
      connected: isVenueConnected(p.id),
      // isVenueConnected() folds "keyless" into "connected" on purpose (see its
      // comment) — which loses exactly the fact the builder needs to advise on
      // keys, since a keyless venue's placeOrder still 401s without one. Carry
      // the stored-credential half separately so the card can say which is which.
      credentialed: hasConnection(p.id),
      description: p.description,
      requiresKey: p.requiresKey,
      // A query-/vector-/sheet-capable venue is a DATABASE (kind=db) and a
      // feed-capable one is a SOCIAL venue (kind=social) — they serve SQL results
      // / vector points / spreadsheet rows / a posts feed, not candles — so they
      // do NOT advertise the candle `data` capability. Same reasoning for a
      // custom API / scraping connection: neither has a fetchHistory/subscribe of
      // its own either.
      capabilities: {
        data: !p.query && !p.vectorSearch && !p.fetchSheet && !p.fetchFeed && !p.calendarEvents && !p.mailThreads && !p.fetchChats && !openData && !p.restCustomApi && !p.scrape,
        account: !!p.fetchAccount,
        trading: !!p.placeOrder,
        query: !!p.query,
        vector: !!p.vectorSearch,
        sheet: !!p.fetchSheet,
        calendar: !!p.calendarEvents,
        mail: !!p.mailThreads,
        chat: !!p.fetchChats,
        social: !!p.fetchFeed,
        // Coexist with candle `data`: an options-reference / economy venue still charts.
        options: !!p.fetchOptionsChain,
        economy: !!p.fetchEconomic,
        rest: !!p.restGet,
        send: !!p.restSend,
        mcp: !!p.mcpCall,
        // Once a keyed service venue has a real restGet (venueGet works via
        // its own proxy), stop also advertising the keyless http capability
        // for it — ctx.data.http() would still 401 without the key attached,
        // and offering both would give the model two doors to the same venue
        // where one silently fails. Keyless open-data venues (Open-Meteo, …)
        // are unaffected: they have no restGet, so this is a no-op for them.
        http: openData && !p.restGet,
        customApi: !!p.restCustomApi,
        scrape: !!p.scrape
      },
      environments: p.environments?.map((e) => e.value) ?? [],
      multiAccount: !!p.multiAccount,
      spec: p.spec
    }
  })
}

/**
 * Every venue the model is told is CONNECTED — stored connections PLUS keyless
 * venues — narrowed to the ones [relevantTo] plausibly targets when it is given.
 * See useConnections.connectedVenueIds.
 */
export function contextVenueIds(storedVenueIds: Iterable<string>, relevantTo?: string): string[] {
  const seen = new Set<string>()
  const ids: string[] = []
  const consider = (venueId: string) => {
    if (seen.has(venueId)) return
    seen.add(venueId)
    // A stored AI-provider key is not something a widget can read from, so its
    // brief has no place in the build context (same rule as providerCards).
    if (getVenue(venueId)?.kind === 'ai') return
    if (relevantTo !== undefined && venueId !== 'public_apis' && !venueMatchesQuery(venueId, relevantTo)) return
    ids.push(venueId)
  }
  for (const venueId of storedVenueIds) consider(venueId)
  for (const [venueId, provider] of Object.entries(PROVIDERS)) {
    if (provider && !provider.requiresKey) consider(venueId)
  }
  return ids
}

/** The doc tree root of a venue ('oanda/OANDA.md' → 'oanda'), or null. */
export function venueDocRoot(venueId: string): string | null {
  return getVenue(venueId)?.docs?.[0]?.split('/')[0] ?? null
}

/** The doc index entries for [venueIds], given every doc path that exists. */
export function docIndexFor(
  venueIds: string[],
  allPaths: readonly string[]
): { id: string; name: string; paths: string[] }[] {
  const out: { id: string; name: string; paths: string[] }[] = []
  const seen = new Set<string>()
  for (const venueId of venueIds) {
    if (seen.has(venueId)) continue
    seen.add(venueId)
    const venue = getVenue(venueId)
    const root = venueDocRoot(venueId)
    if (!venue || !root) continue
    const paths = allPaths.filter((p) => p.startsWith(`${root}/`))
    if (paths.length) out.push({ id: venueId, name: venue.name, paths })
  }
  return out
}
