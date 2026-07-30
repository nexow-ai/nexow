// Open/close state for the Agents side panel (persisted). Mirrors useBotsPanel /
// useCopilotPanel — the panel registry (usePanels / usePanelBehavior) treats every
// top-level panel uniformly through this one persisted boolean.

export const AGENTS_ICON = 'i-lucide-brain-circuit'

export function useAgentsPanel() {
  const agentsOpen = usePersistedBooleanState('nexow-agents-open')
  // The selected agent. Shared rather than local to AgentsPanel so `/?agents=<id>`
  // can drive it AND read it back for the URL mirror.
  const activeAgentId = useState<string | null>('nexow-agents-active', () => null)

  function openAgent(id: string) {
    activeAgentId.value = id
    agentsOpen.value = true
  }

  return { agentsOpen, activeAgentId, openAgent }
}
