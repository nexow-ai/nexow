// THE URL contract. Every addressable surface of the app — which panel is open,
// which sub-view inside it, which workspace and screen you are looking at, and
// which marketplace listing you are reading — is expressible as a query string,
// and every one of them round-trips: what you see is what a shared link reopens.
//
// The shape is one bare key per surface, named after the surface itself:
//
//   /?marketplace                open the Marketplace panel
//   /?connectors=binance         open Connections, focused on Binance
//   /?account=profile            open Account on the Profile tab
//   /?account=plans              open Account on the Plans tab
//   /?account=tokenPacks         legacy: open Account → Plans → Packs
//   /?reputation=history         open Reputation on the unlock log
//   /?store=purchases            open Store on the Purchases shelf
//   /?notifications              open the dock's notifications bubble
//   /?w=Forex&screen=Oanda       show the Forex workspace, Oanda screen
//   /?market=<asset-id>          open one marketplace listing
//
// Bare keys rather than `?panel=connectors&venue=binance` because these links are
// typed and pasted by people: `?connectors=binance` reads as what it does, several
// of them compose without a grammar (`/?w=Forex&marketplace=screen`), and a link
// that arrives with a key this build doesn't know is simply ignored rather than
// hijacking the one key everything shared.
//
// This module is PURE — no Vue, no router, no app state. The sync engine
// (composables/ui-chrome/useDeepLinks.ts) reads and writes through it, which is
// what makes the contract testable without mounting the app.

/** A Vue Router query, or anything shaped like one. */
export type DeepLinkQuery = Record<string, string | (string | null)[] | null | undefined>

/**
 * Panel ids that own a query key, in panel-strip order. These are the ids from
 * PANEL_ACTIONS — deliberately including `connectors`, whose id kept its old name
 * through the connectors→connections rename precisely so links like
 * `?connectors=binance` never broke.
 */
export const PANEL_KEYS = [
  'account',
  'reputation',
  'community',
  'marketplace',
  'store',
  'copilot',
  'library',
  'bots',
  'agents',
  'connectors',
  'themes',
  'settings'
] as const

export type PanelKey = (typeof PANEL_KEYS)[number]

/** Dock bubbles. Not panels — they are popovers anchored to the dock — but they
 *  are surfaces someone can be sent to, so they are addressable the same way. */
export const POPUP_KEYS = ['notifications', 'messages'] as const

export type PopupKey = (typeof POPUP_KEYS)[number]

/** Every key that opens a surface (panels + dock popups). */
export const SURFACE_KEYS = [...PANEL_KEYS, ...POPUP_KEYS] as const

export type SurfaceKey = (typeof SURFACE_KEYS)[number]

/** Which workspace is showing (name, slug or id). */
export const WORKSPACE_KEY = 'w'
/** Which screen inside it (name, slug, id or 1-based position). */
export const SCREEN_KEY = 'screen'
/** One marketplace listing, by asset id. */
export const MARKET_KEY = 'market'
/**
 * One live collaborative screen, by session id.
 *
 * A PLACE, not an intent: it names where you are, so it round-trips like `?w=`
 * rather than being acted on once and stripped. It carries no `?w=`/`?screen=`
 * of its own because a shared screen lives in the synthetic "Shared" workspace,
 * which the guest does not own and cannot name.
 *
 * The value is an opaque session id, never a name — two people can both have a
 * screen called "Oanda", and the link has to reach exactly one session. It is
 * also not a capability: RLS decides who may join, so a leaked link opens the
 * "you're not invited" card rather than the screen.
 */
export const COLLAB_KEY = 'collab'
/** What the open catalogue is searching for. */
export const SEARCH_KEY = 'q'

// There is deliberately no `?fullscreen`. Browser fullscreen can only be entered
// from a user gesture, so a link promising it would silently do nothing — the
// honest version of that feature is an app-level presentation mode, which does not
// exist yet.

/**
 * Keys that name something to DO rather than something to be.
 *
 * `/?widget=Chart` focuses a box and `/?signup` opens the auth modal — neither is a
 * state the URL should keep mirroring, and a highlight that has already faded has
 * no business still being in the address bar. So they are acted on once and then
 * stripped, which also keeps a shared link from carrying a stale instruction the
 * next person re-triggers by reloading.
 */
