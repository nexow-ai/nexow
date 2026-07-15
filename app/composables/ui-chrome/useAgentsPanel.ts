// Open/close state for the Agents side panel (persisted). Mirrors useBotsPanel /
// useCopilotPanel — the panel registry (usePanels / usePanelBehavior) treats every
// top-level panel uniformly through this one persisted boolean.

export const AGENTS_ICON = 'i-lucide-brain-circuit'

export function useAgentsPanel() {
  const agentsOpen = usePersistedBooleanState('nexow-agents-open')
  return { agentsOpen }
}
