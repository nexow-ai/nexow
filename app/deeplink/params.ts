// THE URL contract. Every addressable surface of the app — which panel is open,
// which sub-view inside it, which workspace and screen you are looking at, and
// which marketplace listing you are reading — is expressible as a query string,
// and every one of them round-trips: what you see is what a shared link reopens.
//
// The shape is one bare key per surface, named after the surface itself:
//
//   /?marketplace                open Widgets on the Marketplace tab
//   /?connectors=binance         open Connections, focused on Binance
//   /?account=profile            open Account on the Profile tab
//   /?account=reputation         open Account on the Reputation tab
//   /?account=plans              open Account on the Plans tab
//   /?account=tokenPacks         legacy: open Account → Plans → Packs
//   /?marketplace=store          open Marketplace on the Store view
//   /?marketplace=purchases      open Marketplace → Store on the Purchases shelf
//   /?copilot=kwami              open Copilot on the Kwami tab
//   /?settings=themes            open Settings on the Themes tab
//   /?settings=performance       open Settings on the Performance tab (Overview)
//   /?settings=backends          open Settings → Performance on the Backends (fleet) tab
//   /?notifications              open the dock's notifications bubble
//   /?community=chat&full        open Community on Rooms, maximized
//   /?settings&full=settings     …the same, naming the panel (several are open)
//   /?x=1&y=2                    show the 1st screen of the 2nd workspace
//   /?market=<asset-id>          open one marketplace listing
//
// Bare keys rather than `?panel=connectors&venue=binance` because these links are
// typed and pasted by people: `?connectors=binance` reads as what it does, several
// of them compose without a grammar (`/?x=1&y=2&marketplace=screen`), and a link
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
  'community',
  'copilot',
  'library',
  'connectors',
  'settings'
] as const

export type PanelKey = (typeof PANEL_KEYS)[number]

/** Surfaces that live INSIDE a panel but keep a key of their own, because what they
 *  address (a catalogue shelf, a search, a Store shelf) is more than the host's tab
 *  name. The Marketplace is the widgets panel's Marketplace tab since 2026-12-06;
 *  `?marketplace=theme&q=…` still names the shelf it opens on. */
export const NESTED_KEYS = ['marketplace'] as const

/** Dock bubbles. Not panels — they are popovers anchored to the dock — but they
 *  are surfaces someone can be sent to, so they are addressable the same way. */
export const POPUP_KEYS = ['notifications', 'messages'] as const

export type PopupKey = (typeof POPUP_KEYS)[number]

/** Every key that opens a surface (panels + dock popups). */
export const SURFACE_KEYS = [...PANEL_KEYS, ...NESTED_KEYS, ...POPUP_KEYS] as const

export type SurfaceKey = (typeof SURFACE_KEYS)[number]

/**
 * WHERE ON THE CANVAS, as a coordinate pair: `/?x=1&y=2` is the first screen of
 * the second workspace.
 *
 * The canvas is a grid — workspaces run down the rail, screens run across the tab
 * strip — so a position names a place in it with two digits instead of two names
 * that have to be spelled, cased, accented and percent-encoded correctly. It also
 * stops the address bar from broadcasting what someone called their workspaces.
 *
 * The trade is that a coordinate follows the GRID, not the thing: reorder the rail
 * and an old link lands on whatever moved into that slot. Names had the opposite
 * failure (a rename broke the link and it resolved to nothing), and for the case
 * these links actually serve — your own layout, on your other device, minutes or
 * days later — landing on the right slot is the better bet.
 */
export const SCREEN_POS_KEY = 'x'
export const WORKSPACE_POS_KEY = 'y'

/** The name-based form these coordinates replaced: `/?w=Forex&screen=Oanda`. Still
 *  read (a link in a year-old chat has to keep working) and never written — the
 *  writer rewrites it into `?x=`/`?y=`, like it does the legacy `?panel=` pair. */
