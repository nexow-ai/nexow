// THE TEMPLATE REGISTRY — `widget_templates` (0136), read by the client.
//
// One row per starter slug, pointing at the official account's marketplace listing for
// it. Two surfaces read it, and both go through this module so they cannot disagree
// about what "the templates" are:
//
//   Seeding the examples (useStarterPack — onboarding, Settings → Browse examples)
//   needs only the POINTERS: which asset each bundled slug means in this database.
//   That is fetchTemplateRefs.
//
//   The Marketplace's Templates tab needs the CATALOGUE: every enabled row with its
//   listing embedded, in the registry's order. That is fetchTemplateCatalogue, and
//   everything below it — the shelves, how a listing is filed onto one, the search.
//
// The Templates tab is the phone app's (nexow-mobile, features/widgets/templates): the
// same select, the same twelve shelves in the same order, the same filing rules and the
// same search. Keep the two in step — a template must not sit on "Markets" on the phone
// and on "Tools" here.
//
// NOT the onboarding categories (app/onboarding/templateCategories.ts). Those file the
// BUNDLED folders by slug into ~23 screens to seed; these file the PUBLISHED listings by
// their own category and tags into twelve shelves to browse. Same widgets, two menus.

import type { SupabaseClient } from '@supabase/supabase-js'
import { parseAssetMedia } from '~/marketplace/assetTypes'
import type { Database } from '~/types/database.types'

// ---- shelves ------------------------------------------------------------------

/** The Templates tab's shelves, in display order. `slug` is what a listing published
 *  straight into a shelf carries as `category`; labels are i18n
 *  `marketplace.templates.categories.<slug>`. `hue` is an OKLCH hue, the unit the
 *  marketplace's filter chips take (`--chip-hue`). */
export const TEMPLATE_SHELVES = [
  { slug: 'productivity', icon: 'i-lucide-list-checks', hue: 275 },
  { slug: 'habits-health', icon: 'i-lucide-heart-pulse', hue: 350 },
  { slug: 'journal', icon: 'i-lucide-notebook-pen', hue: 305 },
  { slug: 'money', icon: 'i-lucide-wallet', hue: 150 },
  { slug: 'markets', icon: 'i-lucide-chart-candlestick', hue: 185 },
  { slug: 'games', icon: 'i-lucide-gamepad-2', hue: 130 },
  { slug: 'sport', icon: 'i-lucide-trophy', hue: 50 },
  { slug: 'news', icon: 'i-lucide-newspaper', hue: 25 },
  { slug: 'weather-world', icon: 'i-lucide-cloud-sun', hue: 225 },
  { slug: 'learning', icon: 'i-lucide-graduation-cap', hue: 85 },
  { slug: 'tools', icon: 'i-lucide-wrench', hue: 250 },
  { slug: 'fun', icon: 'i-lucide-party-popper', hue: 325 }
] as const

export type TemplateShelf = (typeof TEMPLATE_SHELVES)[number]['slug']

const SHELF_BY_SLUG = new Map<string, (typeof TEMPLATE_SHELVES)[number]>(TEMPLATE_SHELVES.map((s) => [s.slug, s]))

export function templateShelf(slug: TemplateShelf): (typeof TEMPLATE_SHELVES)[number] {
  return SHELF_BY_SLUG.get(slug)!
}

function shelfFromSlug(raw: string): TemplateShelf | null {
  return SHELF_BY_SLUG.get(raw)?.slug ?? null
}

/** i18n key of a shelf's name. */
export function templateShelfLabelKey(slug: TemplateShelf): string {
  return `marketplace.templates.categories.${slug}`
}

/** Templates the menu never shows, whatever the registry says. */
export const HIDDEN_TEMPLATE_SLUGS: ReadonlySet<string> = new Set(['kalshi-events'])

/** The free-text categories seen in the catalogue, and the shelf each goes on. */
const CATEGORY_SHELVES: Readonly<Record<string, TemplateShelf>> = {
  utility: 'tools',
  utilities: 'tools',
  weather: 'weather-world',
  science: 'weather-world',
  monitoring: 'weather-world',
  markets: 'markets',
  trading: 'markets',
  analytics: 'markets',
  economy: 'markets',
  productivity: 'productivity',
  reference: 'learning',
  data: 'learning',
  news: 'news',
  social: 'news',
  fun: 'fun'
}