export const INTENT_KEYS = ['widget', 'tag', 'signup', 'signin'] as const

export type IntentKey = (typeof INTENT_KEYS)[number]

/** The pre-bare-key form, still honoured: `/?panel=marketplace`. */
export const LEGACY_PANEL_KEY = 'panel'
/** Sub-state of the legacy form: `/?panel=community&tab=discover`.
 *  (`tab=you` still resolves via the deep-link engine → Account → Profile.) */
export const LEGACY_TAB_KEY = 'tab'

/**
 * Keys this module owns. Anything else in the query (a campaign tag, `?signup`,
 * an OAuth `code`) is left strictly alone — writing the URL must never eat a
 * parameter some other part of the app is reading.
 */
export const DEEP_LINK_KEYS: readonly string[] = [
  ...SURFACE_KEYS,
  ...INTENT_KEYS,
  WORKSPACE_KEY,
  SCREEN_KEY,
  MARKET_KEY,
  COLLAB_KEY,
  SEARCH_KEY,
  LEGACY_PANEL_KEY
]

function isSurfaceKey(value: string): value is SurfaceKey {
  return (SURFACE_KEYS as readonly string[]).includes(value)
}

export function isPanelKey(value: string): value is PanelKey {
  return (PANEL_KEYS as readonly string[]).includes(value)
}

export function isPopupKey(value: string): value is PopupKey {
  return (POPUP_KEYS as readonly string[]).includes(value)
}

export function isIntentKey(value: string): value is IntentKey {
  return (INTENT_KEYS as readonly string[]).includes(value)
}

/** The first value of a query entry, as a string. Router queries hand back
 *  `string | string[] | null`; a repeated key means whoever built the link meant
 *  the first one. */
export function queryValue(raw: unknown): string {
  if (Array.isArray(raw)) return String(raw[0] ?? '')
  return raw === null || raw === undefined ? '' : String(raw)
}

/** True when a key is PRESENT, including `?marketplace` with no value at all —
 *  which is the whole point of the bare form. */
export function hasKey(query: DeepLinkQuery, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(query, key) && query[key] !== undefined
}

// ---------------------------------------------------------------------------------
// Names in URLs
// ---------------------------------------------------------------------------------

/**
 * A name reduced to something two links can be compared by: case-folded, accents
 * stripped, every run of punctuation or whitespace collapsed to a single dash.
 * `"Forex Screen"`, `"forex-screen"` and `"FOREX  screen"` all match, so a link
 * survives its target being renamed with different capitalisation.
 */