export const LEGACY_WORKSPACE_KEY = 'w'
export const LEGACY_SCREEN_KEY = 'screen'
/** One marketplace listing, by asset id. */
export const MARKET_KEY = 'market'
/**
 * One live collaborative screen, by session id.
 *
 * A PLACE, not an intent: it names where you are, so it round-trips like `?x=`
 * rather than being acted on once and stripped. It carries no coordinate of its
 * own because a shared screen lives in the synthetic "Shared" workspace, whose
 * position in the guest's rail says nothing about which session they are in.
 *
 * The value is an opaque session id, never a name — two people can both have a
 * screen called "Oanda", and the link has to reach exactly one session. It is
 * also not a capability: RLS decides who may join, so a leaked link opens the
 * "you're not invited" card rather than the screen.
 */
export const COLLAB_KEY = 'collab'
/** What the open catalogue is searching for. */
export const SEARCH_KEY = 'q'
/**
 * Which open panel is MAXIMIZED — lifted out of the strip into a sheet over the app
 * (usePanelExpand). A place like any other: a maximized Community is where someone
 * works, so it has an address, survives a reload and can be sent to someone.
 *
 * The value is the panel's id (`?full=community`). A bare `?full` — what a person
 * types — means the panel the same link opens (the first one, in strip order).
 * Written with the id, always, so two open panels never leave it ambiguous.
 *
 * This is NOT browser fullscreen, which can only be entered from a user gesture: a
 * link promising that would silently do nothing. It is the app's own sheet.
 */
export const FULL_KEY = 'full'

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

/**
 * The two automation panels that became widgets (2026-10). A bot or agent converted
 * to a widget KEEPS its id, so `?bots=<id>` and `?agents=<id>` now mean
 * `?widget=<id>`; `?bots=mission` (Mission Control, the fleet cockpit) means
 * `?settings=backends`, the Performance tab's fleet view that took it over; a bare
 * `?bots` / `?agents` (the old PWA shortcut, a push from a bot
 * that pre-dates the move) lands on Account → Notices, where their alerts now live.
 * Read, never written — the writer drops them like the other legacy pairs.
 */
export const LEGACY_BOTS_KEY = 'bots'
/** `?settings=backends` — Settings → Performance's fleet sub-tab, where
 *  `?bots=mission` (and the old `?monitor=backends`) lands. Settings tabs and the
 *  Performance sub-tabs are disjoint words, so one key carries both without a
 *  grammar — the same trick as `?marketplace=purchases`. */
export const MONITOR_BACKENDS_SUB = 'backends'
/** `?settings=performance` — the Performance tab on its Overview. */
export const SETTINGS_PERFORMANCE_SUB = 'performance'
export const LEGACY_AGENTS_KEY = 'agents'
export const LEGACY_AUTOMATION_KEYS = [LEGACY_BOTS_KEY, LEGACY_AGENTS_KEY] as const

/** The Store's shelves — `?store=purchases` keeps its shelf by becoming
 *  `?marketplace=purchases`. (Mirrors STORE_TABS in useStorePanel; this module is
 *  pure, so it can't import the composable.) */
const LEGACY_STORE_SHELVES: readonly string[] = ['listings', 'purchases', 'royalties']

/**
 * Panels that folded INTO another panel (2026-11-01, to thin the header strip;
 * Monitor followed on 2026-11-02), each mapped to the host key it now lives under
 * and the sub-state that names it there. Read, never written — like the other
 * legacy keys, the writer drops them and encodes the host instead:
 *
 *   ?kwami                → ?copilot=kwami
 *   ?reputation[=<shelf>] → ?account=reputation
 *   ?store                → ?marketplace=store
 *   ?store=purchases      → ?marketplace=purchases   (a Store shelf names itself)
 *   ?themes[=<id>]        → ?settings=themes
 *   ?monitor              → ?settings=performance
 *   ?monitor=backends     → ?settings=backends       (the fleet sub-tab names itself)
 *
 * The old `?themes=<id>` value (the theme selected in the editor) and
 * `?reputation=history` shelf are not carried over: the host tab is the place,
 * and both are one tap away once there.
 */
