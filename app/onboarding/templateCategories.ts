// THE TEMPLATE CATEGORIES — every built-in example, filed under what it is FOR.
//
// The onboarding's interests step (and Settings → General → Add examples) shows these
// as one big picker: a user ticks "Trading", "Games" and "Health" and gets a screen for
// each, filled with the examples of that category, instead of being handed all ~120
// widgets on ten screens whose names mean nothing to them yet.
//
// This module is the PURE half: which slug belongs where, in what order, and how a
// category's examples are laid out on its screen. The bytes (code, chat, covers) live
// in starterPackFiles.ts; the copy (names, blurbs, the first-widget idea) lives in i18n
// under `account.templateCategories.<id>`.
//
// The rules the pack test holds this to:
//   - every folder under starter/widgets AND starter/templates appears in EXACTLY one
//     category, so picking every category installs every example once, and adding a
//     template without filing it fails CI rather than silently never seeding;
//   - a category fits on one screen (MAX_PER_SCREEN) — a 20-tile screen is a mosaic of
//     postage stamps, not an example of anything.
//
// The slug order inside a category is the layout order: the first one gets the
// top-left slot, so lead with the example that sells the category best.

import type { StarterManifest, StarterPlacement } from '~/onboarding/starterPack'

/** The picker's sections, in display order. Copy: `account.templateCategories.groups.<id>`. */
export const CATEGORY_GROUPS = ['markets', 'live', 'everyday', 'play'] as const
export type CategoryGroup = (typeof CATEGORY_GROUPS)[number]

export interface TemplateCategory {
  /** Stable id: the i18n key, the persisted pick, the screen it becomes. */
  id: string
  group: CategoryGroup
  /** Lucide icon for the card and the build list. */
  icon: string
  /** The card's tint. A hex so it mixes with color-mix() like the theme accent. */
  hue: string
  /** Example slugs, best first — see the module comment. */
  slugs: readonly string[]
}

/**
 * Filed (so they stay in the store and the pack test still sees every folder once) but
 * never put on a new account's screens: their only public source refuses the widget
 * proxy's Cloudflare egress and allows no browser fallback, so on someone's first day
 * they render an error. Audited against production 2026-11-25:
 *   - bitmex-funding   BitMEX's CloudFront geo-block answers 403 (Switzerland included);
 *   - opensky-flights  OpenSky drops the proxy's ranges (504), CORS is its own origin only;
 *   - gdelt-news-map,
 *     world-headlines  GDELT rate-limits the shared ranges (429 every time), no CORS.
 * Take a slug out once its source answers again (or a non-Cloudflare relay exists).
 */
export const NOT_SEEDED: ReadonlySet<string> = new Set(['bitmex-funding', 'opensky-flights', 'gdelt-news-map', 'world-headlines'])

/** A category's examples that are actually installed, best first. */
export function seededSlugs(category: Pick<TemplateCategory, 'slugs'>): string[] {
  return category.slugs.filter((slug) => !NOT_SEEDED.has(slug))
}

/** More than this and the tiles stop being readable on a laptop screen. */
export const MAX_PER_SCREEN = 9

