export type CopilotTab = 'chat' | 'history' | 'prompts'

export function isCopilotTab(s: string): s is CopilotTab {
  return s === 'chat' || s === 'history' || s === 'prompts'
}

export const COPILOT_ICON = 'i-lucide-sparkles'

export function useCopilotPanel() {
  const copilotOpen = usePersistedBooleanState('nexow-copilot-open')
  const copilotTab = usePersistedStringState<CopilotTab>('nexow-copilot-tab', 'chat', isCopilotTab)
  return { copilotOpen, copilotTab }
}
