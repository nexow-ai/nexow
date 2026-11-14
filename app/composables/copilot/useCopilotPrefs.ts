// useCopilotPrefs — composer controls for the Copilot chat, persisted globally in
// localStorage (mirrors useWidgetChatPrefs): authoring/runtime preferences that stick
// across sessions.
//
//   - connectorsEnabled: query connections, market data, SQL, social, vector, accounts.
//   - widgetsEnabled:    list/read/create dashboard widgets.
//   - webSearch:         Anthropic web_search server tool.
//   - tradingEnabled:    place_order / close_position (still confirm-gated).
//   - appEnabled:        operate the app itself — panels, workspaces, screens, people,
//                        messages, notifications, settings (the `app` tool group).
//   - reasoningLevel:    fast / balanced / deep → thinking + output effort.

import { watch } from 'vue'
import { isCopilotReasoningLevel, type CopilotReasoningLevel } from '~/copilot/copilotContract'

export type { CopilotReasoningLevel }

export interface CopilotPrefs {
  connectorsEnabled: boolean
  widgetsEnabled: boolean
  webSearch: boolean
  tradingEnabled: boolean
  appEnabled: boolean
  reasoningLevel: CopilotReasoningLevel
  /** Composer config row (tools, reasoning) visible. */
  controlsOpen: boolean
}

const STORAGE_KEY = 'nexow-copilot-prefs'
const DEFAULTS: CopilotPrefs = {
  connectorsEnabled: true,
  widgetsEnabled: true,
  webSearch: true,
  tradingEnabled: true,
  appEnabled: true,
  reasoningLevel: 'balanced',
  controlsOpen: false
}

let _initialized = false

/** Map legacy `toolsEnabled: false` to both groups off. */
function hydratePrefs(raw: Partial<CopilotPrefs> & { toolsEnabled?: boolean }): CopilotPrefs {
  const legacyOff = raw.toolsEnabled === false
  return {
    ...DEFAULTS,
    ...raw,
    connectorsEnabled: raw.connectorsEnabled ?? (legacyOff ? false : DEFAULTS.connectorsEnabled),
    widgetsEnabled: raw.widgetsEnabled ?? (legacyOff ? false : DEFAULTS.widgetsEnabled),
    reasoningLevel: isCopilotReasoningLevel(raw.reasoningLevel) ? raw.reasoningLevel : DEFAULTS.reasoningLevel
  }
}

export function useCopilotPrefs() {
  const prefs = useState<CopilotPrefs>(STORAGE_KEY, () => ({ ...DEFAULTS }))

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) prefs.value = hydratePrefs(JSON.parse(saved) as Partial<CopilotPrefs>)
    } catch {}

    watch(prefs, (v) => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(v)) } catch {}
    }, { deep: true })
  }

  function toggle(key: 'connectorsEnabled' | 'widgetsEnabled' | 'webSearch' | 'tradingEnabled' | 'appEnabled'): void {
    prefs.value = { ...prefs.value, [key]: !prefs.value[key] }
  }

  function setReasoning(level: CopilotReasoningLevel): void {
    prefs.value = { ...prefs.value, reasoningLevel: level }
  }

  function toggleControlsOpen(): void {
    prefs.value = { ...prefs.value, controlsOpen: !prefs.value.controlsOpen }
  }

  return { prefs, toggle, setReasoning, toggleControlsOpen }
}

/** Re-read the prefs blob from localStorage — account switch, or another device
 *  changing them (the settings applier). Goes through hydratePrefs so a remote
 *  legacy blob upgrades exactly as a locally-saved one would. */
export function reloadCopilotPrefs(): void {
  if (!import.meta.client) return
  const prefs = useState<CopilotPrefs>(STORAGE_KEY, () => ({ ...DEFAULTS }))
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    prefs.value = saved
      ? hydratePrefs(JSON.parse(saved) as Partial<CopilotPrefs>)
      : { ...DEFAULTS }
  } catch {
    prefs.value = { ...DEFAULTS }
  }
}
