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

import { computed, watch } from 'vue'

interface ChatPrefs {
  fastResponse: boolean
  deepThink: boolean
  webSearch: boolean
}

const STORAGE_KEY = 'nexow-widget-chat-prefs'
const DEFAULTS: ChatPrefs = { fastResponse: false, deepThink: false, webSearch: false }
let _initialized = false

export function useWidgetChatPrefs(widgetId: string | (() => string)) {
  const id = () => (typeof widgetId === 'function' ? widgetId() : widgetId)
  // Shared map of widgetId → prefs, persisted as one localStorage blob so per-widget
  // toggles don't sprawl one key per widget.
  const all = useState<Record<string, ChatPrefs>>(STORAGE_KEY, () => ({}))

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) all.value = JSON.parse(saved)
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
