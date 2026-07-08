// Open/close flag for the top-level Copilot (AI chat) side panel. Mirrors
// useBotsPanel / useAccount: the flag is shared state so the header strip's
// Copilot button and the in-flow panel stay in sync. The chat state itself (messages,
// pending attachments, the mock reply) lives in useCopilot(); this owns only the
// persisted open flag so the panel registry (usePanels / usePanelBehavior) can
// treat Copilot like every other panel.

export const COPILOT_ICON = 'i-lucide-sparkles'

export function useCopilotPanel() {
  const copilotOpen = usePersistedBooleanState('nexow-copilot-open')
  return { copilotOpen }
}