export function slugify(name: string): string {
  return (name ?? '')
    .normalize('NFKD')
    // Combining marks — é → e. Written as a range rather than \p{M} because the
    // ES2018 property escapes need the /u flag, which changes how the rest of
    // these classes parse.
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** What a name looks like in the URL. Names go in READABLE (`?w=Forex`) — the
 *  router percent-encodes what it must — and matching is done by slug, so the
 *  pretty form and the slug form are both accepted on the way back in. */
export function nameParam(name: string): string {
  return (name ?? '').trim()
}

export interface NamedEntry {
  id: string
  name: string
}

/**
 * Resolve one entry from a URL value, in the order a human would expect:
 *
 *   1. an exact id            (`?screen=8f3c…` — what a copied link carries)
 *   2. a name/slug match      (`?w=Forex`, `?w=forex`, `?w=my-desk`)
 *   3. a 1-based position     (`?screen=2` — the second screen)
 *
 * Names win over positions so a screen literally called "2" is still reachable by
 * name; positions exist because they are what someone types by hand.
 */
export function resolveNamed<T extends NamedEntry>(list: readonly T[], wanted: string): T | null {
  const raw = (wanted ?? '').trim()
  if (!raw || !list.length) return null

  const byId = list.find((entry) => entry.id === raw)
  if (byId) return byId

  const slug = slugify(raw)
  if (slug) {
    const byName = list.find((entry) => slugify(entry.name) === slug)
    if (byName) return byName
  }

  if (/^\d{1,3}$/.test(raw)) {
    const index = Number(raw) - 1
    if (index >= 0 && index < list.length) return list[index] ?? null
  }

  return null
}

// ---------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------

/** What one query string asks for. Absent keys are absent — `undefined` means
 *  "the link said nothing about this", which is different from "closed". */
export interface DeepLinkState {
  /** Surface key → its sub-state (empty string for a bare `?marketplace`). */
  surfaces: Partial<Record<SurfaceKey, string>>
  workspace?: string
  screen?: string
  market?: string
  collab?: string
  search?: string
  /** One-shot instructions, to act on and then strip. */
  intents: Partial<Record<IntentKey, string>>
}

/**
 * Parse a query into the surfaces it addresses.
 *
 * The legacy `?panel=<id>[&tab=<tab>]` form folds into the same result, so old
 * links keep working and the rest of the app only ever sees one shape. A link
 * carrying both wins with the bare key, which is the newer, more specific thing
 * the sender typed.
 */
export function readDeepLink(query: DeepLinkQuery): DeepLinkState {
  const surfaces: Partial<Record<SurfaceKey, string>> = {}

  const legacy = queryValue(query[LEGACY_PANEL_KEY]).trim()
  if (legacy && isSurfaceKey(legacy)) {
    surfaces[legacy] = queryValue(query[LEGACY_TAB_KEY]).trim()
  }

  for (const key of SURFACE_KEYS) {
    if (hasKey(query, key)) surfaces[key] = queryValue(query[key]).trim()
  }

  const intents: Partial<Record<IntentKey, string>> = {}
  for (const key of INTENT_KEYS) {
    if (hasKey(query, key)) intents[key] = queryValue(query[key]).trim()
  }

  const workspace = hasKey(query, WORKSPACE_KEY) ? queryValue(query[WORKSPACE_KEY]).trim() : ''
  const screen = hasKey(query, SCREEN_KEY) ? queryValue(query[SCREEN_KEY]).trim() : ''
  const market = hasKey(query, MARKET_KEY) ? queryValue(query[MARKET_KEY]).trim() : ''
  const collab = hasKey(query, COLLAB_KEY) ? queryValue(query[COLLAB_KEY]).trim() : ''
  const search = hasKey(query, SEARCH_KEY) ? queryValue(query[SEARCH_KEY]).trim() : ''

  return {
    surfaces,
    intents,
    ...(workspace ? { workspace } : {}),
    ...(screen ? { screen } : {}),
    ...(market ? { market } : {}),
    ...(collab ? { collab } : {}),
    ...(search ? { search } : {})
  }
}

// ---------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------

/** The surfaces currently open, as the writer is told about them. A key mapping to
 *  `null` is closed; to `''` is open with no sub-state; to a string is open there. */
export interface DeepLinkWrite {
  surfaces: Partial<Record<SurfaceKey, string | null>>
  workspace?: string | null
  screen?: string | null
  market?: string | null
  collab?: string | null
  search?: string | null
}

/**
 * The next query for a given app state — the current query with this module's keys
 * brought in line and everything else untouched.
 *
 * Keys the caller says nothing about are left exactly as they are: the sync engine
 * hands over only the surfaces it actually owns, so a panel whose composable isn't
 * mounted in some context can never have its key silently deleted. The legacy
 * `?panel=` pair is dropped once anything is written, because keeping it would
 * leave the same panel encoded twice and the two could then disagree.
 */
export function writeDeepLink(query: DeepLinkQuery, state: DeepLinkWrite): DeepLinkQuery {
  const next: DeepLinkQuery = { ...query }

  for (const [key, value] of Object.entries(state.surfaces)) {
    if (value === null || value === undefined) delete next[key]
    else next[key] = value
  }

  const scalars: [string, string | null | undefined][] = [
    [WORKSPACE_KEY, state.workspace],
    [SCREEN_KEY, state.screen],
    [MARKET_KEY, state.market],
    [COLLAB_KEY, state.collab],
    [SEARCH_KEY, state.search]
  ]
  for (const [key, value] of scalars) {
    if (value === undefined) continue
    if (value === null || value === '') delete next[key]
    else next[key] = value
  }

  // Intents have been acted on by the time anything writes; leaving them would mean
  // a reload re-fires them, and a copied link carries an instruction rather than a
  // place.
  for (const key of INTENT_KEYS) delete next[key]

  // The bare keys are now authoritative; leaving the legacy pair would encode the
  // same panel twice.
  delete next[LEGACY_PANEL_KEY]
  delete next[LEGACY_TAB_KEY]

  return next
}

/**
 * The current query with every key this module owns removed and everything else
 * untouched — what the URL writer pushes instead of the mirror when the user has
 * turned "show my location in the address bar" off in Settings. Incoming links
 * are still APPLIED with the setting off (a shared link keeps working); this is
 * only about what the address bar shows afterwards.
 *
 * `?collab=` is exempt: every other key here names state the app can re-derive
 * (the canvas is always showing SOME workspace), but the session id is a live
 * session's only address and the guest cannot reconstruct it — the "Shared"
 * workspace isn't theirs to name. Scrubbing it would drop them out of the
 * session on the next refresh, which is a lost connection, not a cleaner URL.
 */
export function stripDeepLink(query: DeepLinkQuery): DeepLinkQuery {
  const next: DeepLinkQuery = { ...query }
  for (const key of DEEP_LINK_KEYS) {
    if (key === COLLAB_KEY) continue
    delete next[key]
  }
  delete next[LEGACY_TAB_KEY]
  return next
}

/** True when two queries are the same set of key/value pairs — the guard that
 *  keeps the URL writer from pushing a navigation that changes nothing. */
export function sameQuery(a: DeepLinkQuery, b: DeepLinkQuery): boolean {
  const aKeys = Object.keys(a).filter((k) => a[k] !== undefined)
  const bKeys = Object.keys(b).filter((k) => b[k] !== undefined)
  if (aKeys.length !== bKeys.length) return false
  return aKeys.every((key) => queryValue(a[key]) === queryValue(b[key]))
}

// ---------------------------------------------------------------------------------
// Building links to share
// ---------------------------------------------------------------------------------

/** `?market=<id>` — the canonical link to one listing. Relative, so it works on
 *  whatever host the app is served from (nexow.ai, a preview deploy, localhost). */
export function marketLink(assetId: string): string {
  return `/?${MARKET_KEY}=${encodeURIComponent(assetId)}`
}

/** The absolute form, for a copy button or a share sheet. */
export function absoluteMarketLink(assetId: string, origin: string): string {
  return `${(origin ?? '').replace(/\/+$/, '')}${marketLink(assetId)}`
}

/** `?collab=<id>` — the link an owner hands to someone they've already invited.
 *  Relative, like every other link builder here, so it survives being served
 *  from a preview deploy or localhost. */
export function collabLink(sessionId: string): string {
  return `/?${COLLAB_KEY}=${encodeURIComponent(sessionId)}`
}

/** The absolute form, for the copy button in the invite modal. */
export function absoluteCollabLink(sessionId: string, origin: string): string {
  return `${(origin ?? '').replace(/\/+$/, '')}${collabLink(sessionId)}`
}

/** `/?w=Forex&screen=Oanda` — a link to one screen of one workspace, optionally
 *  focused on one widget (`&widget=Chart`). */
export function screenLink(
  workspaceName: string,
  screenName?: string | null,
  widget?: string | null
): string {
  const params = new URLSearchParams()
  params.set(WORKSPACE_KEY, nameParam(workspaceName))
  if (screenName) params.set(SCREEN_KEY, nameParam(screenName))
  if (widget) params.set('widget', nameParam(widget))
  // URLSearchParams encodes spaces as '+', which is correct in a query string and
  // reads better than %20 in a link someone is going to paste into a chat.
  return `/?${params.toString()}`
}

/** `/?connectors=binance`, `/?account=plans`, `/?marketplace` — a link to a
 *  surface, optionally focused. */
export function surfaceLink(key: SurfaceKey, sub?: string | null): string {
  return sub ? `/?${key}=${encodeURIComponent(sub)}` : `/?${key}`
}

/** `/?marketplace=widget&q=binance` — a link to a catalogue SEARCH, which is how
 *  someone recommends a shelf rather than a single thing. */
export function marketSearchLink(kind: string, search?: string | null): string {
  const params = new URLSearchParams()
  params.set('marketplace', kind)
  if (search) params.set(SEARCH_KEY, search)
  return `/?${params.toString()}`
}
