// The onboarding script: what the robot asks, and where it walks the user next.
//
// Two acts, one continuous flow (see OnboardingTour.vue):
//   1. SETUP — a few clicks, no typing required: a colour and a language (each applied
//      to real app state the moment it is tapped, so the app repaints under the
//      dialog — useOnboardingApply), then a big grid of example categories. The picks
//      become an Examples workspace, one screen per category (useStarterPack).
//   2. TOUR — the robot docks beside the real chrome and walks the user through it,
//      opening and closing the real panels as it goes.
//
// Copy lives in i18n (`account.onboarding.*`); identity, anchors and the panels a
// stop drives live here so the script stays one readable thing.

import type { SettingsTab } from '~/composables/settings/useSettings'
import type { LibraryPanelTab } from '~/composables/library/useWidgetLibrary'

/** What the setup collected. Persisted so a replayed tour can greet by name.
 *  The setup asks only what changes the experience — name, colour, language, and
 *  which example categories to install; `countryCode`, `spoken` and `picks` are no
 *  longer collected but stay in the shape so answers saved by earlier versions keep
 *  loading (the finale still shows them when present). */
export interface OnboardingAnswers {
  name: string
  /** Favorite color as a hex string — becomes the theme accent + profile accent. */
  color: string | null
  /** ISO 3166-1 alpha-2, or null. Legacy — the interview no longer asks. */
  countryCode: string | null
  /** App locale the robot switches to (must be one of the built locales). */
  locale: string | null
  /** Other languages. Legacy — the interview no longer asks. */
  spoken: string[]
  /** Tour-stop picks. Legacy — the tour no longer asks; steers the starter
   *  widget when an old record has them (see starterPrompt). */
  picks: Record<string, string>
  /** The example categories picked at setup (templateCategories ids). Optional:
   *  records saved before the picker existed don't have it. Steers the first-widget
   *  idea the send-off offers. */
  categories?: string[]
}

export function emptyAnswers(): OnboardingAnswers {
  return { name: '', color: null, countryCode: null, locale: null, spoken: [], picks: {}, categories: [] }
}

export function isOnboardingAnswers(v: unknown): v is OnboardingAnswers {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return (
    typeof o.name === 'string'
    && (o.color === null || typeof o.color === 'string')
    && (o.countryCode === null || typeof o.countryCode === 'string')
    && (o.locale === null || typeof o.locale === 'string')
    && Array.isArray(o.spoken)
    // `picks` was added after the first release — tolerate records saved without it
    // rather than throwing the whole (still perfectly good) answer set away.
    && (o.picks === undefined || (typeof o.picks === 'object' && o.picks !== null && !Array.isArray(o.picks)))
    && (o.categories === undefined || (Array.isArray(o.categories) && o.categories.every(c => typeof c === 'string')))
  )
}

// ---- the starter widget --------------------------------------------------

/** i18n key parts for the widget prompt the finale offers to build, derived from
 *  what the user said at the Library and Connections stops. Both fall back, so a
 *  user who skipped every question still gets a sensible first widget. */
export interface StarterSeed { shape: string, subject: string }

const SHAPES = new Set(['charts', 'feeds', 'surprise'])
const SUBJECTS = new Set(['crypto', 'stocks', 'data'])

export function starterSeed(picks: Record<string, string> | undefined): StarterSeed {
  const shape = picks?.library
  const subject = picks?.connections
  return {
    shape: shape && SHAPES.has(shape) ? shape : 'charts',
    subject: subject && SUBJECTS.has(subject) ? subject : 'crypto'
  }
}

// ---- act 1: the colour swatches ------------------------------------------

/** Offered as chips on the color question. Any hex the user types wins over these;
 *  the labels come from i18n (`account.onboarding.colors.<id>`). */
export interface ColorChoice { id: string, hex: string }

export const COLOR_CHOICES: readonly ColorChoice[] = [
  { id: 'emerald', hex: '#10b981' },
  { id: 'teal', hex: '#14b8a6' },
  { id: 'sky', hex: '#0ea5e9' },
  { id: 'indigo', hex: '#6366f1' },
  { id: 'violet', hex: '#8b5cf6' },
  { id: 'fuchsia', hex: '#d946ef' },
  { id: 'rose', hex: '#f43f5e' },
  { id: 'amber', hex: '#f59e0b' },
  { id: 'lime', hex: '#84cc16' }
]