/** Tag words and the shelf each suggests, for a template whose category says nothing
 *  ("other", or empty). A keyword matches a whole tag or a word of one, so "prediction
 *  markets" finds markets but "time" does not find "timeline". */
const TAG_SHELVES: readonly (readonly [readonly string[], TemplateShelf])[] = [
  [['habit', 'habits', 'health', 'fitness', 'sleep', 'water', 'meditation'], 'habits-health'],
  [['journal', 'diary', 'mood', 'gratitude'], 'journal'],
  [['budget', 'expenses', 'expense', 'money', 'savings', 'finance'], 'money'],
  [['crypto', 'stocks', 'fx', 'trading', 'markets', 'perpetuals', 'defi'], 'markets'],
  [['game', 'games', 'puzzle', 'quiz', 'trivia'], 'games'],
  [['sport', 'sports', 'football', 'soccer', 'nba', 'f1', 'running'], 'sport'],
  [['news', 'headlines', 'politics'], 'news'],
  [['weather', 'forecast', 'earthquakes', 'flights', 'climate', 'map'], 'weather-world'],
  [['learning', 'wikipedia', 'history', 'reading', 'education', 'language'], 'learning'],
  [['todo', 'notes', 'calendar', 'timer', 'pomodoro', 'planning'], 'productivity'],
  [['fun', 'meme', 'jokes', 'playground'], 'fun'],
  [['tools', 'converter', 'calculator', 'clock', 'geocoding'], 'tools']
]

/**
 * The shelf a template goes on.
 *
 * A category that already names a shelf wins — a template published for this menu says
 * where it goes. Otherwise the catalogue's free-text categories are mapped, then the
 * tags are read (a tag naming a shelf first, then the keywords), and what is left is a
 * tool.
 */
export function templateShelfFor(category: string | null | undefined, tags: readonly string[] = []): TemplateShelf {
  const raw = (category ?? '').trim().toLowerCase()
  const explicit = shelfFromSlug(raw)
  if (explicit) return explicit
  const mapped = Object.hasOwn(CATEGORY_SHELVES, raw) ? CATEGORY_SHELVES[raw] : undefined
  if (mapped) return mapped

  const clean = tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean)
  for (const tag of clean) {
    const shelf = shelfFromSlug(tag)
    if (shelf) return shelf
  }
  for (const tag of clean) {
    const words = new Set([tag, ...tag.split(/[^a-z0-9]+/)])
    for (const [keywords, shelf] of TAG_SHELVES) {
      if (keywords.some((keyword) => words.has(keyword))) return shelf
    }
  }
  return 'tools'
}

// ---- one template ---------------------------------------------------------------

/** One template of the menu: a `widget_templates` row and the listing it points at.
 *  Installing one is an ordinary marketplace install of `assetId`. */