export const TEMPLATE_CATEGORIES: readonly TemplateCategory[] = [
  // ---- money & markets ------------------------------------------------------
  {
    id: 'trading',
    group: 'markets',
    icon: 'i-lucide-chart-candlestick',
    hue: '#10b981',
    slugs: ['kraken-orderbook', 'crypto-candles', 'kucoin-screener', 'ccxt-spread', 'hyperliquid-perps', 'lmax-fx']
  },
  {
    id: 'derivatives',
    group: 'markets',
    icon: 'i-lucide-chart-spline',
    hue: '#0ea5e9',
    slugs: ['deribit-options', 'bitmex-funding', 'bybit-open-interest', 'okx-basis', 'funding-rates']
  },
  {
    id: 'crypto',
    group: 'markets',
    icon: 'i-lucide-bitcoin',
    hue: '#f59e0b',
    slugs: [
      'crypto-heatmap',
      'trending-coins',
      'fear-greed',
      'defi-tvl',
      'stablecoins',
      'curve-peg',
      'jupiter-solana',
      'pancakeswap-tokens'
    ]
  },
  {
    id: 'predictions',
    group: 'markets',
    icon: 'i-lucide-vote',
    hue: '#8b5cf6',
    slugs: ['prediction-markets', 'kalshi-events', 'predictit-politics']
  },
  {
    id: 'finance',
    group: 'markets',
    icon: 'i-lucide-wallet',
    hue: '#14b8a6',
    slugs: ['net-worth', 'savings-goals', 'subscriptions', 'compound', 'loan-calc', 'split-bill', 'fx-converter', 'fx-rates', 'trade-republic']
  },

  // ---- live world -----------------------------------------------------------
  {
    id: 'realtime',
    group: 'live',
    icon: 'i-lucide-radio',
    hue: '#ef4444',
    slugs: ['earthquakes-map', 'opensky-flights', 'iss-tracker', 'gdelt-news-map', 'rain-radar', 'air-quality']
  },
  {
    id: 'weather',
    group: 'live',
    icon: 'i-lucide-cloud-sun',
    hue: '#38bdf8',
    slugs: ['weather-forecast', 'air-now', 'aurora', 'golden-hour', 'moon-phase']
  },
  {
    id: 'news',
    group: 'live',
    icon: 'i-lucide-newspaper',
    hue: '#64748b',
    slugs: ['world-headlines', 'hn-top', 'wiki-featured', 'on-this-day', 'space-news', 'arxiv-daily', 'lobsters']
  },
  {
    id: 'social',
    group: 'live',
    icon: 'i-lucide-messages-square',
    hue: '#3b82f6',
    slugs: ['bluesky-feed', 'mastodon-trends', 'hackernews-reader', 'lemmy-communities', 'devto-digest']
  },
  {
    id: 'places',
    group: 'live',
    icon: 'i-lucide-map-pinned',
    hue: '#22c55e',
    slugs: ['overpass-nearby', 'nominatim-places', 'nager-holidays', 'travel-log']
  },

  {
    id: 'space',
    group: 'live',
    icon: 'i-lucide-telescope',
    hue: '#6366f1',
    slugs: ['space-weather', 'launch-board', 'people-in-space', 'near-earth-objects']
  },
  {
    id: 'planet',
    group: 'live',
    icon: 'i-lucide-globe',
    hue: '#22c55e',
    slugs: ['eonet-events', 'grid-mix', 'river-gauges', 'marine-swell']
  },
  {
    id: 'curiosity',
    group: 'live',
    icon: 'i-lucide-sparkles',
    hue: '#ec4899',
    slugs: ['wiki-live-edits', 'inat-sightings', 'citybikes-live', 'art-roulette']
  },

  // ---- everyday -------------------------------------------------------------
  {
    id: 'productivity',
    group: 'everyday',
    icon: 'i-lucide-list-checks',
    hue: '#6366f1',
    slugs: [
      'todo',
      'kanban',
      'day-planner',
      'eisenhower',
      'notes-board',
      'sticky-notes',
      'countdowns',
      'reading-list',
      'meeting-cost'
    ]
  },
  {
    id: 'health',
    group: 'everyday',
    icon: 'i-lucide-heart-pulse',
    hue: '#f43f5e',
    slugs: ['water', 'sleep-log', 'breathe', 'meditate', 'fasting', 'pill-tracker', 'weight-trend']
  },
  {
    id: 'sports',
    group: 'everyday',
    icon: 'i-lucide-trophy',
    hue: '#f97316',
    slugs: ['football-scores', 'nba-scores', 'f1-standings', 'gym-log', 'run-log', 'hiit-timer', 'pushups']
  },
  {
    id: 'learning',
    group: 'everyday',
    icon: 'i-lucide-graduation-cap',
    hue: '#0891b2',
    slugs: ['word-of-day', 'capitals-quiz', 'deck-builder', 'math-sprint', 'periodic-table', 'typing-test']
  },
  {
    id: 'journal',
    group: 'everyday',
    icon: 'i-lucide-notebook-pen',
    hue: '#a855f7',
    slugs: ['one-line', 'daily-prompt', 'wins', 'dream-journal']
  },
  {
    id: 'tools',
    group: 'everyday',
    icon: 'i-lucide-wrench',
    hue: '#78716c',
    slugs: ['world-clock', 'time-zones', 'unit-converter', 'qr-maker', 'password-gen', 'tally']
  },

  // ---- play & create --------------------------------------------------------
  {
    id: 'games',
    group: 'play',
    icon: 'i-lucide-gamepad-2',
    hue: '#84cc16',
    slugs: ['snake', 'blocks', 'breakout', 'flap', 'cube-dash-3d', 'stack-3d', 'tilt-maze-3d']
  },
  {
    id: 'puzzles',
    group: 'play',
    icon: 'i-lucide-puzzle',
    hue: '#eab308',
    slugs: ['sudoku', 'minesweeper', 'klondike', 'five-letters', 'memory-match', 'connect-four']
  },
  {
    id: 'fun',
    group: 'play',
    icon: 'i-lucide-palette',
    hue: '#d946ef',
    slugs: ['sketch-pad', 'drum-pad', 'dice-3d', 'decision-wheel', 'color-palette', 'dad-jokes']
  },
  {
    id: 'experiments',
    group: 'play',
    icon: 'i-lucide-flask-conical',
    hue: '#06b6d4',
    slugs: ['api-playground', 'wikidata-explorer', 'world-bank-macro']
  }
]

