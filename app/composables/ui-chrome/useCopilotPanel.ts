export type CopilotTab = 'chat' | 'history' | 'prompts'

export function isCopilotTab(s: string): s is CopilotTab {
  return s === 'chat' || s === 'history' || s === 'prompts'
}

/** Sparkles — panel chrome, header toggle, widget context menus. */
export const COPILOT_ICON = 'i-lucide-sparkles'

/** Terminal prompt (>_) — in-chat assistant avatar / turn label. */
export const COPILOT_CHAT_ICON = 'i-lucide-terminal'

export function useCopilotPanel() {
  const copilotOpen = usePersistedBooleanState('nexow-copilot-open')
  const copilotTab = usePersistedStringState<CopilotTab>('nexow-copilot-tab', 'chat', isCopilotTab)
  // The Copilot's "vintage terminal" skin (scanlines/phosphor/type-in). Default on
  // — it's the signature look; the header toggle switches to the calm theme-following
  // look. Persisted so the choice sticks across sessions.
  const copilotCrt = usePersistedBooleanState('nexow-copilot-crt', true)
  return { copilotOpen, copilotTab, copilotCrt }
}
