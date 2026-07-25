// useWidgetChatPrefs — the widget creator's composer controls, kept PER WIDGET so each
// widget remembers how it should be built. Persisted as a single localStorage map
// (widgetId → prefs; mirrors usePanels) so the blob stays lean and survives reloads.
//
//   - reasoningLevel: fast / balanced / deep → thinking + output effort.
//   - webSearch:      expose Anthropic's web_search server tool during a build.
//
// Fast is the DEFAULT: extended thinking added many seconds to every build for little
// gain on the typical "make me a chart" widget, and a slow creator is the thing users
// feel first. Reasoning stays one click away for the widgets that actually need it.
//
// The dial replaces an earlier pair of mutually-exclusive `fastResponse`/`deepThink`
// booleans (which could express "neither", a state with no name) and mirrors the
// Copilot's dial, so the two AI surfaces read the same.

import { computed, watch } from 'vue'

export type WidgetReasoningLevel = 'fast' | 'balanced' | 'deep'

const LEVELS: WidgetReasoningLevel[] = ['fast', 'balanced', 'deep']

export function isWidgetReasoningLevel(v: unknown): v is WidgetReasoningLevel {
  return typeof v === 'string' && LEVELS.includes(v as WidgetReasoningLevel)
}

interface ChatPrefs {
  reasoningLevel: WidgetReasoningLevel
  webSearch: boolean
}

/** The legacy shape: a mutually-exclusive boolean pair, before the dial. */
interface LegacyChatPrefs {
  fastResponse?: boolean
  deepThink?: boolean
}

const STORAGE_KEY = 'nexow-widget-chat-prefs'
const DEFAULTS: ChatPrefs = { reasoningLevel: 'fast', webSearch: false }
let _initialized = false

/**
 * Read one saved entry, upgrading the legacy boolean pair to the dial. The presence of
 * `reasoningLevel` IS the migration marker — no separate flag to keep in sync, and the
 * conversion is idempotent.
 *
 * Legacy entries map deep → 'deep' and everything else → 'fast': every widget the user
 * ever touched carries an explicit `fastResponse: false` written under the OLD default,
 * so honoring it literally would pin those widgets to slow builds forever. An explicit
 * deep-think choice is the one signal worth preserving.
 */
function hydrateEntry(raw: (Partial<ChatPrefs> & LegacyChatPrefs) | undefined): ChatPrefs {
  if (!raw) return { ...DEFAULTS }
  const level = isWidgetReasoningLevel(raw.reasoningLevel)
    ? raw.reasoningLevel
    : raw.deepThink ? 'deep' : 'fast'
  return { reasoningLevel: level, webSearch: raw.webSearch ?? DEFAULTS.webSearch }
}

export function useWidgetChatPrefs(widgetId: string | (() => string)) {
  const id = () => (typeof widgetId === 'function' ? widgetId() : widgetId)
  // Shared map of widgetId → prefs, persisted as one localStorage blob so per-widget
  // settings don't sprawl one key per widget.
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

  /** This widget's prefs, defaulted (a widget with no saved entry gets DEFAULTS). */
  const prefs = computed<ChatPrefs>(() => hydrateEntry(all.value[id()]))

  function setReasoning(level: WidgetReasoningLevel): void {
    all.value = { ...all.value, [id()]: { ...prefs.value, reasoningLevel: level } }
  }

  function toggle(key: 'webSearch'): void {
    all.value = { ...all.value, [id()]: { ...prefs.value, [key]: !prefs.value[key] } }
  }

  return { prefs, toggle, setReasoning }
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