/** Ticked when the picker opens, so "Build" is one click for someone who doesn't
 *  want to choose — and what a user who skips the whole setup gets, so nobody's
 *  first account is a blank canvas. One per section, the broadest of each. */
export const DEFAULT_CATEGORY_IDS: readonly string[] = ['trading', 'realtime', 'productivity', 'games']

const BY_ID = new Map(TEMPLATE_CATEGORIES.map((c) => [c.id, c]))

export function categoryById(id: string): TemplateCategory | undefined {
  return BY_ID.get(id)
}

/** The known ids among `ids`, de-duplicated, in CATALOGUE order — a persisted pick
 *  from an older build may name a category that no longer exists, and the screens
 *  should come out in the same order however the user clicked. */
export function normalizeCategoryIds(ids: readonly string[] | undefined): string[] {
  const wanted = new Set(ids ?? [])
  return TEMPLATE_CATEGORIES.filter((c) => wanted.has(c.id)).map((c) => c.id)
}

/** How many examples the given picks add — the picker's running total. */
export function countExamples(ids: readonly string[]): number {
  return normalizeCategoryIds(ids).reduce((n, id) => n + (BY_ID.has(id) ? seededSlugs(BY_ID.get(id)!).length : 0), 0)
}

// ---- layout -----------------------------------------------------------------

/**
 * Tile `n` boxes over one screen, gapless, in reading order.
 *
 * Justified rows: about 1.6 tiles across for every tile down (a landscape screen),
 * the extra tile of an uneven split going to the TOP rows so the lead examples get
 * the bigger slots. Three is special-cased to one tall lead plus two stacked beside
 * it — three slivers side by side waste a landscape screen.
 */
export function categoryGrid(n: number): Omit<StarterPlacement, 'slug'>[] {
  if (n <= 0) return []
  if (n === 3) {
    return [
      { fx: 0, fy: 0, fw: 0.5, fh: 1 },
      { fx: 0.5, fy: 0, fw: 0.5, fh: 0.5 },
      { fx: 0.5, fy: 0.5, fw: 0.5, fh: 0.5 }
    ]
  }
  const rows = Math.max(1, Math.round(Math.sqrt(n / 1.6)))
  const base = Math.floor(n / rows)
  const extra = n % rows
  const out: Omit<StarterPlacement, 'slug'>[] = []
  for (let r = 0; r < rows; r++) {
    const cols = base + (r < extra ? 1 : 0)
    for (let c = 0; c < cols; c++) {
      out.push({ fx: c / cols, fy: r / rows, fw: 1 / cols, fh: 1 / rows })
    }
  }
  return out
}

/**
 * The picks as a starter manifest — one screen per category, keyed by category id —
 * so the seeder assembles them exactly the way it assembles the hand-laid pack
 * (buildStarterScreens): missing folders skipped, asset stamps re-pointed.
 */
export function categoryManifest(ids: readonly string[]): StarterManifest {
  const screens: StarterManifest['screens'] = []
  for (const id of normalizeCategoryIds(ids)) {
    const category = BY_ID.get(id)!
    const slugs = seededSlugs(category).slice(0, MAX_PER_SCREEN)
    const grid = categoryGrid(slugs.length)
    screens.push({ key: id, widgets: slugs.map((slug, i) => ({ slug, ...grid[i]! })) })
  }
  return { workspace: { icon: '✨' }, screens }
}

// ---- example workspaces -----------------------------------------------------
//
// "Add examples" does not build one 20-screen workspace. The categories are grouped
// into a handful of THEMED workspaces (EXAMPLE_WORKSPACES), each holding the screens of
// the categories the user picked, so the sidebar reads like something a person arranged
// and each workspace can be added the moment it is saved.

export interface ExampleWorkspace {
  /** i18n: `account.starterPack.workspaces.<id>`. */
  id: string
  icon: string
  categories: readonly string[]
}

