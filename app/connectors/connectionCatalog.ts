// The connection catalog: the static, declarative list of every venue we know
// about, enriched from connections_venues.json. It drives the browsable +
// filterable catalog UI. Most venues are `coming_soon`; a venue is only truly
// connectable ("available") when its catalog status is 'available' AND an
// executable adapter exists in the provider registry (./providers).
//
// connections_meta.json supplies the faceted vocabulary (asset classes ×
// instrument types) the filter UI is built from.

import type { ConnectionScope } from './connectionTypes'
import { PROVIDERS } from '~/connectors/providers'
import venuesData from '~/assets/connections/connections_venues.json'
import metaData from '~/assets/connections/connections_meta.json'

/** A connect-form field a venue collects (besides being declarative for the UI). */
export interface AuthField {
  key: string
  label: string
  type?: 'text' | 'select' | 'password'
  placeholder?: string
  /** Prefilled default for the connect form (e.g. a local gateway URL the user
   *  usually accepts as-is). Editable; persisted only when the connection is added. */
  value?: string
  optional?: boolean
  options?: { label: string; value: string }[]
}

export interface VenueAuth {
  fields: AuthField[]
  /** Demo/live split this venue supports, if any. */
  environments?: { value: 'demo' | 'live'; label: string }[]
  multiAccount?: boolean
}

/** Whether a venue is a market connector or a (future) database connector. */
export type VenueKind = 'market' | 'db'
/** The high-level "what can I do here" facet. */
export type Capability = 'data' | 'trading' | 'db'

/** External link surfaced in the venue detail UI (label + URL from JSON). */
export interface VenueLink {
  url: string
  label: string
}

/** Optional outbound links for a venue — all labels and URLs come from JSON. */
export interface VenueLinks {
  /** Shown in the add-connection form (e.g. provider portal to create an API key). */
  apiKey?: VenueLink
  /** Shown in the documentation section header. */
  officialDocs?: VenueLink
}

/** A venue exactly as authored in connections_venues.json. */
export interface RawVenue {
  id: string
  name: string
  /** 'market' (brokers/exchanges/data) or 'db' (database connectors). Default 'market'. */
  kind?: VenueKind
  venue_type: string
  access?: 'trading' | 'market_data' | 'both'
  region: string[]
  connectivity: string[]
  asset_classes: string[]
  instrument_types: string[]
  notes?: string
  instrument_types_notes?: string
  status: 'available' | 'coming_soon'
  /** List / avatar logo path under assets/connections/logos/ (flat or nested). */
  logo: string | null
  /** Optional wide cover image for the venue detail sidebar header. */
  bannerLogo?: string | null
  /** How the list/avatar logo fills its tile — `cover` for square brand icons. */
  logoFit?: 'cover' | 'contain'
  docs: string[]
  /** Outbound links for the detail sidebar (API key portal, official docs, …). */
  links?: VenueLinks
  /** What a market connection can do. Absent for db connectors. */
  scope?: ConnectionScope
  auth: VenueAuth
}

/** A venue with derived runtime fields (resolved logo URL + real availability). */
export interface CatalogVenue extends RawVenue {
  kind: VenueKind
  /** Derived high-level capabilities, for the capability filter. */
  capabilities: Capability[]
  logoUrl: string | null
  bannerLogoUrl: string | null
  logoFit: 'cover' | 'contain'
  /** Connectable now: declared available AND a registry adapter exists. */
  available: boolean
  /** Connectable but not yet hands-on tested end-to-end — shown with a BETA badge.
   *  True for every available venue except the proven ones in STABLE_VENUE_IDS. */
  beta: boolean
}

/** Venues verified end-to-end (live connect + data + trading). These keep the
 *  plain "Available" badge; every other available venue is surfaced as BETA until
 *  it has been exercised the same way. */
const STABLE_VENUE_IDS = new Set(['alpaca', 'oanda'])

/** Capability filter options, in display order. Labels are i18n'd in the UI. */
export const CAPABILITIES: Capability[] = ['trading', 'data', 'db']

/** Per-capability label i18n key + badge classes, shared by the catalog UI so a
 *  venue's category (Data / Trading / Database) reads the same everywhere. */
