// Open a side panel from `/?panel=<id>` on the dashboard. Community keeps its
// own reader (it also restores tab/view/post); this covers every other panel
// id from PANEL_ACTIONS so marketing deep links land on the right surface.
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'

const PANEL_IDS = new Set(PANEL_ACTIONS.map(a => a.id))

function queryValue(raw: unknown): string {
  if (Array.isArray(raw)) return String(raw[0] ?? '')
  return raw == null ? '' : String(raw)
}

export default defineNuxtPlugin(() => {
  if (!import.meta.client) return

  const route = useRoute()
  if (route.path !== '/') return

  const id = queryValue(route.query.panel)
  if (!id || !PANEL_IDS.has(id) || id === 'community') return

  switch (id) {
    case 'account':
      useAccount().accountOpen.value = true
      break
    case 'marketplace':
      useMarketplacePanel().marketplaceOpen.value = true
      break
    case 'copilot':
      useCopilotPanel().copilotOpen.value = true
      break
    case 'library':
      useWidgetLibrary().libraryOpen.value = true
      break
    case 'bots':
      useBotsPanel().botsOpen.value = true
      break
    case 'agents':
      useAgentsPanel().agentsOpen.value = true
      break
    case 'connectors':
      useConnectionsPanel().connectionsOpen.value = true
      break
    case 'themes':
      useThemesPanel().themesOpen.value = true
      break
    case 'settings':
      useSettings().settingsOpen.value = true
      break
  }
})
