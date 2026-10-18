// useWidgetChatPrefs — the widget creator's composer controls, kept PER WIDGET so each
// widget remembers how it should be built. Persisted as a single localStorage map
// (widgetId → prefs; mirrors usePanels) so the blob stays lean and survives reloads.
//
//   - reasoningLevel: fast / balanced / deep → thinking + output effort.
//   - webSearch:      expose Anthropic's web_search server tool during a build.
//   - turbo:          run builds on FAST_CODEGEN_MODEL at fast output speed — several
//                     times faster to write, at a premium price. Off by default.
//   - venueIds:       connections the user PINNED to this conversation, so their
//                     briefs and reference-doc tree are injected whatever the turn
//                     says (the automatic relevance match only covers venues the
//                     message plausibly names — see useWidgetChat).
//
// Balanced (reasoning on, shown live) is the DEFAULT. Fast used to be, to keep builds
// snappy — but with reasoning off a build shows nothing at all until its first tool
// call, and measured against the same build the reasoning costs only ~1-4 s per round
// (~60 output tokens) while it fills exactly that silence. Fast stays one tap away.
// The composer's old 3-way dial (Fast/Balanced/Deep) cost a toolbar row for a choice
// that mostly meant "how much do I want to watch it think", so it was replaced by a
// single Reasoning button (see toggleReasoning) — a plain on/off next to Web. On is
// Balanced: thinking at the model's own adaptive budget, which is what streams into
// the pending chat bubble live and, once the turn settles, persists onto the message
// as `thinking` (see useWidgetChat) — so turning it on is also what makes a build show
// up with reasoning in the chat history. Off is Fast: no thinking requested, nothing
// to show or store. Neither costs Deep's elevated output effort, which is the part
// that actually added the many extra seconds that motivated removing the dial in the
// first place. `reasoningLevel` stays in the model — synced across devices and still
// driving the request — so a widget already set to Deep (only reachable today via old
// data; no UI writes it) keeps building that way until the Reasoning button is
// toggled, which normalizes it to Balanced.
//
// The three-level type predates the button and mirrors the Copilot's own dial, so the
// two AI surfaces' stored preference shapes read the same; it also replaced an even
// earlier pair of mutually-exclusive `fastResponse`/`deepThink` booleans (which could
// express "neither", a state with no name).

import { computed, watch, type Ref } from 'vue'

export type WidgetReasoningLevel = 'fast' | 'balanced' | 'deep'

const LEVELS: WidgetReasoningLevel[] = ['fast', 'balanced', 'deep']

export function isWidgetReasoningLevel(v: unknown): v is WidgetReasoningLevel {
  return typeof v === 'string' && LEVELS.includes(v as WidgetReasoningLevel)
}

interface ChatPrefs {
  reasoningLevel: WidgetReasoningLevel
  webSearch: boolean
  /** Turbo: fast-mode builds (see FAST_CODEGEN_MODEL). Premium-priced, so opt-in. */
  turbo: boolean
  /** Venue ids pinned to this widget's conversation (order = pick order). */
  venueIds: string[]
}

/** The legacy shape: a mutually-exclusive boolean pair, before the dial. */
interface LegacyChatPrefs {
  fastResponse?: boolean
  deepThink?: boolean
}

const STORAGE_KEY = 'nexow-widget-chat-prefs'
// webSearch defaults ON, same as Copilot (useCopilotPrefs) — a build that needs a
// live camera URL, a current API shape, or "what's the endpoint for X" should not
// require the user to discover and flip a toggle first. Reasoning defaults ON
// (Balanced) — see the header; the Reasoning button turns it off.
const DEFAULTS: ChatPrefs = { reasoningLevel: 'balanced', webSearch: true, turbo: false, venueIds: [] }
let _initialized = false

/**
 * Read one saved entry, upgrading the legacy boolean pair to the dial. The presence of
 * `reasoningLevel` IS the migration marker — no separate flag to keep in sync, and the
 * conversion is idempotent.
 *
 * Legacy entries map deep → 'deep' and everything else → DEFAULTS (Balanced). An
 * explicit deep-think choice is the one signal worth preserving; a bare boolean pair from
 * an old default is not a deliberate choice and lands on the current product default.
 * Widgets that already store a `reasoningLevel` (Fast included) keep it across reloads.
 */
function hydrateEntry(raw: (Partial<ChatPrefs> & LegacyChatPrefs) | undefined): ChatPrefs {
  if (!raw) return { ...DEFAULTS }
  const level = isWidgetReasoningLevel(raw.reasoningLevel)
    ? raw.reasoningLevel
    : raw.deepThink ? 'deep' : DEFAULTS.reasoningLevel
  return {
    reasoningLevel: level,
    webSearch: raw.webSearch ?? DEFAULTS.webSearch,
    turbo: raw.turbo === true,
    // Defensive: this blob also arrives from another device via the settings
    // applier, so a malformed/absent list must degrade to "nothing pinned".
    venueIds: Array.isArray(raw.venueIds) ? raw.venueIds.filter((v): v is string => typeof v === 'string') : []
  }
}