export const LEGACY_NESTED_PANELS = {
  kwami: { host: 'copilot', sub: () => 'kwami' },
  reputation: { host: 'account', sub: () => 'reputation' },
  store: {
    host: 'marketplace',
    sub: (value: string) => (LEGACY_STORE_SHELVES.includes(value) ? value : 'store')
  },
  themes: { host: 'settings', sub: () => 'themes' },
  monitor: {
    host: 'settings',
    sub: (value: string) => (value === MONITOR_BACKENDS_SUB ? MONITOR_BACKENDS_SUB : SETTINGS_PERFORMANCE_SUB)
  }
} as const satisfies Record<string, { host: SurfaceKey, sub: (value: string) => string }>

export type LegacyNestedKey = keyof typeof LEGACY_NESTED_PANELS

export const LEGACY_NESTED_KEYS = Object.keys(LEGACY_NESTED_PANELS) as LegacyNestedKey[]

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
  SCREEN_POS_KEY,
  WORKSPACE_POS_KEY,
  LEGACY_WORKSPACE_KEY,
  LEGACY_SCREEN_KEY,
  MARKET_KEY,
  COLLAB_KEY,
  SEARCH_KEY,
  FULL_KEY,
  LEGACY_PANEL_KEY,
  ...LEGACY_AUTOMATION_KEYS,
  ...LEGACY_NESTED_KEYS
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

/** What a name looks like in the URL. Names go in READABLE (`?widget=BTC Chart`)
 *  — the router percent-encodes what it must — and matching is done by slug, so
 *  the pretty form and the slug form are both accepted on the way back in. */
export function nameParam(name: string): string {
  return (name ?? '').trim()
}

// ---------------------------------------------------------------------------------
// Positions in URLs
// ---------------------------------------------------------------------------------

/**
 * A coordinate read off the URL, or `undefined` when the value is not one.
 *
 * 1-based, because `?x=1` is the first screen — the URL counts the way the tab
 * strip does, not the way the array does. Capped at three digits: nobody has a
 * thousand screens, and it keeps a stray `?y=99999999` from being taken seriously
 * enough to hold the boot reader open waiting for it to hydrate.
 */
export function parsePosition(raw: unknown): number | undefined {
  const value = queryValue(raw).trim()
  if (!/^\d{1,3}$/.test(value)) return undefined
  const position = Number(value)
  return position >= 1 ? position : undefined
}

/** What a position looks like in the URL, or null when there is nothing to point
 *  at (an empty workspace, a caller with no index to give). */
export function positionParam(position?: number | null): string | null {
  if (position === null || position === undefined) return null
  if (!Number.isInteger(position) || position < 1) return null
  return String(position)
}

/** The entry at a 1-based position, or null — including for a list that has not
 *  hydrated far enough to have one yet, which the caller retries. */
export function resolvePosition<T>(list: readonly T[], position?: number | null): T | null {
  if (positionParam(position) === null) return null
  return list[(position as number) - 1] ?? null
}

export interface NamedEntry {
  id: string
  name: string
}

/**
 * Resolve one entry from a NAME-shaped URL value — `?widget=`, and the legacy
 * `?w=`/`?screen=` pair — in the order a human would expect:
 *
 *   1. an exact id            (`?widget=8f3c…` — what a copied link carried)
 *   2. a name/slug match      (`?w=Forex`, `?w=forex`, `?w=my-desk`)
 *   3. a 1-based position     (`?screen=2` — the second screen)
 *
 * Names win over positions so a screen literally called "2" is still reachable by
 * name. Which is exactly the ambiguity `?x=`/`?y=` do not have, and the reason
 * they are resolved by position only rather than through this function.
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
  /** `?y=` — 1-based position of the workspace in the rail. */
  workspaceIndex?: number
  /** `?x=` — 1-based position of the screen in that workspace's tab strip. */
  screenIndex?: number
  /** Legacy `?w=` — a workspace name, slug or id. Loses to `?y=`. */
  workspace?: string
  /** Legacy `?screen=`. Loses to `?x=`. */
  screen?: string
  market?: string
  collab?: string
  search?: string
  /** `?full` — the id of the panel to maximize. */
  full?: PanelKey
  /** One-shot instructions, to act on and then strip. */
  intents: Partial<Record<IntentKey, string>>
}