export const EXAMPLE_WORKSPACES: readonly ExampleWorkspace[] = [
  { id: 'trading', icon: '📈', categories: ['trading', 'derivatives'] },
  { id: 'crypto', icon: '🪙', categories: ['crypto', 'predictions'] },
  { id: 'money', icon: '💰', categories: ['finance'] },
  { id: 'world', icon: '🌍', categories: ['realtime', 'planet', 'space'] },
  { id: 'outdoors', icon: '⛅', categories: ['weather', 'places'] },
  { id: 'reading', icon: '📰', categories: ['news', 'social'] },
  { id: 'focus', icon: '🎯', categories: ['productivity', 'learning', 'journal'] },
  { id: 'body', icon: '💪', categories: ['health', 'sports'] },
  { id: 'play', icon: '🎮', categories: ['games', 'puzzles'] },
  { id: 'lab', icon: '🧪', categories: ['fun', 'curiosity', 'tools', 'experiments'] }
]

/** Hard limits a planned screen / workspace stays within. */
export const MAX_WIDGETS_PER_SCREEN = 6
export const MAX_SCREENS_PER_WORKSPACE = 8
/** A screen's complexity budget: heavy widgets weigh 2, everything else 1. */
const SCREEN_BUDGET = 7

/** Widgets that need room to be readable (maps, dense charts, 3D, canvases). They lead
 *  their screen — categoryGrid() gives the first slots the bigger tiles — and a screen
 *  holds fewer of them. */
export const HEAVY_SLUGS: ReadonlySet<string> = new Set([
  'kraken-orderbook', 'crypto-candles', 'crypto-heatmap', 'hyperliquid-perps', 'deribit-options',
  'earthquakes-map', 'opensky-flights', 'iss-tracker', 'gdelt-news-map', 'rain-radar', 'eonet-events',
  'overpass-nearby', 'travel-log', 'weather-forecast', 'kanban', 'day-planner',
  'cube-dash-3d', 'stack-3d', 'tilt-maze-3d', 'dice-3d', 'sketch-pad', 'periodic-table', 'sudoku'
])

export interface PlannedScreen {
  /** `<categoryId>` or `<categoryId>:<n>` when the category had to be split. */
  key: string
  categoryId: string
  /** 1-based part number, and how many parts the category became. */
  part: number
  parts: number
  slugs: string[]
}

const weight = (slug: string) => (HEAVY_SLUGS.has(slug) ? 2 : 1)

/** One category as 1..n balanced screens. Heavy widgets first, then dealt round-robin so
 *  each part leads with its heavy ones and no part exceeds the limits. */
function splitCategory(category: TemplateCategory): PlannedScreen[] {
  const ordered = seededSlugs(category).sort((a, b) => weight(b) - weight(a))
  const total = ordered.reduce((n, s) => n + weight(s), 0)
  const parts = Math.max(1, Math.ceil(ordered.length / MAX_WIDGETS_PER_SCREEN), Math.ceil(total / SCREEN_BUDGET))
  const buckets: string[][] = Array.from({ length: parts }, () => [])
  ordered.forEach((slug, i) => buckets[i % parts]!.push(slug))
  return buckets.map((slugs, i) => ({
    key: parts === 1 ? category.id : `${category.id}:${i + 1}`,
    categoryId: category.id,
    part: i + 1,
    parts,
    slugs
  }))
}

export interface PlannedWorkspace {
  id: string
  icon: string
  screens: PlannedScreen[]
}

/** The picks as themed workspaces, in catalogue order, empty themes dropped. */
export function planExampleWorkspaces(ids: readonly string[]): PlannedWorkspace[] {
  const picked = new Set(normalizeCategoryIds(ids))
  const out: PlannedWorkspace[] = []
  for (const ws of EXAMPLE_WORKSPACES) {
    const screens = ws.categories.filter((c) => picked.has(c)).flatMap((c) => splitCategory(BY_ID.get(c)!))
    if (screens.length) out.push({ id: ws.id, icon: ws.icon, screens })
  }
  return out
}

/** A planned workspace as a starter manifest (placements from categoryGrid). */
export function workspaceManifest(ws: PlannedWorkspace): StarterManifest {
  return {
    workspace: { icon: ws.icon },
    screens: ws.screens.map((screen) => {
      const grid = categoryGrid(screen.slugs.length)
      return { key: screen.key, widgets: screen.slugs.map((slug, i) => ({ slug, ...grid[i]! })) }
    })
  }
}