/**
 * The shared widgetId → prefs map, hydrated from localStorage on first use and
 * persisted on every change.
 *
 * Exported because the composer is no longer the only reader: the connections popover
 * shows which endpoints a widget has pinned (`url:` ids — see ~/connections/urlPin) and
 * renders a whole GROUP of widgets at once, so it needs the map rather than one
 * widget's slice. Hydration lives here, not in useWidgetChatPrefs, so a popover that
 * mounts before any composer still sees what was saved.
 */
export function useWidgetChatPrefsMap() {
  const all = useState<Record<string, ChatPrefs>>(STORAGE_KEY, () => ({}))

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) {
        const parsed = JSON.parse(saved) as Record<string, Partial<ChatPrefs> & LegacyChatPrefs>
        const out: Record<string, ChatPrefs> = {}
        for (const [wid, entry] of Object.entries(parsed)) out[wid] = hydrateEntry(entry)
        all.value = out
      }
    } catch {}

    watch(all, (v) => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(v)) } catch {}
    }, { deep: true })
  }

  return all
}

/** The ids one widget has pinned, defaulted — the read half of toggleVenue, for
 *  callers that only need the list and not a whole composable. */
export function widgetPinnedIds(all: Record<string, ChatPrefs>, widgetId: string): string[] {
  return hydrateEntry((all ?? {})[widgetId]).venueIds
}

/**
 * Pin one id on one widget, idempotently. Returns whether anything changed.
 *
 * Takes the map REF rather than calling useWidgetChatPrefsMap() itself, so it is safe
 * from an event handler: the connections popover adds a pin on click, and a composable
 * called there would be reaching for a Nuxt instance that is no longer the active one.
 */
export function addWidgetPin(all: Ref<Record<string, ChatPrefs>>, widgetId: string, id: string): boolean {
  const current = hydrateEntry(all.value[widgetId])
  if (current.venueIds.includes(id)) return false
  all.value = { ...all.value, [widgetId]: { ...current, venueIds: [...current.venueIds, id] } }
  return true
}

export function useWidgetChatPrefs(widgetId: string | (() => string)) {
  const id = () => (typeof widgetId === 'function' ? widgetId() : widgetId)
  // Shared map of widgetId → prefs, persisted as one localStorage blob so per-widget
  // settings don't sprawl one key per widget.
  const all = useWidgetChatPrefsMap()

  /** This widget's prefs, defaulted (a widget with no saved entry gets DEFAULTS).
   *  The `?? {}` guard keeps a mounted composer render-safe even if something
   *  resets the whole map mid-account-switch. */
  const prefs = computed<ChatPrefs>(() => hydrateEntry((all.value ?? {})[id()]))

  function setReasoning(level: WidgetReasoningLevel): void {
    all.value = { ...all.value, [id()]: { ...prefs.value, reasoningLevel: level } }
  }

  /** The composer's Reasoning button: a plain on/off next to Web, not the old 3-way
   *  dial. On is Balanced (thinking shown, no elevated effort); off is Fast. Deep only
   *  exists in the model for a legacy widget that had it explicitly set — flipping the
   *  button off and back on normalizes to Balanced rather than remembering Deep, since
   *  there is no UI path left to have chosen it on purpose. */
  function toggleReasoning(): void {
    setReasoning(prefs.value.reasoningLevel === 'fast' ? 'balanced' : 'fast')
  }

  function toggle(key: 'webSearch' | 'turbo'): void {
    all.value = { ...all.value, [id()]: { ...prefs.value, [key]: !prefs.value[key] } }
  }

  /** Pin / unpin a connection for this conversation. */
  function toggleVenue(venueId: string): void {
    const current = prefs.value.venueIds
    const next = current.includes(venueId) ? current.filter((v) => v !== venueId) : [...current, venueId]
    all.value = { ...all.value, [id()]: { ...prefs.value, venueIds: next } }
  }

  function clearVenues(): void {
    all.value = { ...all.value, [id()]: { ...prefs.value, venueIds: [] } }
  }

  return { prefs, toggle, setReasoning, toggleReasoning, toggleVenue, clearVenues }
}

/** Re-read the whole widgetId → prefs map from localStorage — account switch, or
 *  another device changing a widget's composer settings (the settings applier).
 *  Entries go through hydrateEntry so a remote legacy blob upgrades on arrival. */
export function reloadWidgetChatPrefs(): void {
  if (!import.meta.client) return
  const all = useState<Record<string, ChatPrefs>>(STORAGE_KEY, () => ({}))
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (!saved) {
      all.value = {}
      return
    }
    const parsed = JSON.parse(saved) as Record<string, Partial<ChatPrefs> & LegacyChatPrefs>
    const out: Record<string, ChatPrefs> = {}
    for (const [wid, entry] of Object.entries(parsed)) out[wid] = hydrateEntry(entry)
    all.value = out
  } catch {
    all.value = {}
  }
}