/**
 * Parse a query into the surfaces it addresses.
 *
 * The legacy `?panel=<id>[&tab=<tab>]` form folds into the same result, so old
 * links keep working and the rest of the app only ever sees one shape. A link
 * carrying both wins with the bare key, which is the newer, more specific thing
 * the sender typed. `?w=`/`?screen=` come back alongside the coordinate for the
 * same reason, and lose to it on the same rule.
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

  // `?kwami` / `?reputation` / `?store` / `?themes` / `?monitor` (and their `?panel=` form): those
  // panels live inside another one now. A host key in the same link is the newer,
  // more specific thing the sender typed, so it wins.
  for (const key of LEGACY_NESTED_KEYS) {
    let value: string | null = null
    if (hasKey(query, key)) value = queryValue(query[key]).trim()
    else if (legacy === key) value = queryValue(query[LEGACY_TAB_KEY]).trim()
    if (value === null) continue
    const { host, sub } = LEGACY_NESTED_PANELS[key]
    surfaces[host] ??= sub(value)
  }

  const intents: Partial<Record<IntentKey, string>> = {}
  for (const key of INTENT_KEYS) {
    if (hasKey(query, key)) intents[key] = queryValue(query[key]).trim()
  }

  // `?bots=` / `?agents=` (and `?panel=bots&tab=<id>`): the panels are widgets now.
  for (const key of LEGACY_AUTOMATION_KEYS) {
    let sub: string | null = null
    if (hasKey(query, key)) sub = queryValue(query[key]).trim()
    else if (legacy === key) sub = queryValue(query[LEGACY_TAB_KEY]).trim()
    if (sub === null) continue
    if (key === LEGACY_BOTS_KEY && sub === 'mission') {
      surfaces.settings ??= MONITOR_BACKENDS_SUB
    } else if (sub) {
      // An explicit `?widget=` in the same link is the newer, more specific thing.
      intents.widget ??= sub
    } else {
      surfaces.account ??= 'notices'
    }
  }

  const workspaceIndex = parsePosition(query[WORKSPACE_POS_KEY])
  const screenIndex = parsePosition(query[SCREEN_POS_KEY])
  const workspace = hasKey(query, LEGACY_WORKSPACE_KEY) ? queryValue(query[LEGACY_WORKSPACE_KEY]).trim() : ''
  const screen = hasKey(query, LEGACY_SCREEN_KEY) ? queryValue(query[LEGACY_SCREEN_KEY]).trim() : ''
  const market = hasKey(query, MARKET_KEY) ? queryValue(query[MARKET_KEY]).trim() : ''
  const collab = hasKey(query, COLLAB_KEY) ? queryValue(query[COLLAB_KEY]).trim() : ''
  const search = hasKey(query, SEARCH_KEY) ? queryValue(query[SEARCH_KEY]).trim() : ''

  // `?full=<panel>` names it; a bare `?full` (or a value that is no panel) means the
  // panel this same link opens. The widgets panel on its Marketplace tab is
  // addressed by `?marketplace`, so that key stands for it here too.
  let full: PanelKey | undefined
  if (hasKey(query, FULL_KEY)) {
    const named = queryValue(query[FULL_KEY]).trim()
    if (isPanelKey(named)) full = named
    else full = PANEL_KEYS.find(key => surfaces[key] !== undefined) ?? (surfaces.marketplace !== undefined ? 'library' : undefined)
  }

  return {
    surfaces,
    intents,
    ...(workspaceIndex ? { workspaceIndex } : {}),
    ...(screenIndex ? { screenIndex } : {}),
    ...(workspace ? { workspace } : {}),
    ...(screen ? { screen } : {}),
    ...(market ? { market } : {}),
    ...(collab ? { collab } : {}),
    ...(search ? { search } : {}),
    ...(full ? { full } : {})
  }
}

// ---------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------

/** The surfaces currently open, as the writer is told about them. A key mapping to
 *  `null` is closed; to `''` is open with no sub-state; to a string is open there. */
