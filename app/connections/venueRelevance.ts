// Venue facts the codegen context needs, read straight from the venue JSON.
//
// The catalog (./connectionCatalog) enriches every venue with bundled logo URLs
// through a Vite `import.meta.glob`, which the Nitro server cannot build. The
// widget-builder context — capability cards, which briefs to attach — needs none of
// that: a venue's name, kind, docs, asset classes and keywords. Keeping those here
// lets the server assemble a mobile chat turn (server/utils/turnContext.ts) with the
// same relevance matcher the browser uses, instead of a second copy.

import { PROVIDERS } from '~/connections/providers'
import venuesData from '~/assets/connections/connections_venues.json'

/** The part of a catalog venue the codegen context reads. */
export interface VenueFacts {
  id: string
  name: string
  /** Defaults to 'market', as the catalog does. */
  kind: string
  docs?: string[]
  asset_classes: string[]
  keywords?: string[]
}

let _byId: Map<string, VenueFacts> | null = null

/** The venue's facts, or undefined when the catalog has no such id. */
export function rawVenue(id: string): VenueFacts | undefined {
  if (!_byId) {
    const venues = (venuesData as unknown as { venues: Array<Omit<VenueFacts, 'kind'> & { kind?: string }> }).venues
    _byId = new Map(venues.map((v) => [v.id, { ...v, kind: v.kind ?? 'market', asset_classes: v.asset_classes ?? [] }]))
  }
  return _byId.get(id)
}

// Stage 2 of the widget-builder scaling: the compact capability card is sent for
// every connected venue, but a venue's full API brief (docs[0]) is heavy — so it
// is attached only when the prompt plausibly targets that venue. Relevance is a
// cheap, deterministic lexical match (no extra model call): the query naming the
// venue, one of its symbol examples, or one of its asset-class words.

/** Asset-class id -> words a user is likely to type for it. Whole-word matched, so
 *  short tokens (fx, btc, eth) are safe from substring false positives. */
const ASSET_CLASS_SYNONYMS: Record<string, string[]> = {
  equities: ['equity', 'equities', 'stock', 'stocks', 'shares', 'ticker'],
  indices: ['index', 'indices'],
  fixed_income: ['bond', 'bonds', 'rates', 'treasury', 'treasuries', 'yield', 'fixed income'],
  fx: ['fx', 'forex', 'currency', 'currencies'],
  commodities: ['commodity', 'commodities', 'metal', 'metals', 'gold', 'silver', 'oil'],
  crypto: ['crypto', 'cryptocurrency', 'bitcoin', 'ethereum', 'btc', 'eth', 'sol', 'solana', 'altcoin'],
  volatility: ['volatility', 'vix'],
  prediction_markets: ['prediction', 'predictions', 'event contract']
}

/**
 * Relevance words for venues whose usefulness ISN'T an asset class.
 *
 * ASSET_CLASS_SYNONYMS is a market-data vocabulary, and `asset_classes` is empty for
 * database, vector and social venues — so those venues could only ever match by their own
 * id or name. "query my database for last week of trades" did not match `clickhouse`;
 * "show the latest posts from my channel" did not match `telegram`. The model then got the
 * bare capability card with no brief and, worse, an empty doc index — which makes the
 * prompt's own instruction to "consult its reference doc (get_venue_doc) before relying on a
 * specific filter shape" impossible to follow, because that path isn't in the allowed set.
 */
const VENUE_KIND_SYNONYMS: Record<string, string[]> = {
  db: ['database', 'sql', 'query', 'table', 'tables', 'rows', 'warehouse', 'analytics'],
  vector: ['vector', 'vectors', 'embedding', 'embeddings', 'similarity', 'semantic', 'rag', 'collection', 'collections'],
  social: ['social', 'post', 'posts', 'message', 'messages', 'feed', 'channel', 'channels', 'tweet', 'tweets', 'video', 'videos'],
  wallet: ['wallet', 'wallets', 'address', 'addresses', 'balance', 'balances', 'holdings', 'onchain', 'on-chain']
}

/** Does `query` plausibly target this venue? Matches the venue id or name, any of
 *  its provider symbol examples, or an asset-class keyword — case-insensitive and
 *  whole-word (keeping `_` and `/` so EUR_USD / BTC/USD stay intact; multi-word
 *  phrases fall back to a substring test). Gates whether the venue's deep codegen
 *  brief is attached — the capability card is sent regardless. Empty query or
 *  unknown venue => false. */
export function venueMatchesQuery(venueId: string, query: string): boolean {
  const q = query.toLowerCase()
  if (!q.trim()) return false
  const venue = rawVenue(venueId)
  if (!venue) return false
  const needles = [venueId.toLowerCase(), venue.name.toLowerCase()]
  for (const s of PROVIDERS[venueId]?.spec?.symbolExamples ?? []) needles.push(s.toLowerCase())
  for (const ac of venue.asset_classes) for (const w of ASSET_CLASS_SYNONYMS[ac] ?? [ac]) needles.push(w)
  // Non-market venues (databases, vector stores, social) have no asset classes, so without
  // this they could only match their own id/name — see VENUE_KIND_SYNONYMS.
  for (const w of VENUE_KIND_SYNONYMS[venue.kind ?? ''] ?? []) needles.push(w)
  // Authored per-venue needles (service venues mostly) — see RawVenue.keywords.
  for (const w of venue.keywords ?? []) needles.push(w.toLowerCase())
  // A pair typed with a slash ("EUR/USD") also reads as the underscored symbol the
  // venue documents ("EUR_USD") — otherwise the most natural way to ask for an FX
  // price matched no FX venue at all.
  const words = new Set(q.split(/[^a-z0-9/_]+/).filter(Boolean).flatMap((w) => (w.includes('/') ? [w, w.replace(/\//g, '_')] : [w])))
  return needles.some((n) => (n.includes(' ') ? q.includes(n) : words.has(n)))
}