export interface WidgetTemplate {
  /** Owned by the repo's starter folder; stable across republishes. */
  slug: string
  assetId: string
  rootId: string
  version: number
  sort: number
  starter: boolean
  title: string
  description: string
  /** The listing's own category, as published. */
  rawCategory: string
  tags: string[]
  /** The venues it reads from. */
  connectors: string[]
  shelf: TemplateShelf
  priceUsdc: number
  /** The listing's cover — the first PICTURE of its gallery — or null. `payload` (and
   *  the thumbnail in it) is not a client's to read, so the gallery is the only picture
   *  the registry has. */
  thumbnail: string | null
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

const int = (value: unknown, fallback = 0): number => {
  const n = typeof value === 'number' ? value : Number.parseInt(text(value), 10)
  return Number.isFinite(n) ? Math.trunc(n) : fallback
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string' && !!x) : []

/** A registry row with its listing embedded as `asset`, or null when the listing is
 *  missing, not a widget, or hidden from the menu. */
export function parseTemplateRow(row: unknown): WidgetTemplate | null {
  if (!isObject(row)) return null
  const slug = text(row.slug)
  const asset = isObject(row.asset) ? row.asset : null
  const assetId = text(row.asset_id) || text(asset?.id)
  if (!slug || !assetId || !asset) return null
  if (HIDDEN_TEMPLATE_SLUGS.has(slug)) return null
  const kind = text(asset.kind)
  if (kind && kind !== 'widget') return null

  const rawCategory = text(asset.category)
  const tags = strings(asset.tags)
  const cover = parseAssetMedia(asset.media).find((media) => media.type === 'image')
  const price = typeof asset.price_usdc === 'number' ? asset.price_usdc : Number.parseFloat(text(asset.price_usdc))
  return {
    slug,
    assetId,
    rootId: text(row.root_id) || assetId,
    version: int(row.version, 1),
    sort: int(row.sort),
    starter: row.starter === true,
    title: text(asset.title).trim() || slug,
    description: text(asset.description).trim(),
    rawCategory,
    tags,
    connectors: strings(asset.connectors),
    shelf: templateShelfFor(rawCategory, tags),
    priceUsdc: Number.isFinite(price) ? price : 0,
    thumbnail: cover?.url ?? null
  }
}

/** Rows as templates, in the registry's order: `sort`, then slug, so two templates
 *  sharing a sort keep one order across reads. A slug appears once. */
export function parseTemplateRows(rows: unknown): WidgetTemplate[] {
  if (!Array.isArray(rows)) return []
  const parsed = rows.map(parseTemplateRow).filter((t): t is WidgetTemplate => !!t)
  parsed.sort((a, b) => a.sort - b.sort || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
  const seen = new Set<string>()
  return parsed.filter((t) => (seen.has(t.slug) ? false : (seen.add(t.slug), true)))
}

/**
 * The templates on `shelf` (all of them for null) that match `query`.
 *
 * Every word of the query has to be found, in any of the title, the description, a tag,
 * the listing's own category, or the shelf — its slug, or its name in the reader's
 * language through `shelfLabel`.
 */
export function filterTemplates(
  templates: readonly WidgetTemplate[],
  opts: { shelf?: TemplateShelf | null; query?: string; shelfLabel?: (shelf: TemplateShelf) => string } = {}
): WidgetTemplate[] {
  const words = (opts.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  return templates.filter((t) => {
    if (opts.shelf && t.shelf !== opts.shelf) return false
    if (!words.length) return true
    const haystack = [t.title, t.description, ...t.tags, t.rawCategory, t.shelf, opts.shelfLabel?.(t.shelf) ?? '']
      .join('\n')
      .toLowerCase()
    return words.every((word) => haystack.includes(word))
  })
}

// ---- reads ----------------------------------------------------------------------

/** Presentation columns only: `payload` is the product, and not the client's to read. */
export const TEMPLATE_CATALOGUE_SELECT =
  'slug, asset_id, root_id, version, sort, starter, '
  + 'asset:marketplace_assets(id, kind, title, description, category, subcategory, tags, connectors, media, price_usdc)'

export interface TemplateRef {
  slug: string
  asset_id: string
  root_id: string
  version: number
}

/**
 * slug → the asset it means IN THIS DATABASE, for every enabled row (starter or not:
 * the onboarding categories draw on the template library too). Undefined when the
 * registry is empty or unreadable — callers fall back to the ids bundled with the pack.
 */
export async function fetchTemplateRefs(supabase: SupabaseClient<Database>): Promise<Map<string, TemplateRef> | undefined> {
  const { data } = await supabase
    .from('widget_templates')
    .select('slug, asset_id, root_id, version')
    .eq('enabled', true)
  if (!data?.length) return undefined
  return new Map(data.map((row) => [row.slug, row]))
}

/**
 * The Templates tab's catalogue: every enabled row with its listing embedded through
 * the row's one foreign key, in the registry's order. Both tables are public reads, so
 * this works signed out; installing is what needs more. Throws when the read fails.
 */
export async function fetchTemplateCatalogue(supabase: SupabaseClient<Database>): Promise<WidgetTemplate[]> {
  // The generated types carry no relationship for widget_templates, so the embed is
  // not something the typed builder can spell; the rows are validated by the parser.
  const { data, error } = await (supabase as unknown as SupabaseClient)
    .from('widget_templates')
    .select(TEMPLATE_CATALOGUE_SELECT)
    .eq('enabled', true)
    .order('sort')
    .order('slug')
  if (error) throw error
  return parseTemplateRows(data)
}
