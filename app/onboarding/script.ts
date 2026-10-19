// The onboarding script: what the robot asks, and where it walks the user next.
//
// Two acts, one continuous flow (see OnboardingTour.vue):
//   1. TERMINAL — a CRT prompt where the robot asks four questions. Every answer
//      is applied to real app state the moment it lands (useOnboardingApply), so
//      the app visibly repaints while the conversation is still going.
//   2. TOUR — the robot leaves the terminal, docks to a corner and walks the user
//      through the chrome, opening and closing the real panels as it goes.
//
// Copy lives in i18n (`account.onboarding.*`); identity, anchors and the panels a
// stop drives live here so the script stays one readable thing.

/** What the robot collected. Persisted so a replayed tour can greet by name.
 *  The interview asks only what changes the experience — name, colour, language;
 *  `countryCode`, `spoken` and `picks` are no longer collected but stay in the
 *  shape so answers saved by earlier versions keep loading (the finale still
 *  shows them when present). */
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
}

export function emptyAnswers(): OnboardingAnswers {
  return { name: '', color: null, countryCode: null, locale: null, spoken: [], picks: {} }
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

// ---- act 1: the color swatches -------------------------------------------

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
  icon: string
  /** Preferred side for the robot's speech bubble relative to the spotlight.
   *  'auto' takes whichever side has the most room — for chrome the user can
   *  move (the toolbar docks to any edge), where no fixed side is right. */
  side: 'top' | 'bottom' | 'left' | 'right' | 'auto'
  /** Stops that hand the mic back: the robot asks a question and reacts to the
   *  pick. Choice ids resolve to i18n under `tour.<id>.ask.*`. No shipped stop
   *  asks anymore — the questions cut into the walkthrough itself — but the
   *  spotlight keeps the machinery for stops that may want it again. */
  ask?: readonly string[]
}

/** Panels the tour can drive — mirrors the boolean composables in ui-chrome.
 *  Not every one gets a stop: Reputation, Store and Kwami are here so the stage can
 *  CLOSE them, which is what keeps a stray open panel out of the walkthrough. */
export type PanelKey =
  | 'library' | 'connectors' | 'copilot' | 'kwami'
  | 'marketplace' | 'store' | 'community' | 'themes' | 'settings'
  | 'account' | 'reputation' | 'monitor'

/** Selector for a header panel toggle (HeaderPanels.vue stamps these). */
export function panelAnchor(id: PanelKey): string {
  return `[data-panel-toggle="${id}"]`
}

export const TOUR_STOPS: readonly TourStop[] = [
  {
    id: 'canvas',
    anchor: '[data-tour="canvas"]',
    icon: 'i-lucide-layout-dashboard',
    side: 'bottom'
  },
  {
    id: 'workspaces',
    anchor: '[data-tour="rail"]',
    icon: 'i-lucide-briefcase',
    side: 'right'
  },
  {
    id: 'library',
    anchor: panelAnchor('library'),
    panel: 'library',
    icon: 'i-lucide-box',
    side: 'left'
  },
  {
    id: 'connections',
    anchor: panelAnchor('connectors'),
    panel: 'connectors',
    icon: 'i-lucide-plug',
    side: 'left'
  },
  {
    id: 'copilot',
    anchor: panelAnchor('copilot'),
    panel: 'copilot',
    icon: 'i-lucide-sparkles',
    side: 'left'
  },
  {
    id: 'marketplace',
    anchor: panelAnchor('marketplace'),
    panel: 'marketplace',
    icon: 'i-lucide-store',
    side: 'left'
  },
  {
    id: 'community',
    anchor: panelAnchor('community'),
    panel: 'community',
    icon: 'i-lucide-users',
    side: 'left'
  },
  {
    id: 'themes',
    anchor: panelAnchor('themes'),
    panel: 'themes',
    icon: 'i-lucide-swatch-book',
    side: 'left'
  }
]
