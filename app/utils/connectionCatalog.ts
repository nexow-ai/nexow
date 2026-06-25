// The connection catalog: the static, declarative list of every venue we know
// about, enriched from connections_venues.json. It drives the browsable +
// filterable catalog UI. Most venues are `coming_soon`; a venue is only truly
// connectable ("available") when its catalog status is 'available' AND an
// executable adapter exists in the provider registry (./providers).
//
// connections_meta.json supplies the faceted vocabulary (asset classes ×
// instrument types) the filter UI is built from.

import type { ConnectionScope } from './connectionTypes'
import { PROVIDERS } from './providers'
import venuesData from '~/assets/connections/connections_venues.json'
import metaData from '~/assets/connections/connections_meta.json'

/** A connect-form field a venue collects (besides being declarative for the UI). */
export interface AuthField {
  key: string
  label: string
  type?: 'text' | 'select' | 'password'
  placeholder?: string
  optional?: boolean
  options?: { label: string; value: string }[]
}

export interface VenueAuth {
  fields: AuthField[]
  /** Demo/live split this venue supports, if any. */
  environments?: { value: 'demo' | 'live'; label: string }[]
  multiAccount?: boolean
}

/** A venue exactly as authored in connections_venues.json. */
export interface RawVenue {
  id: string
  name: string
  venue_type: string
  access: 'trading' | 'market_data' | 'both'
  region: string[]
  connectivity: string[]
  asset_classes: string[]
  instrument_types: string[]
  notes?: string
  instrument_types_notes?: string
  status: 'available' | 'coming_soon'
  logo: string | null
  docs: string[]
  scope: ConnectionScope
  auth: VenueAuth
}

/** A venue with derived runtime fields (resolved logo URL + real availability). */
export interface CatalogVenue extends RawVenue {
  logoUrl: string | null
  /** Connectable now: declared available AND a registry adapter exists. */
  available: boolean
}

export interface AssetClass {
  id: string
  name: string
  description: string
  valid_instrument_types: string[]
  cross_reference?: string
}

export interface InstrumentType {
  id: string
  label: string
  description: string
}

// Logo assets are bundled by Vite; the glob hands back hashed URLs keyed by file
// path. We map basename -> url so the JSON can reference logos by filename and
// missing logos resolve to null (the UI shows a monogram placeholder).
const logoUrls = import.meta.glob('../assets/connections/logos/*.png', {
  eager: true,
  query: '?url',
  import: 'default'
}) as Record<string, string>

const logoByFile: Record<string, string> = {}
for (const [path, url] of Object.entries(logoUrls)) {
  const file = path.split('/').pop()
  if (file) logoByFile[file] = url
}

const rawVenues = (venuesData as { venues: RawVenue[] }).venues

const catalog: CatalogVenue[] = rawVenues.map((v) => ({
  ...v,
  logoUrl: v.logo ? (logoByFile[v.logo] ?? null) : null,
  available: v.status === 'available' && !!PROVIDERS[v.id]
}))

const catalogById = new Map(catalog.map((v) => [v.id, v]))

export function getCatalog(): CatalogVenue[] {
  return catalog
}

export function getVenue(id: string): CatalogVenue | undefined {
  return catalogById.get(id)
}

// --- Facets, from connections_meta.json ------------------------------------

export const ASSET_CLASSES: AssetClass[] = (metaData as { asset_classes: AssetClass[] }).asset_classes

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

/**
 * Filter the catalog by primary facets. A venue matches when it covers ALL
 * selected asset classes AND ALL selected instrument types (set-membership, per
 * connections_meta.filter_model.principles).
 */
export function filterCatalog(opts: { assetClasses?: string[]; instrumentTypes?: string[] }): CatalogVenue[] {
  const acs = opts.assetClasses ?? []
  const its = opts.instrumentTypes ?? []
  return catalog.filter((v) => {
    const okAc = acs.every((a) => v.asset_classes.includes(a))
    const okIt = its.every((i) => v.instrument_types.includes(i))
    return okAc && okIt
  })
}
