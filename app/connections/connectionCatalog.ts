// The connection catalog: the static, declarative list of every venue we know
// about, enriched from connections_venues.json. It drives the browsable +
// filterable catalog UI. Most venues are `coming_soon`; a venue is only truly
// connectable ("available") when its catalog status is 'available' AND an
// executable adapter exists in the provider registry (./providers).
//
// connections_meta.json supplies the faceted vocabulary (asset classes ×
// instrument types) the filter UI is built from.

import { PROVIDERS } from '~/connections/providers'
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

/** Whether a venue is a market connector, database connector, social connector,
 *  service connector (browser/runtime tools rather than data feeds), or a
 *  crypto wallet tracked watch-only by its public address. */
export type VenueKind = 'market' | 'db' | 'social' | 'service' | 'wallet'

/** Top-level connections panel tabs. `apis` is not a venue kind — it browses the
 *  keyless Public APIs directory (see public_apis_directory.json), whose entries
 *  are individual APIs rather than connectable venues. */
export const CONNECTIONS_TABS = ['finance', 'wallets', 'services', 'socials', 'data', 'apis'] as const
export type ConnectionsTab = (typeof CONNECTIONS_TABS)[number]

export function isConnectionsTab(s: string): s is ConnectionsTab {
  return (CONNECTIONS_TABS as readonly string[]).includes(s)
}

/** The venue that stands in for the whole keyless public-API directory. Its detail
 *  view (docs) is reachable from the APIs tab, so it belongs to that tab too. */
export const PUBLIC_APIS_VENUE_ID = 'public_apis'
/** Catalog capability facets — a market venue may carry several (market data + trading, etc.). */
export type Capability =
  | 'market_data'
  | 'trading'
  | 'economic_data'
  | 'news'
  | 'db_sql'
  | 'db_nosql'
  | 'db_vector'
  | 'db_sheet'
  | 'social_feed'
  | 'social_search'
  | 'web_browser'
  | 'web_scraping'
  | 'web_search'
  | 'open_data'
  | 'observability'
  | 'payments'
  | 'wallet_tracking'

export type DbType = 'sql' | 'nosql' | 'vector' | 'sheet'

/** External link surfaced in the venue detail UI (label + URL from JSON). */
export interface VenueLink {
  url: string
  label: string
}

/** Optional outbound links for a venue — all labels and URLs come from JSON. */
export interface VenueLinks {
  /** Provider homepage — top-right icon in the venue detail header. */
  website?: VenueLink
  /** Shown in the add-connection form (e.g. provider portal to create an API key). */
  apiKey?: VenueLink
  /** Shown in the documentation section header. */
  officialDocs?: VenueLink
}

/** A venue exactly as authored in connections_venues.json. */
export interface RawVenue {
  id: string
  name: string
  /** 'market' (brokers/exchanges/data), 'db', 'social', or 'service'. Default 'market'. */
  kind?: VenueKind
  /** The venue's primary type — drives its badge/avatar tint. */
  venue_type: string
  /** Additional provider types this venue ALSO matches in the type filter (a venue
   *  is one point in the catalog, so it still appears once — e.g. Telegram is
   *  primarily `messaging` but also shows under `community`). */
  extraVenueTypes?: string[]
  /** Order execution supported (true) or data-only feed (false). Default false for market venues. */
  trading?: boolean
  /** Headlines, sentiment, or news-wire feeds (in addition to market/economic data). */
  news?: boolean
  /** Keyword search across the platform (social venues) — adds the `social_search`
   *  facet on top of the always-present `social_feed`. */
  search?: boolean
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
  /** SQL / NoSQL / vector bucket for db connectors (defaults from connectivity when omitted). */
  dbType?: DbType
  /** Blockchains this venue reaches (wallet connectors today — see the `chain`
   *  vocabulary). Every wallet is `kind: wallet`, `venue_type: wallet`, `global`
   *  and `rest`, so before this the Wallets tab had literally nothing to filter
   *  on; the chain set is what actually separates them (Solana vs the EVM set). */
  chains?: string[]
  /** How the wallet is reached: browser extension, mobile app, hardware device. */
  walletTypes?: string[]
  /** Extra lowercase needles for venueMatchesQuery, so a prompt that never names
   *  the venue can still pull its codegen brief (e.g. "holidays" → the Public
   *  APIs directory). Single words match whole-word; phrases match substring. */
  keywords?: string[]
  auth: VenueAuth
}