export const CAPABILITY_BADGES: Record<Capability, { labelKey: string; class: string }> = {
  trading: { labelKey: 'connectors.catalog.capabilityTrading', class: 'bg-success/15 text-success' },
  data: { labelKey: 'connectors.catalog.capabilityData', class: 'bg-info/15 text-info' },
  db: { labelKey: 'connectors.catalog.capabilityDb', class: 'bg-warning/15 text-warning' }
}

/** i18n keys for facet tooltip descriptions in the connections catalog UI. */
export function capabilityDescriptionKey(cap: Capability): string {
  return `connectors.catalog.descriptions.capabilities.${cap}`
}

export function assetClassDescriptionKey(id: string): string {
  return `connectors.catalog.descriptions.assetClasses.${id}`
}

export function instrumentTypeDescriptionKey(id: string): string {
  return `connectors.catalog.descriptions.instrumentTypes.${id}`
}

/** A venue's capability category — EXCLUSIVE, one bucket per venue: db connectors
 *  are ['db']; a venue you can trade on (scope 'trading' or 'both') is ['trading'];
 *  only read-only feeds (scope 'data') are ['data']. So the Data filter shows
 *  data-only venues and excludes trading venues. */
function deriveCapabilities(v: RawVenue): Capability[] {
  if (v.kind === 'db') return ['db']
  return v.scope === 'data' ? ['data'] : ['trading']
}

export interface AssetClass {
  id: string
  name: string
  description: string
  valid_instrument_types: string[]
  cross_reference?: string
}

/** Lucide icons for asset-class chips in the connections UI. */
export const ASSET_CLASS_ICONS: Record<string, string> = {
  equities: 'i-lucide-candlestick-chart',
  indices: 'i-lucide-bar-chart-3',
  fixed_income: 'i-lucide-landmark',
  fx: 'i-lucide-banknote',
  commodities: 'i-lucide-wheat',
  crypto: 'i-lucide-bitcoin',
  volatility: 'i-lucide-activity',
  prediction_markets: 'i-lucide-target'
}

export const CAPABILITY_ICONS: Record<Capability, string> = {
  trading: 'i-lucide-arrow-left-right',
  data: 'i-lucide-line-chart',
  db: 'i-lucide-database'
}

export const INSTRUMENT_TYPE_ICONS: Record<string, string> = {
  spot: 'i-lucide-coins',
  future: 'i-lucide-calendar-clock',
  perpetual: 'i-lucide-infinity',
  option: 'i-lucide-git-branch',
  cfd: 'i-lucide-scale',
  etp: 'i-lucide-layers',
  bond: 'i-lucide-file-text',
  event_contract: 'i-lucide-dice-5'
}

export interface InstrumentType {
  id: string
  label: string
  description: string
}

// Logo assets are bundled by Vite; the glob hands back hashed URLs keyed by file
// path. We map relative path (and basename as fallback) -> url so the JSON can
// reference logos by filename or nested path; missing logos resolve to null.
const logoUrls = import.meta.glob('../assets/connections/logos/**/*.{png,svg,jpg,jpeg}', {
  eager: true,
  query: '?url',
  import: 'default'
}) as Record<string, string>

const logoByPath: Record<string, string> = {}
const logoByFile: Record<string, string> = {}
for (const [path, url] of Object.entries(logoUrls)) {
  const rel = path.slice(path.indexOf('logos/') + 'logos/'.length)
  logoByPath[rel] = url
  const file = path.split('/').pop()
  if (file) logoByFile[file] = url
}

function resolveLogoUrl(file: string | null | undefined): string | null {
  if (!file) return null
  return logoByPath[file] ?? logoByFile[file] ?? null
}

const rawVenues = (venuesData as { venues: RawVenue[] }).venues

const catalog: CatalogVenue[] = rawVenues
  .map((v) => ({
    ...v,
    kind: v.kind ?? 'market',
    capabilities: deriveCapabilities(v),
    logoUrl: resolveLogoUrl(v.logo),
    bannerLogoUrl: resolveLogoUrl(v.bannerLogo),
    logoFit: v.logoFit ?? 'contain',
    available: v.status === 'available' && !!PROVIDERS[v.id],
    beta: v.status === 'available' && !!PROVIDERS[v.id] && !STABLE_VENUE_IDS.has(v.id)
  }))
  // Always present the catalog alphabetically, regardless of authoring order.
  .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))

const catalogById = new Map(catalog.map((v) => [v.id, v]))

