// useWidgetChatPrefs — the widget creator's composer toggles, persisted globally in
// localStorage (mirrors usePanels): they're an authoring preference, not per-widget
// state, so they stick across widgets and reloads.
//
//   - fastResponse: skip extended thinking for a quicker / cheaper reply.
//   - deepThink:    raise output effort so the model reasons harder.
//   - webSearch:    expose Anthropic's web_search server tool during a build.
//
// fastResponse and deepThink are opposite ends of the same "how hard should it think"
// dial, so turning one on turns the other off (they can't both be true).

import { watch } from 'vue'

interface ChatPrefs {
  fastResponse: boolean
  deepThink: boolean
  webSearch: boolean
}

const STORAGE_KEY = 'nexow-widget-chat-prefs'
const DEFAULTS: ChatPrefs = { fastResponse: false, deepThink: false, webSearch: false }
let _initialized = false

export function useWidgetChatPrefs() {
  const prefs = useState<ChatPrefs>(STORAGE_KEY, () => ({ ...DEFAULTS }))

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) prefs.value = { ...DEFAULTS, ...JSON.parse(saved) }
    } catch {}

    watch(prefs, (v) => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(v)) } catch {}
    }, { deep: true })
  }

  /** Flip one toggle; keep fast/deep mutually exclusive. */
  function toggle(key: keyof ChatPrefs): void {
    const next = { ...prefs.value, [key]: !prefs.value[key] }
    if (key === 'fastResponse' && next.fastResponse) next.deepThink = false
    if (key === 'deepThink' && next.deepThink) next.fastResponse = false
    prefs.value = next
  }

  return { prefs, toggle }
}