/** A venue with derived runtime fields (resolved logo URL + real availability). */
export interface CatalogVenue extends RawVenue {
  kind: VenueKind
  /** Derived capability facets for filters and list badges. */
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
export const CAPABILITIES: Capability[] = [
  'trading',
  'market_data',
  'economic_data',
  'news',
  'payments',
  'db_sql',
  'db_nosql',
  'db_vector',
  'db_sheet',
  'social_feed',
  'social_search',
  'web_browser',
  'web_scraping',
  'web_search',
  'open_data',
  'observability',
  'wallet_tracking'
]

/** Capabilities that hide market asset/instrument facets when exclusively selected. */
export const DB_CAPABILITIES = new Set<Capability>(['db_sql', 'db_nosql', 'db_vector', 'db_sheet'])

/** Capabilities exclusive to social venues (drive the Socials tab facet). */
export const SOCIAL_CAPABILITIES_SET = new Set<Capability>(['social_feed', 'social_search'])

/** Capabilities exclusive to service venues (runtime/browser/scraping/search/open-data tools). */
export const SERVICE_CAPABILITIES_SET = new Set<Capability>([
  'web_browser',
  'web_scraping',
  'web_search',
  'open_data',
  'observability'
])

/** Capabilities exclusive to wallet venues (watch-only address tracking). */
export const WALLET_CAPABILITIES_SET = new Set<Capability>(['wallet_tracking'])

export function isDbCapability(cap: Capability): boolean {
  return DB_CAPABILITIES.has(cap)
}

export function isSocialCapability(cap: Capability): boolean {
  return SOCIAL_CAPABILITIES_SET.has(cap)
}

/** Catalog filter groups — shared dot + icon tints for facet titles and venue list traits. */
export type CatalogFacetGroup =
  | 'asset_class'
  | 'instrument_type'
  | 'venue_type'
  | 'capability'
  | 'connectivity'
  | 'region'
  | 'chain'
  | 'wallet_type'

export const CATALOG_FACET_COLORS: Record<CatalogFacetGroup, { dot: string; icon: string; chip: string }> = {
  asset_class: {
    dot: 'bg-emerald-500',
    icon: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
    chip: 'border-emerald-500/50 text-muted'
  },
  instrument_type: {
    dot: 'bg-amber-500',
    icon: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
    chip: 'border-amber-500/50 text-muted'
  },
  venue_type: {
    dot: 'bg-sky-500',
    icon: 'bg-sky-500/15 text-sky-600 dark:text-sky-400',
    chip: 'border-sky-500/50 text-muted'
  },
  capability: {
    dot: 'bg-violet-500',
    icon: 'bg-violet-500/15 text-violet-600 dark:text-violet-400',
    chip: 'border-violet-500/50 text-muted'
  },
  connectivity: {
    dot: 'bg-rose-500',
    icon: 'bg-rose-500/15 text-rose-600 dark:text-rose-400',
    chip: 'border-rose-500/50 text-muted'
  },
  region: {
    dot: 'bg-teal-500',
    icon: 'bg-teal-500/15 text-teal-600 dark:text-teal-400',
    chip: 'border-teal-500/50 text-muted'
  },
  chain: {
    dot: 'bg-indigo-500',
    icon: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400',
    chip: 'border-indigo-500/50 text-muted'
  },
  wallet_type: {
    dot: 'bg-orange-500',
    icon: 'bg-orange-500/15 text-orange-600 dark:text-orange-400',
    chip: 'border-orange-500/50 text-muted'
  }
}

/** Per-capability label i18n key + badge classes, shared by the catalog UI. */
export const CAPABILITY_BADGES: Record<Capability, { labelKey: string; class: string }> = {
  market_data: { labelKey: 'connections.catalog.capabilities.market_data', class: 'bg-info/15 text-info' },
  trading: { labelKey: 'connections.catalog.capabilities.trading', class: 'bg-success/15 text-success' },
  economic_data: { labelKey: 'connections.catalog.capabilities.economic_data', class: 'bg-info/15 text-info' },
  news: { labelKey: 'connections.catalog.capabilities.news', class: 'bg-info/15 text-info' },
  db_sql: { labelKey: 'connections.catalog.capabilities.db_sql', class: 'bg-warning/15 text-warning' },
  db_nosql: { labelKey: 'connections.catalog.capabilities.db_nosql', class: 'bg-warning/15 text-warning' },
  db_vector: { labelKey: 'connections.catalog.capabilities.db_vector', class: 'bg-warning/15 text-warning' },
  db_sheet: { labelKey: 'connections.catalog.capabilities.db_sheet', class: 'bg-warning/15 text-warning' },
  social_feed: { labelKey: 'connections.catalog.capabilities.social_feed', class: 'bg-primary/15 text-primary' },
  social_search: { labelKey: 'connections.catalog.capabilities.social_search', class: 'bg-primary/15 text-primary' },
  web_browser: { labelKey: 'connections.catalog.capabilities.web_browser', class: 'bg-primary/15 text-primary' },
  web_scraping: { labelKey: 'connections.catalog.capabilities.web_scraping', class: 'bg-primary/15 text-primary' },
  web_search: { labelKey: 'connections.catalog.capabilities.web_search', class: 'bg-primary/15 text-primary' },
  open_data: { labelKey: 'connections.catalog.capabilities.open_data', class: 'bg-primary/15 text-primary' },
  observability: {
    labelKey: 'connections.catalog.capabilities.observability',
    class: 'bg-primary/15 text-primary'
  },
  payments: { labelKey: 'connections.catalog.capabilities.payments', class: 'bg-success/15 text-success' },
  wallet_tracking: { labelKey: 'connections.catalog.capabilities.wallet_tracking', class: 'bg-success/15 text-success' }
}

/** i18n keys for facet tooltip descriptions in the connections catalog UI. */
export function capabilityDescriptionKey(cap: Capability): string {
  return `connections.catalog.descriptions.capabilities.${cap}`
}

export function capabilityLabelKey(cap: Capability): string {
  return `connections.catalog.capabilities.${cap}`
}

export function assetClassDescriptionKey(id: string): string {
  return `connections.catalog.descriptions.assetClasses.${id}`
}

export function instrumentTypeDescriptionKey(id: string): string {
  return `connections.catalog.descriptions.instrumentTypes.${id}`
}

export function venueTypeDescriptionKey(id: string): string {
  return `connections.catalog.descriptions.venueTypes.${id}`
}

export function venueTypeLabelKey(id: string): string {
  return `connections.catalog.venueTypes.${id}`
}

export function connectivityLabelKey(id: string): string {
  return `connections.catalog.connectivityTypes.${id}`
}

export function connectivityDescriptionKey(id: string): string {
  return `connections.catalog.descriptions.connectivity.${id}`
}

export function regionLabelKey(id: string): string {
  return `connections.catalog.regions.${id}`
}

export function regionDescriptionKey(id: string): string {
  return `connections.catalog.descriptions.regions.${id}`
}

export function chainLabelKey(id: string): string {
  return `connections.catalog.chains.${id}`
}

export function chainDescriptionKey(id: string): string {
  return `connections.catalog.descriptions.chains.${id}`
}

export function walletTypeLabelKey(id: string): string {
  return `connections.catalog.walletTypes.${id}`
}

export function walletTypeDescriptionKey(id: string): string {
  return `connections.catalog.descriptions.walletTypes.${id}`
}

/** Infer db bucket from explicit dbType or connectivity hints. */
function resolveDbType(v: RawVenue): DbType {
  if (v.dbType) return v.dbType
  if (v.connectivity.includes('driver') && v.id === 'qdrant') return 'vector'
  if (v.connectivity.includes('sql')) return 'sql'
  return 'sql'
}

function dbCapability(dbType: DbType): Capability {
  if (dbType === 'nosql') return 'db_nosql'
  if (dbType === 'vector') return 'db_vector'
  // A spreadsheet is tabular like SQL but has no query language, so it gets its
  // own facet rather than promising `db_sql` the venue cannot honour.
  if (dbType === 'sheet') return 'db_sheet'
  return 'db_sql'
}

function deriveCapabilities(v: RawVenue): Capability[] {
  if (v.kind === 'db') return [dbCapability(resolveDbType(v))]
  if (v.kind === 'social') {
    const caps: Capability[] = ['social_feed']
    if (v.search) caps.push('social_search')
    return caps
  }
  if (v.kind === 'service') {
    if (v.venue_type === 'browser_service') return ['web_browser']
    if (v.venue_type === 'scraping_service') return ['web_scraping']
    if (v.venue_type === 'search_service') return ['web_search']
    if (v.venue_type === 'weather_service') return ['open_data']
    if (v.venue_type === 'geo_service') return ['open_data']
    if (v.venue_type === 'open_data') return ['open_data']
    if (v.venue_type === 'knowledge_service') return ['open_data']
    // A research dataset behind a key (ACLED) is still an open-data source to a
    // filter: same facet as the keyless ones, or it carries no capability at all.
    if (v.venue_type === 'data_service') return ['open_data']
    if (v.venue_type === 'news_service') return ['news']
    if (v.venue_type === 'observability') return ['observability']
    // Reuses 'open_data': from the catalog's point of view, a user-configured
    // bring-your-own API is another arbitrary/open data source, same badge as the
    // keyless open-data services above — even though (unlike those) it's keyed
    // and per-connection.
    if (v.venue_type === 'custom_api_service') return ['open_data']
    return []
  }
  if (v.kind === 'wallet') return ['wallet_tracking']
  // Payments venues live on the Finance tab but carry no market feed — money
  // movement, not prices — so they get their own facet instead of `market_data`.
  if (v.venue_type === 'payments') return ['payments']
  const caps: Capability[] = []
  if (v.trading) caps.push('trading')
  caps.push('market_data')
  if (!v.trading) caps.push('economic_data')
  if (v.news) caps.push('news')
  return caps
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
  market_data: 'i-lucide-candlestick-chart',
  trading: 'i-lucide-arrow-left-right',
  economic_data: 'i-lucide-landmark',
  news: 'i-lucide-newspaper',
  db_sql: 'i-lucide-table',
  db_nosql: 'i-lucide-files',
  db_vector: 'i-lucide-sparkles',
  db_sheet: 'i-lucide-sheet',
  social_feed: 'i-lucide-message-square',
  social_search: 'i-lucide-search',
  web_browser: 'i-lucide-globe-2',
  web_scraping: 'i-lucide-radar',
  web_search: 'i-lucide-scan-search',
  open_data: 'i-lucide-database-zap',
  observability: 'i-lucide-activity',
  payments: 'i-lucide-credit-card',
  wallet_tracking: 'i-lucide-wallet'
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

export const CONNECTIVITY_ICONS: Record<string, string> = {
  rest: 'i-lucide-arrow-right-left',
  websocket: 'i-lucide-radio',
  fix: 'i-lucide-git-commit-horizontal',
  grpc: 'i-lucide-binary',
  socket: 'i-lucide-cable',
  sql: 'i-lucide-table',
  mongodb: 'i-lucide-files',
  driver: 'i-lucide-cpu',
  sdk: 'i-lucide-package',
  graphql: 'i-lucide-share-2',
  oauth: 'i-lucide-key-round',
  on_chain: 'i-lucide-link-2'
}

export const CHAIN_ICONS: Record<string, string> = {
  bitcoin: 'i-lucide-bitcoin',
  ethereum: 'i-lucide-diamond',
  base: 'i-lucide-circle',
  arbitrum: 'i-lucide-triangle',
  optimism: 'i-lucide-circle-dot',
  polygon: 'i-lucide-pentagon',
  gnosis: 'i-lucide-hexagon',
  zksync: 'i-lucide-shield-check',
  starknet: 'i-lucide-star',
  bnb: 'i-lucide-square',
  solana: 'i-lucide-waves',
  cosmos: 'i-lucide-atom'
}

export const WALLET_TYPE_ICONS: Record<string, string> = {
  extension: 'i-lucide-puzzle',
  mobile: 'i-lucide-smartphone',
  hardware: 'i-lucide-usb'
}

export const REGION_ICONS: Record<string, string> = {
  global: 'i-lucide-globe',
  US: 'i-lucide-flag',
  EU: 'i-lucide-euro',
  UK: 'i-lucide-pound-sterling',
  global_ex_us: 'i-lucide-globe-lock',
  on_chain: 'i-lucide-link-2'
}

export const VENUE_TYPE_ICONS: Record<string, string> = {
  broker: 'i-lucide-building-2',
  prop_trading_firm: 'i-lucide-briefcase',
  exchange: 'i-lucide-repeat',
  dex: 'i-lucide-link-2',
  prediction_exchange: 'i-lucide-target',
  data_provider: 'i-lucide-line-chart',
  data_service: 'i-lucide-flask-conical',
  aggregator: 'i-lucide-network',
  database: 'i-lucide-database',
  spreadsheet: 'i-lucide-sheet',
  analytics: 'i-lucide-bar-chart-3',
  payments: 'i-lucide-credit-card',
  messaging: 'i-lucide-send',
  social_network: 'i-lucide-at-sign',
  video_platform: 'i-lucide-play',
  music_platform: 'i-lucide-music',
  fitness_platform: 'i-lucide-activity',
  community: 'i-lucide-users',
  browser_service: 'i-lucide-globe-2',
  scraping_service: 'i-lucide-radar',
  search_service: 'i-lucide-scan-search',
  weather_service: 'i-lucide-cloud-sun',
  geo_service: 'i-lucide-map-pin',
  open_data: 'i-lucide-database-zap',
  knowledge_service: 'i-lucide-book-open',
  news_service: 'i-lucide-newspaper',
  observability: 'i-lucide-activity',
  custom_api_service: 'i-lucide-plug',
  wallet: 'i-lucide-wallet'
}

/** Display order for the provider-type facet chips. */
const VENUE_TYPE_ORDER = [
  'broker',
  'exchange',
  'dex',
  'prediction_exchange',
  'data_provider',
  'data_service',
  'aggregator',
  'prop_trading_firm',
  'payments',
  'wallet',
  'database',
  'spreadsheet',
  'analytics',
  'messaging',
  'social_network',
  'video_platform',
  'music_platform',
  'fitness_platform',
  'community',
  'browser_service',
  'scraping_service',
  'search_service',
  'weather_service',
  'geo_service',
  'open_data',
  'knowledge_service',
  'news_service',
  'observability',
  'custom_api_service'
] as const

export interface InstrumentType {
  id: string
  label: string
  description: string
}

export interface VenueType {
  id: string
  label: string
  description: string
}

// Logo assets are bundled by Vite; the glob hands back hashed URLs keyed by file
// path. We map relative path (and basename as fallback) -> url so the JSON can
// reference logos by filename or nested path; missing logos resolve to null.
const logoUrls = import.meta.glob('../assets/connections/logos/**/*.{png,svg,jpg,jpeg,webp}', {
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

/**
 * BUILT ON FIRST USE, not at import.
 *
 * This module is reachable from the boot path several ways over (the panel
 * behaviour coordinator, the widget runtime's connection lookup, deep links), so
 * whatever it does at module scope is paid by every boot — and it was enriching,
 * Intl-sorting and indexing several hundred venues before the first frame, for a
 * catalogue nothing on that frame reads. The work is unchanged; only WHEN it runs
 * is. Every reader goes through the two accessors below.
 */
let _catalog: CatalogVenue[] | null = null
let _catalogById: Map<string, CatalogVenue> | null = null

function catalog(): CatalogVenue[] {
  if (_catalog) return _catalog
  _catalog = rawVenues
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
  return _catalog
}

function catalogById(): Map<string, CatalogVenue> {
  if (_catalogById) return _catalogById
  _catalogById = new Map(catalog().map((v) => [v.id, v]))
  return _catalogById
}

export function getCatalog(): CatalogVenue[] {
  return catalog()
}

export function getVenue(id: string): CatalogVenue | undefined {
  return catalogById().get(id)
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
  const venue = getVenue(venueId)
  if (!venue) return false
  const needles = [venueId.toLowerCase(), venue.name.toLowerCase()]
  for (const s of PROVIDERS[venueId]?.spec?.symbolExamples ?? []) needles.push(s.toLowerCase())
  for (const ac of venue.asset_classes) for (const w of ASSET_CLASS_SYNONYMS[ac] ?? [ac]) needles.push(w)
  // Non-market venues (databases, vector stores, social) have no asset classes, so without
  // this they could only match their own id/name — see VENUE_KIND_SYNONYMS.
  for (const w of VENUE_KIND_SYNONYMS[venue.kind ?? ''] ?? []) needles.push(w)
  // Authored per-venue needles (service venues mostly) — see RawVenue.keywords.
  for (const w of venue.keywords ?? []) needles.push(w.toLowerCase())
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

const FACET_ACRONYMS = new Set(['cfd', 'etp', 'dex'])

function prettyLabel(id: string): string {
  if (FACET_ACRONYMS.has(id)) return id.toUpperCase()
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

const venueTypeVocab = (
  metaData as { meta: { vocabularies: { venue_type: Record<string, string> } } }
).meta.vocabularies.venue_type

export const VENUE_TYPES: VenueType[] = VENUE_TYPE_ORDER.filter((id) => id in venueTypeVocab).map((id) => ({
  id,
  label: prettyLabel(id),
  description: venueTypeVocab[id] ?? ''
}))

export const VENUE_TYPE_BY_ID = Object.fromEntries(VENUE_TYPES.map((vt) => [vt.id, vt])) as Record<
  string,
  VenueType
>

// The two SECONDARY facets the schema's filter_model has always declared but the
// UI never built (connections_meta.meta.filter_model.secondary_facets). They cut
// across every venue kind — a transport and a jurisdiction exist for a broker, a
// database and a wallet alike — so unlike the market facets they are offered on
// every tab, and the UI hides whichever one does not discriminate within a tab.

const connectivityVocab = (
  metaData as { meta: { vocabularies: { connectivity: Record<string, string> } } }
).meta.vocabularies.connectivity

const regionVocab = (
  metaData as { meta: { vocabularies: { region: Record<string, string> } } }
).meta.vocabularies.region

/** One transport a venue speaks (rest, websocket, fix, …). */
export interface ConnectivityType {
  id: string
  label: string
  description: string
}

/** One market/jurisdiction a venue serves (global, US, on_chain, …). */
export interface Region {
  id: string
  label: string
  description: string
}

/** Labels the acronym-ish transports and region codes read the way people write
 *  them; prettyLabel would render 'rest' as "Rest" and 'US' as "US" by accident. */
const CONNECTIVITY_LABELS: Record<string, string> = {
  rest: 'REST',
  websocket: 'WebSocket',
  fix: 'FIX',
  grpc: 'gRPC',
  sql: 'SQL',
  mongodb: 'MongoDB',
  sdk: 'SDK',
  graphql: 'GraphQL',
  oauth: 'OAuth',
  on_chain: 'On-chain'
}

const REGION_LABELS: Record<string, string> = {
  global: 'Global',
  US: 'US',
  EU: 'EU',
  UK: 'UK',
  global_ex_us: 'Global ex-US',
  on_chain: 'On-chain'
}

export const CONNECTIVITY_TYPES: ConnectivityType[] = Object.entries(connectivityVocab).map(
  ([id, description]) => ({ id, label: CONNECTIVITY_LABELS[id] ?? prettyLabel(id), description })
)

export const CONNECTIVITY_TYPE_BY_ID = Object.fromEntries(
  CONNECTIVITY_TYPES.map((c) => [c.id, c])
) as Record<string, ConnectivityType>

export const REGIONS: Region[] = Object.entries(regionVocab).map(([id, description]) => ({
  id,
  label: REGION_LABELS[id] ?? prettyLabel(id),
  description
}))

export const REGION_BY_ID = Object.fromEntries(REGIONS.map((r) => [r.id, r])) as Record<string, Region>

// Wallet facets. Every wallet connector is identical on every facet above —
// kind=wallet, venue_type=wallet, region=global, connectivity=rest, and a single
// `wallet_tracking` capability — so the Wallets tab had no way to narrow itself.
// These two are what actually differ: the chains a wallet reaches, and how it is
// reached (extension / mobile app / hardware device).

const chainVocab = (
  metaData as { meta: { vocabularies: { chain: Record<string, string> } } }
).meta.vocabularies.chain

const walletTypeVocab = (
  metaData as { meta: { vocabularies: { wallet_type: Record<string, string> } } }
).meta.vocabularies.wallet_type

/** One blockchain a venue can read (wallet connectors today). */
export interface Chain {
  id: string
  label: string
  description: string
}

/** How a wallet connector is reached (extension / mobile / hardware). */
export interface WalletType {
  id: string
  label: string
  description: string
}

/** Chain names are brands, not snake_case ids — prettyLabel would render
 *  'zksync' as "Zksync" and 'optimism' as the chain's old name. */
const CHAIN_LABELS: Record<string, string> = {
  bitcoin: 'Bitcoin',
  ethereum: 'Ethereum',
  base: 'Base',
  arbitrum: 'Arbitrum',
  optimism: 'OP Mainnet',
  polygon: 'Polygon',
  gnosis: 'Gnosis',
  zksync: 'zkSync Era',
  starknet: 'Starknet',
  bnb: 'BNB Smart Chain',
  solana: 'Solana',
  cosmos: 'Cosmos'
}

export const CHAINS: Chain[] = Object.entries(chainVocab).map(([id, description]) => ({
  id,
  label: CHAIN_LABELS[id] ?? prettyLabel(id),
  description
}))

export const CHAIN_BY_ID = Object.fromEntries(CHAINS.map((c) => [c.id, c])) as Record<string, Chain>

export const WALLET_TYPES: WalletType[] = Object.entries(walletTypeVocab).map(([id, description]) => ({
  id,
  label: prettyLabel(id),
  description
}))

export const WALLET_TYPE_BY_ID = Object.fromEntries(WALLET_TYPES.map((w) => [w.id, w])) as Record<
  string,
  WalletType
>

/** Whether a venue belongs on the given panel tab. */
export function venueMatchesTab(v: CatalogVenue, tab: ConnectionsTab): boolean {
  switch (tab) {
    case 'finance':
      return v.kind === 'market'
    case 'wallets':
      return v.kind === 'wallet'
    case 'data':
      return v.kind === 'db'
    case 'socials':
      return v.kind === 'social'
    case 'services':
      return v.kind === 'service'
    // The APIs tab browses directory ENTRIES, not venues. Only the venue that owns
    // the directory belongs there, so opening its docs from that tab survives (the
    // panel closes a venue detail the active tab does not contain).
    case 'apis':
      return v.id === PUBLIC_APIS_VENUE_ID
  }
}

/** The tab a venue lives on. The inverse of venueMatchesTab, for the paths that
 *  have a venue and need the shelf it sits on — chiefly `/?connectors=binance`,
 *  which has to select the venue AND switch to the tab that contains it (the
 *  panel closes a detail its active tab does not include). */
export function tabForVenue(v: CatalogVenue): ConnectionsTab {
  if (v.id === PUBLIC_APIS_VENUE_ID) return 'apis'
  switch (v.kind) {
    case 'wallet':
      return 'wallets'
    case 'db':
      return 'data'
    case 'social':
      return 'socials'
    case 'service':
      return 'services'
    default:
      return 'finance'
  }
}

/** The connectivity/region options that actually occur among a tab's venues. A
 *  facet with fewer than two distinct values cannot narrow anything (every
 *  database is `global`), so the UI drops the group entirely rather than showing
 *  a lone chip that filters nothing. */
export function tabSecondaryFacets(tab: ConnectionsTab): {
  connectivity: ConnectivityType[]
  regions: Region[]
} {
  const venues = catalog().filter((v) => venueMatchesTab(v, tab))
  return {
    connectivity: discriminating(CONNECTIVITY_TYPES, venues, (v) => v.connectivity),
    regions: discriminating(REGIONS, venues, (v) => v.region)
  }
}

/**
 * The wallet facets present on a tab, same "must be able to split it" rule.
 * Kept separate from tabSecondaryFacets because connectivity/region are the two
 * the schema calls secondary_facets; these are wallet-specific but the lookup is
 * data-driven, so tagging any other venue with `chains` surfaces them there too.
 */
export function tabWalletFacets(tab: ConnectionsTab): { chains: Chain[]; walletTypes: WalletType[] } {
  const venues = catalog().filter((v) => venueMatchesTab(v, tab))
  return {
    chains: discriminating(CHAINS, venues, (v) => v.chains ?? []),
    walletTypes: discriminating(WALLET_TYPES, venues, (v) => v.walletTypes ?? [])
  }
}

/** Options that occur among `venues`, or [] when fewer than two do — one chip
 *  every venue carries is a dead control, so the UI drops the whole group. */
function discriminating<T extends { id: string }>(
  options: T[],
  venues: CatalogVenue[],
  values: (v: CatalogVenue) => string[]
): T[] {
  const present = new Set(venues.flatMap(values))
  const hits = options.filter((o) => present.has(o.id))
  return hits.length > 1 ? hits : []
}

/** Provider types that belong to the Socials tab. */
const SOCIAL_VENUE_TYPE_IDS = new Set([
  'messaging',
  'social_network',
  'video_platform',
  'music_platform',
  'fitness_platform',
  'community'
])

/** Provider types that belong to the Services tab. */
const SERVICE_VENUE_TYPE_IDS = new Set([
  'browser_service',
  'scraping_service',
  'search_service',
  'weather_service',
  'geo_service',
  'open_data',
  'knowledge_service',
  'news_service',
  'observability',
  // Both are `kind: 'service'` venues (ACLED, Custom API). A venue type missing
  // from its tab's set is unreachable by the Provider-type filter there.
  'data_service',
  'custom_api_service'
])

/** Provider types that belong to the Data tab — user-owned stores plus the BI /
 *  product-analytics platforms queried the same way. */
const DATA_VENUE_TYPE_IDS = new Set(['database', 'spreadsheet', 'analytics'])

/** Market venue types shown on the Finance tab (database → Data, socials → Socials, wallet → Wallets). */
export const FINANCE_VENUE_TYPES: VenueType[] = VENUE_TYPES.filter(
  (vt) =>
    !DATA_VENUE_TYPE_IDS.has(vt.id) &&
    vt.id !== 'wallet' &&
    !SOCIAL_VENUE_TYPE_IDS.has(vt.id) &&
    !SERVICE_VENUE_TYPE_IDS.has(vt.id)
)

/** Provider types shown on the Socials tab. */
export const SOCIAL_VENUE_TYPES: VenueType[] = VENUE_TYPES.filter((vt) => SOCIAL_VENUE_TYPE_IDS.has(vt.id))

/** Provider types shown on the Services tab. */
export const SERVICE_VENUE_TYPES: VenueType[] = VENUE_TYPES.filter((vt) => SERVICE_VENUE_TYPE_IDS.has(vt.id))

/** Capability facets for the Finance tab — excludes database, social, service and wallet buckets. */
export const FINANCE_CAPABILITIES = CAPABILITIES.filter(
  (c) =>
    !DB_CAPABILITIES.has(c) &&
    !SOCIAL_CAPABILITIES_SET.has(c) &&
    !SERVICE_CAPABILITIES_SET.has(c) &&
    !WALLET_CAPABILITIES_SET.has(c)
)

/** Capability facets for the Data tab — database buckets only. */
export const DATA_CAPABILITIES = CAPABILITIES.filter((c) => DB_CAPABILITIES.has(c))

/** Capability facets for the Socials tab — social buckets only. */
export const SOCIAL_CAPABILITIES = CAPABILITIES.filter((c) => SOCIAL_CAPABILITIES_SET.has(c))

/** Capability facets for the Services tab — service-exclusive buckets plus news
 *  (news_service venues share the finance `news` facet without removing it from Finance). */
export const SERVICE_CAPABILITIES: Capability[] = [
  ...CAPABILITIES.filter((c) => SERVICE_CAPABILITIES_SET.has(c)),
  'news'
]

/** Capability facets for the Wallets tab. */
export const WALLET_CAPABILITIES = CAPABILITIES.filter((c) => WALLET_CAPABILITIES_SET.has(c))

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

/** The secondary (cross-cutting) selections, threaded through the valid*For
 *  helpers so a chosen transport or region can also grey out the primary chips it
 *  makes impossible. Optional everywhere for backwards compatibility. */
export interface SecondarySelection {
  connectivity?: string[]
  regions?: string[]
  chains?: string[]
  walletTypes?: string[]
}

/** Provider types that would match at least one venue given the other facets. */
export function validVenueTypesFor(
  assetClassIds: string[],
  instrumentTypeIds: string[],
  capabilities: Capability[] = [],
  tab?: ConnectionsTab,
  secondary: SecondarySelection = {}
): Set<string> {
  const valid = new Set<string>()
  const venueTypes =
    tab === 'finance' ? FINANCE_VENUE_TYPES
    : tab === 'socials' ? SOCIAL_VENUE_TYPES
    : tab === 'services' ? SERVICE_VENUE_TYPES
    : tab === 'data' || tab === 'wallets' || tab === 'apis' ? []
    : VENUE_TYPES
  for (const vt of venueTypes) {
    if (
      filterCatalog({
        ...secondary,
        assetClasses: assetClassIds,
        instrumentTypes: instrumentTypeIds,
        capabilities,
        venueTypes: [vt.id],
        tab
      }).length > 0
    ) {
      valid.add(vt.id)
    }
  }
  return valid
}

/** Capabilities that would match at least one venue given the other selected
 *  market facets. Empty asset/instrument selections => no extra constraint. */
export function validCapabilitiesFor(
  assetClassIds: string[],
  instrumentTypeIds: string[],
  venueTypeIds: string[] = [],
  tab?: ConnectionsTab,
  secondary: SecondarySelection = {}
): Set<Capability> {
  const valid = new Set<Capability>()
  const capabilities =
    tab === 'finance' ? FINANCE_CAPABILITIES
    : tab === 'socials' ? SOCIAL_CAPABILITIES
    : tab === 'services' ? SERVICE_CAPABILITIES
    : tab === 'data' ? DATA_CAPABILITIES
    : tab === 'wallets' ? WALLET_CAPABILITIES
    : tab === 'apis' ? []
    : CAPABILITIES
  for (const cap of capabilities) {
    if (
      filterCatalog({
        ...secondary,
        assetClasses: assetClassIds,
        instrumentTypes: instrumentTypeIds,
        venueTypes: venueTypeIds,
        capabilities: [cap],
        tab
      }).length > 0
    ) {
      valid.add(cap)
    }
  }
  return valid
}

/** Transports that would still match a venue given every other selection. */
export function validConnectivityFor(opts: CatalogFilter = {}): Set<string> {
  const valid = new Set<string>()
  for (const c of tabSecondaryFacets(opts.tab ?? 'finance').connectivity) {
    if (filterCatalog({ ...opts, connectivity: [c.id] }).length > 0) valid.add(c.id)
  }
  return valid
}

/** Regions that would still match a venue given every other selection. */
export function validRegionsFor(opts: CatalogFilter = {}): Set<string> {
  const valid = new Set<string>()
  for (const r of tabSecondaryFacets(opts.tab ?? 'finance').regions) {
    if (filterCatalog({ ...opts, regions: [r.id] }).length > 0) valid.add(r.id)
  }
  return valid
}

/** Chains that would still match a venue given every other selection. */
export function validChainsFor(opts: CatalogFilter = {}): Set<string> {
  const valid = new Set<string>()
  for (const c of tabWalletFacets(opts.tab ?? 'wallets').chains) {
    if (filterCatalog({ ...opts, chains: [c.id] }).length > 0) valid.add(c.id)
  }
  return valid
}

/** Wallet types that would still match a venue given every other selection. */
export function validWalletTypesFor(opts: CatalogFilter = {}): Set<string> {
  const valid = new Set<string>()
  for (const w of tabWalletFacets(opts.tab ?? 'wallets').walletTypes) {
    if (filterCatalog({ ...opts, walletTypes: [w.id] }).length > 0) valid.add(w.id)
  }
  return valid
}

export interface CatalogFilter {
  assetClasses?: string[]
  instrumentTypes?: string[]
  venueTypes?: string[]
  capabilities?: Capability[]
  /** Transports the venue speaks — ANY match (rest, websocket, fix, …). */
  connectivity?: string[]
  /** Markets/jurisdictions the venue serves — ANY match (global, US, on_chain, …). */
  regions?: string[]
  /** Blockchains the venue reaches — ANY match (ethereum, solana, …). */
  chains?: string[]
  /** How a wallet is reached — ANY match (extension, mobile, hardware). */
  walletTypes?: string[]
  tab?: ConnectionsTab
}

/**
 * Filter the catalog by primary facets. A venue matches when it covers ALL
 * selected asset classes AND ALL selected instrument types (set-membership, per
 * connections_meta.filter_model.principles). Capability, venue type, connectivity
 * and region match ANY selected value (union) — a venue speaking REST *or*
 * WebSocket satisfies a selection of both, which is how someone browsing
 * transports actually reads it.
 */
export function filterCatalog(opts: CatalogFilter): CatalogVenue[] {
  const acs = opts.assetClasses ?? []
  const its = opts.instrumentTypes ?? []
  const vts = opts.venueTypes ?? []
  const caps = opts.capabilities ?? []
  const conn = opts.connectivity ?? []
  const regs = opts.regions ?? []
  const chains = opts.chains ?? []
  const wtypes = opts.walletTypes ?? []
  return catalog().filter((v) => {
    if (opts.tab && !venueMatchesTab(v, opts.tab)) return false
    const okAc = acs.every((a) => v.asset_classes.includes(a))
    const okIt = its.every((i) => v.instrument_types.includes(i))
    // A venue matches ANY selected type — against its primary type or any of its
    // extra types. It's still one row in `catalog`, so it's never duplicated.
    const okVt =
      vts.length === 0 || vts.some((t) => t === v.venue_type || (v.extraVenueTypes ?? []).includes(t))
    const okCap = caps.length === 0 || caps.some((c) => v.capabilities.includes(c))
    const okConn = conn.length === 0 || conn.some((c) => v.connectivity.includes(c))
    const okReg = regs.length === 0 || regs.some((r) => v.region.includes(r))
    const okChain = chains.length === 0 || chains.some((c) => (v.chains ?? []).includes(c))
    const okWtype = wtypes.length === 0 || wtypes.some((w) => (v.walletTypes ?? []).includes(w))
    return okAc && okIt && okVt && okCap && okConn && okReg && okChain && okWtype
  })
}

export interface CrossTabMatches {
  tab: ConnectionsTab
  venues: CatalogVenue[]
}

/** Venues on tabs OTHER than `tab` whose name or id matches `query`, grouped in
 *  panel tab order. Powers the panel-wide search: facets are tab-scoped, so only
 *  the query narrows these groups. Empty query → no groups. */
export function searchOtherTabs(tab: ConnectionsTab, query: string): CrossTabMatches[] {
  const q = query.trim().toLocaleLowerCase()
  if (!q) return []
  const byTab = new Map<ConnectionsTab, CatalogVenue[]>()
  for (const v of catalog()) {
    if (venueMatchesTab(v, tab)) continue
    if (!v.name.toLocaleLowerCase().includes(q) && !v.id.toLocaleLowerCase().includes(q)) continue
    const owner = tabForVenue(v)
    const bucket = byTab.get(owner)
    if (bucket) bucket.push(v)
    else byTab.set(owner, [v])
  }
  return CONNECTIONS_TABS.filter((t) => byTab.has(t)).map((t) => ({ tab: t, venues: byTab.get(t)! }))
}
