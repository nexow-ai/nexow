// useCopilotPrefs — composer controls for the Copilot chat, persisted globally in
// localStorage (mirrors useWidgetChatPrefs): authoring/runtime preferences that stick
// across sessions.
//
//   - connectorsEnabled: query connections, market data, SQL, social, vector, accounts.
//   - widgetsEnabled:    list/read/create dashboard widgets.
//   - webSearch:         Anthropic web_search server tool.
//   - tradingEnabled:    place_order / close_position (still confirm-gated).
//   - reasoningLevel:    fast / balanced / deep → thinking + output effort.
//   - temperature:       response randomness (0–1).

import { watch } from 'vue'
import {
  DEFAULT_COPILOT_TEMPERATURE,
  isCopilotReasoningLevel,
  type CopilotReasoningLevel
} from '~/copilot/copilotContract'

export type { CopilotReasoningLevel }

export interface CopilotPrefs {
  connectorsEnabled: boolean
  widgetsEnabled: boolean
  webSearch: boolean
  tradingEnabled: boolean
  reasoningLevel: CopilotReasoningLevel
  temperature: number
  /** Composer config row (tools, reasoning, temperature) visible. */
  controlsOpen: boolean
}

const STORAGE_KEY = 'nexow-copilot-prefs'
const DEFAULTS: CopilotPrefs = {
  connectorsEnabled: true,
  widgetsEnabled: true,
  webSearch: true,
  tradingEnabled: true,
  reasoningLevel: 'balanced',
  temperature: DEFAULT_COPILOT_TEMPERATURE,
  controlsOpen: false
}

let _initialized = false

function clampTemperature(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return DEFAULTS.temperature
  return Math.min(1, Math.max(0, Math.round(n * 10) / 10))
}

/** Map legacy `toolsEnabled: false` to both groups off. */
function hydratePrefs(raw: Partial<CopilotPrefs> & { toolsEnabled?: boolean }): CopilotPrefs {
  const legacyOff = raw.toolsEnabled === false
  return {
    ...DEFAULTS,
    ...raw,
    connectorsEnabled: raw.connectorsEnabled ?? (legacyOff ? false : DEFAULTS.connectorsEnabled),
    widgetsEnabled: raw.widgetsEnabled ?? (legacyOff ? false : DEFAULTS.widgetsEnabled),
    reasoningLevel: isCopilotReasoningLevel(raw.reasoningLevel) ? raw.reasoningLevel : DEFAULTS.reasoningLevel,
    temperature: clampTemperature(raw.temperature)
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

  function toggle(key: 'connectorsEnabled' | 'widgetsEnabled' | 'webSearch' | 'tradingEnabled'): void {
    prefs.value = { ...prefs.value, [key]: !prefs.value[key] }
  }

  function setReasoning(level: CopilotReasoningLevel): void {
    prefs.value = { ...prefs.value, reasoningLevel: level }
  }

  function setTemperature(value: number): void {
    prefs.value = { ...prefs.value, temperature: clampTemperature(value) }
  }

  function toggleControlsOpen(): void {
    prefs.value = { ...prefs.value, controlsOpen: !prefs.value.controlsOpen }
  }

  function cycleTemperature(): void {
    const next = Math.round((prefs.value.temperature + 0.1) * 10) / 10
    setTemperature(next > 1 ? 0 : next)
  }

  return { prefs, toggle, setReasoning, setTemperature, toggleControlsOpen, cycleTemperature }
}