export interface DeepLinkWrite {
  surfaces: Partial<Record<SurfaceKey, string | null>>
  /** 1-based positions. `null` (or an empty canvas) drops the key. */
  workspaceIndex?: number | null
  screenIndex?: number | null
  market?: string | null
  collab?: string | null
  search?: string | null
  /** The maximized panel's id. `null` drops the key. */
  full?: string | null
}

/**
 * The next query for a given app state — the current query with this module's keys
 * brought in line and everything else untouched.
 *
 * Keys the caller says nothing about are left exactly as they are: the sync engine
 * hands over only the surfaces it actually owns, so a panel whose composable isn't
 * mounted in some context can never have its key silently deleted. The two legacy
 * pairs — `?panel=`/`?tab=` and `?w=`/`?screen=` — are dropped once anything is
 * written, because keeping them would leave the same place encoded twice and the
 * two copies could then disagree.
 */
export function writeDeepLink(query: DeepLinkQuery, state: DeepLinkWrite): DeepLinkQuery {
  const next: DeepLinkQuery = { ...query }

  for (const [key, value] of Object.entries(state.surfaces)) {
    if (value === null || value === undefined) delete next[key]
    else next[key] = value
  }

  // `undefined` still has to survive as "the caller said nothing", so it cannot go
  // through positionParam — which answers null for anything unwritable.
  const position = (value?: number | null) => (value === undefined ? undefined : positionParam(value))

  // x before y: a coordinate reads `?x=1&y=2`, in that order, wherever it appears.
  const scalars: [string, string | null | undefined][] = [
    [SCREEN_POS_KEY, position(state.screenIndex)],
    [WORKSPACE_POS_KEY, position(state.workspaceIndex)],
    [MARKET_KEY, state.market],
    [COLLAB_KEY, state.collab],
    [SEARCH_KEY, state.search],
    [FULL_KEY, state.full]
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

  // The bare keys and the coordinate are now authoritative; leaving either legacy
  // pair would encode the same panel — or the same place — twice.
  delete next[LEGACY_PANEL_KEY]
  delete next[LEGACY_TAB_KEY]
  delete next[LEGACY_WORKSPACE_KEY]
  delete next[LEGACY_SCREEN_KEY]
  for (const key of LEGACY_AUTOMATION_KEYS) delete next[key]
  for (const key of LEGACY_NESTED_KEYS) delete next[key]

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

/** `/m/<id>` — a listing's own server-rendered page (title, description, docs; indexed and
 *  link-previewed), with an "Open in Nexow" button into the overlay. What a person SHARES;
 *  marketLink stays the in-app address (wallet return URLs, the overlay itself). */
export function listingPageLink(assetId: string): string {
  return `/m/${encodeURIComponent(assetId)}`
}

/** The absolute form of listingPageLink, for a copy button or a share sheet. */
export function absoluteListingPageLink(assetId: string, origin: string): string {
  return `${(origin ?? '').replace(/\/+$/, '')}${listingPageLink(assetId)}`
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

/**
 * `/?x=1&y=2` — a link to one screen of one workspace, by position, optionally
 * focused on one widget (`&widget=Chart`).
 *
 * Both coordinates are 1-based. The screen is optional (`/?y=2` is "that
 * workspace, wherever I left it"), and so, deliberately, is the workspace: a
 * bare `/?x=3` is the third screen of whatever workspace is showing, which is
 * what a link between screens of one workspace should say.
 */
export function screenLink(
  workspacePosition?: number | null,
  screenPosition?: number | null,
  widget?: string | null
): string {
  const params = new URLSearchParams()
  const screen = positionParam(screenPosition)
  const workspace = positionParam(workspacePosition)
  if (screen) params.set(SCREEN_POS_KEY, screen)
  if (workspace) params.set(WORKSPACE_POS_KEY, workspace)
  // URLSearchParams encodes spaces as '+', which is correct in a query string and
  // reads better than %20 in a link someone is going to paste into a chat.
  if (widget) params.set('widget', nameParam(widget))
  const query = params.toString()
  return query ? `/?${query}` : '/'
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
