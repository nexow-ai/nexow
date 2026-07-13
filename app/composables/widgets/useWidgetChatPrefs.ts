// useWidgetChatPrefs — the widget creator's composer toggles, kept PER WIDGET so each
// widget remembers how it should be built. Persisted as a single localStorage map
// (widgetId → prefs; mirrors usePanels) so the blob stays lean and survives reloads.
//
//   - fastResponse: skip extended thinking for a quicker / cheaper reply.
//   - deepThink:    raise output effort so the model reasons harder.
//   - webSearch:    expose Anthropic's web_search server tool during a build.
//
// fastResponse and deepThink are opposite ends of the same "how hard should it think"
// dial, so turning one on turns the other off (they can't both be true).
//
// Fast is the DEFAULT: extended thinking added many seconds to every build for little
// gain on the typical "make me a chart" widget, and a slow creator is the thing users
// feel first. Reasoning stays one click away for the widgets that actually need it.

import { computed, watch } from 'vue'

interface ChatPrefs {
  fastResponse: boolean
  deepThink: boolean
  webSearch: boolean
}

const STORAGE_KEY = 'nexow-widget-chat-prefs'
const MIGRATION_KEY = 'nexow-widget-chat-prefs-fast-default'
const DEFAULTS: ChatPrefs = { fastResponse: true, deepThink: false, webSearch: false }
let _initialized = false

/**
 * Carry existing widgets onto the new Fast default. Every saved entry holds all three
 * keys (toggle() writes the whole object), so a widget the user ever touched has an
 * explicit `fastResponse: false` from the old default and would otherwise stay slow
 * forever. Runs once; an explicit deep-think choice is left alone.
 */
function migrateToFastDefault(all: Record<string, ChatPrefs>): Record<string, ChatPrefs> {
  const out: Record<string, ChatPrefs> = {}
  for (const [id, p] of Object.entries(all)) {
    out[id] = p.deepThink ? p : { ...p, fastResponse: true }
  }
  return out
}

export function useWidgetChatPrefs(widgetId: string | (() => string)) {
  const id = () => (typeof widgetId === 'function' ? widgetId() : widgetId)
  // Shared map of widgetId → prefs, persisted as one localStorage blob so per-widget
  // toggles don't sprawl one key per widget.
  const all = useState<Record<string, ChatPrefs>>(STORAGE_KEY, () => ({}))

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) {
        const parsed = JSON.parse(saved) as Record<string, ChatPrefs>
        if (localStorage.getItem(MIGRATION_KEY)) {
          all.value = parsed
        } else {
          all.value = migrateToFastDefault(parsed)
          localStorage.setItem(MIGRATION_KEY, '1')
        }
      } else {
        localStorage.setItem(MIGRATION_KEY, '1')
      }
    } catch {}

    watch(all, (v) => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(v)) } catch {}
    }, { deep: true })
  }

  /** This widget's prefs, defaulted (a widget with no saved entry gets DEFAULTS). */
  const prefs = computed<ChatPrefs>(() => ({ ...DEFAULTS, ...all.value[id()] }))

  /** Flip one toggle for THIS widget; keep fast/deep mutually exclusive. */
  function toggle(key: keyof ChatPrefs): void {
    const current = { ...DEFAULTS, ...all.value[id()] }
    const next = { ...current, [key]: !current[key] }
    if (key === 'fastResponse' && next.fastResponse) next.deepThink = false
    if (key === 'deepThink' && next.deepThink) next.fastResponse = false
    all.value = { ...all.value, [id()]: next }
  }

  return { prefs, toggle }
}
