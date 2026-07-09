// useCopilotPrefs — composer controls for the Copilot chat, persisted globally in
// localStorage (mirrors useWidgetChatPrefs): authoring/runtime preferences that stick
// across sessions.
//
//   - toolsEnabled:   client tools (connections, widgets, …).
//   - webSearch:      Anthropic web_search server tool.
//   - tradingEnabled: place_order / close_position (still confirm-gated).
//   - reasoningLevel: fast / balanced / deep → thinking + output effort.
//   - temperature:    response randomness (0–1).

import { watch } from 'vue'

export type CopilotReasoningLevel = 'fast' | 'balanced' | 'deep'

export interface CopilotPrefs {
  toolsEnabled: boolean
  webSearch: boolean
  tradingEnabled: boolean
  reasoningLevel: CopilotReasoningLevel
  temperature: number
}

const STORAGE_KEY = 'nexow-copilot-prefs'
const DEFAULTS: CopilotPrefs = {
  toolsEnabled: true,
  webSearch: true,
  tradingEnabled: true,
  reasoningLevel: 'balanced',
  temperature: 0.7
}

const REASONING_LEVELS: CopilotReasoningLevel[] = ['fast', 'balanced', 'deep']

function isReasoningLevel(v: unknown): v is CopilotReasoningLevel {
  return typeof v === 'string' && REASONING_LEVELS.includes(v as CopilotReasoningLevel)
}

function clampTemperature(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return DEFAULTS.temperature
  return Math.min(1, Math.max(0, Math.round(n * 10) / 10))
}

let _initialized = false

export function useCopilotPrefs() {
  const prefs = useState<CopilotPrefs>(STORAGE_KEY, () => ({ ...DEFAULTS }))

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<CopilotPrefs>
        prefs.value = {
          ...DEFAULTS,
          ...parsed,
          reasoningLevel: isReasoningLevel(parsed.reasoningLevel) ? parsed.reasoningLevel : DEFAULTS.reasoningLevel,
          temperature: clampTemperature(parsed.temperature)
        }
      }
    } catch {}

    watch(prefs, (v) => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(v)) } catch {}
    }, { deep: true })
  }

  function toggle(key: 'toolsEnabled' | 'webSearch' | 'tradingEnabled'): void {
    prefs.value = { ...prefs.value, [key]: !prefs.value[key] }
  }

  function setReasoning(level: CopilotReasoningLevel): void {
    prefs.value = { ...prefs.value, reasoningLevel: level }
  }

  function setTemperature(value: number): void {
    prefs.value = { ...prefs.value, temperature: clampTemperature(value) }
  }

  return { prefs, toggle, setReasoning, setTemperature }
}