/** #rgb / #rrggbb → normalized #rrggbb, or null when it isn't a color. */
export function normalizeHex(input: string): string | null {
  const s = input.trim().replace(/^#/, '')
  if (/^[0-9a-f]{3}$/i.test(s)) {
    return `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`.toLowerCase()
  }
  if (/^[0-9a-f]{6}$/i.test(s)) return `#${s.toLowerCase()}`
  return null
}

/** Loose color parsing for the terminal: a hex, or one of the chip names in
 *  either the current locale or English (people type "blue", not "#0ea5e9"). */
export function parseColorInput(input: string, aliases: Record<string, string>): string | null {
  const hex = normalizeHex(input)
  if (hex) return hex
  const key = input.trim().toLowerCase()
  if (!key) return null
  if (aliases[key]) return aliases[key]
  const chip = COLOR_CHOICES.find(c => c.id === key)
  return chip ? chip.hex : null
}

// ---- act 2: the tour ------------------------------------------------------

/** One stop on the guided tour. */
export interface TourStop {
  id: string
  /** CSS selector for the element to spotlight, or fallbacks tried in order. The
   *  first match that is actually on screen wins (a widget on a dormant screen
   *  doesn't count); a stop whose anchor is missing (panel button hidden, rail
   *  undocked) still narrates, with the bubble centred and no hole. */
  anchor: string | readonly string[]
  /** Panel to open on arrival and close on departure. Omitted for chrome that is
   *  always on screen (canvas, workspace rail). */
  panel?: PanelKey
  /** Tab to show inside `panel` — Settings (Themes is a Settings tab) or Widgets
   *  (Marketplace is a Widgets tab). The stage puts the user's own tab back when
   *  the tour ends. */
  tab?: SettingsTab | LibraryPanelTab
  icon: string
  /** A useShortcutConfig id: the bubble shows the user's own combo for it, so the
   *  tour doubles as a cheat sheet. */
  shortcut?: string
  /** Preferred side for the robot's speech bubble relative to the spotlight.
   *  'auto' takes whichever side has the most room — for chrome the user can
   *  move (the toolbar docks to any edge), where no fixed side is right. */
  side: 'top' | 'bottom' | 'left' | 'right' | 'auto'
}

/** Panels the tour can drive — mirrors the boolean composables in ui-chrome.
 *  Not every one gets a stop: Account is here so the stage can CLOSE it, which is
 *  what keeps a stray open panel out of the walkthrough. (Kwami, Reputation,
 *  Store, Themes, Monitor and Marketplace are tabs of Copilot / Account /
 *  Marketplace / Settings / Widgets now, so closing their host covers them.) */
export type PanelKey =
  | 'library' | 'connectors' | 'copilot'
  | 'community' | 'settings'
  | 'account'

/** Selector for a header panel toggle (HeaderPanels.vue stamps these). */
export function panelAnchor(id: PanelKey): string {
  return `[data-panel-toggle="${id}"]`
}

/** A panel stop's anchors: its own toggle first, then the merged "panels" trigger
 *  the header collapses every toggle into on narrow layouts (phones, a squeezed
 *  header) — without it those stops narrate with no spotlight at all. */
export function panelAnchors(id: PanelKey): readonly string[] {
  return [panelAnchor(id), '[data-panel-toggle="panels"]']
}

export const TOUR_STOPS: readonly TourStop[] = [
  {
    // Points at a real example when the setup installed some (the canvas otherwise):
    // "this is a widget" lands better next to one than over an empty screen.
    id: 'canvas',
    anchor: ['[data-widget-id] .widget-hdr', '[data-widget-id]', '[data-tour="canvas"]'],
    icon: 'i-lucide-layout-dashboard',
    shortcut: 'add-widget',
    side: 'bottom'
  },
  {
    id: 'screens',
    anchor: ['.chrome-tab-screen--active', '[data-tour="screen-tabs"]'],
    icon: 'i-lucide-layers',
    shortcut: 'next-screen',
    side: 'bottom'
  },
  {
    id: 'workspaces',
    anchor: '[data-tour="rail"]',
    icon: 'i-lucide-briefcase',
    side: 'right'
  },
  {
    // The dock and the toolbar are chrome the user can place on any edge, so the
    // bubble takes whichever side has room. Either may be hidden: the stop then
    // narrates centred.
    id: 'toolbar',
    anchor: ['[data-tour="dock"]', '[data-tour="toolbar"]'],
    icon: 'i-lucide-panel-bottom',
    shortcut: 'toggle-toolbar',
    side: 'auto'
  },
  {
    id: 'library',
    anchor: panelAnchors('library'),
    panel: 'library',
    icon: 'i-lucide-box',
    shortcut: 'toggle-library',
    side: 'left'
  },
  {
    // Marketplace is a tab of Widgets, so the spotlight lands on the Widgets toggle
    // and the stage opens Widgets on that tab — right after the Widgets stop, so the
    // walkthrough switches tabs rather than coming back to a panel it closed.
    id: 'marketplace',
    anchor: panelAnchors('library'),
    panel: 'library',
    tab: 'marketplace',
    icon: 'i-lucide-store',
    shortcut: 'toggle-marketplace',
    side: 'left'
  },
  {
    id: 'connections',
    anchor: panelAnchors('connectors'),
    panel: 'connectors',
    icon: 'i-lucide-plug',
    shortcut: 'toggle-connectors',
    side: 'left'
  },
  {
    id: 'copilot',
    anchor: panelAnchors('copilot'),
    panel: 'copilot',
    icon: 'i-lucide-sparkles',
    shortcut: 'toggle-copilot',
    side: 'left'
  },
  {
    id: 'community',
    anchor: panelAnchors('community'),
    panel: 'community',
    icon: 'i-lucide-users',
    shortcut: 'toggle-community',
    side: 'left'
  },
  {
    id: 'account',
    anchor: panelAnchors('account'),
    panel: 'account',
    icon: 'i-lucide-user-round',
    shortcut: 'toggle-account',
    side: 'left'
  },
  {
    // Themes is a tab of Settings, so the spotlight lands on the Settings toggle
    // and the stage opens Settings on that tab.
    id: 'themes',
    anchor: panelAnchors('settings'),
    panel: 'settings',
    tab: 'themes',
    icon: 'i-lucide-swatch-book',
    shortcut: 'toggle-themes',
    side: 'left'
  }
]