export function getCatalog(): CatalogVenue[] {
  return catalog
}

export function getVenue(id: string): CatalogVenue | undefined {
  return catalogById.get(id)
}

// --- Codegen brief relevance -----------------------------------------------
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

/** Does `query` plausibly target this venue? Matches the venue id or name, any of
 *  its provider symbol examples, or an asset-class keyword — case-insensitive and
 *  whole-word (keeping `_` and `/` so EUR_USD / BTC/USD stay intact; multi-word
 *  phrases fall back to a substring test). Gates whether the venue's deep codegen
 *  brief is attached — the capability card is sent regardless. Empty query or
 *  unknown venue => false. */
export function venueMatchesQuery(venueId: string, query: string): boolean {
  const q = query.toLowerCase()
  if (!q.trim()) return false
  const venue = getVenue(venueId)
  if (!venue) return false
  const needles = [venueId.toLowerCase(), venue.name.toLowerCase()]
  for (const s of PROVIDERS[venueId]?.spec?.symbolExamples ?? []) needles.push(s.toLowerCase())
  for (const ac of venue.asset_classes) for (const w of ASSET_CLASS_SYNONYMS[ac] ?? [ac]) needles.push(w)
  const words = new Set(q.split(/[^a-z0-9/_]+/).filter(Boolean))
  return needles.some((n) => (n.includes(' ') ? q.includes(n) : words.has(n)))
}

// --- Facets, from connections_meta.json ------------------------------------

export const ASSET_CLASSES: AssetClass[] = (metaData as { asset_classes: AssetClass[] }).asset_classes

export const ASSET_CLASS_BY_ID = Object.fromEntries(ASSET_CLASSES.map((ac) => [ac.id, ac])) as Record<
  string,
  AssetClass
>

const instrumentVocab = (
  metaData as { meta: { vocabularies: { instrument_type: Record<string, string> } } }
).meta.vocabularies.instrument_type

function prettyLabel(id: string): string {
  return id.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

export const INSTRUMENT_TYPES: InstrumentType[] = Object.entries(instrumentVocab).map(([id, description]) => ({
  id,
  label: prettyLabel(id),
  description
}))

export const INSTRUMENT_TYPE_BY_ID = Object.fromEntries(INSTRUMENT_TYPES.map((it) => [it.id, it])) as Record<
  string,
  InstrumentType
>

/** Instrument types valid for the given selected asset classes (union). Empty
 *  selection => all instrument types. Used to suppress empty filter combos. */
export function validInstrumentTypesFor(assetClassIds: string[]): Set<string> {
  if (!assetClassIds.length) return new Set(INSTRUMENT_TYPES.map((i) => i.id))
  const valid = new Set<string>()
  for (const ac of ASSET_CLASSES) {
    if (assetClassIds.includes(ac.id)) ac.valid_instrument_types.forEach((t) => valid.add(t))
  }
  return valid
}

/** Capabilities that would match at least one venue given the other selected
 *  market facets. Empty asset/instrument selections => no extra constraint. */
export function validCapabilitiesFor(
  assetClassIds: string[],
  instrumentTypeIds: string[]
): Set<Capability> {
  const valid = new Set<Capability>()
  for (const cap of CAPABILITIES) {
    if (
      filterCatalog({
        assetClasses: assetClassIds,
        instrumentTypes: instrumentTypeIds,
        capabilities: [cap]
      }).length > 0
    ) {
      valid.add(cap)
    }
  }
  return valid
}

/**
 * Filter the catalog by primary facets. A venue matches when it covers ALL
 * selected asset classes AND ALL selected instrument types (set-membership, per
 * connections_meta.filter_model.principles).
 */
export function filterCatalog(opts: {
  assetClasses?: string[]
  instrumentTypes?: string[]
  capabilities?: Capability[]
}): CatalogVenue[] {
  const acs = opts.assetClasses ?? []
  const its = opts.instrumentTypes ?? []
  const caps = opts.capabilities ?? []
  return catalog.filter((v) => {
    const okAc = acs.every((a) => v.asset_classes.includes(a))
    const okIt = its.every((i) => v.instrument_types.includes(i))
    // Capability is a category facet: match ANY selected (data OR trading OR db).
    const okCap = caps.length === 0 || caps.some((c) => v.capabilities.includes(c))
    return okAc && okIt && okCap
  })
}
