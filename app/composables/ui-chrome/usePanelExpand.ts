// Which side panel is currently MAXIMIZED — the one panel (at most) rendered as a
// sheet over the app instead of as a column in the strip. See
// `.chrome-panel-expanded` in assets/css/main.css for the geometry and PanelStack
// for the backdrop + Escape handling.
//
// Expanding is a REPOSITION, never a remount: the panel's own DOM stays exactly
// where it is in the stack and only its inner column is lifted to fixed
// positioning. That is deliberate — panels are mounted once and never torn down
// (see PanelStack's header), and re-parenting one would reload every iframe it
// hosts and throw away scroll positions, editor drafts and streaming chats.
//
// A maximized panel is a PLACE, not a modal: it is where someone reads the
// community or edits their settings for a while. So it is remembered for this window
// (a reload lands back on the sheet; like the open panels it is per-window view
// state, see windowScope.ts) and it has an address — `?full=<panel>`, read
// and written by the deep-link engine (deeplink/params.ts) under the same "URL
// sync" setting as every other key. Closing the panel restores it (PanelStack), so
// reopening lands on the normal column.
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'

const STORAGE_KEY = 'nexow-panels-expanded'

export function usePanelExpand() {
  // Panel id from PANEL_ACTIONS (or a custom panel's id), or null when every panel
  // is a normal column.
  const expandedPanelId = usePersistedNullableStringState(STORAGE_KEY)

  function isPanelExpanded(id: string): boolean {
    return expandedPanelId.value === id
  }

  /** Maximize `id`, or restore it when it is already the maximized one. */
  function togglePanelExpanded(id: string): void {
    expandedPanelId.value = expandedPanelId.value === id ? null : id
  }

  /** Maximize `id` (a link, a shortcut): never a toggle. */
  function expandPanel(id: string): void {
    expandedPanelId.value = id
  }

  function collapsePanel(): void {
    expandedPanelId.value = null
  }

  /** The maximized panel while it is actually OPEN — what the address bar names.
   *  Built-in panels only: a custom panel has no key of its own to pair it with. */
  const expandedOpenPanelId = computed<string | null>(() => {
    const id = expandedPanelId.value
    if (!id || !PANEL_ACTIONS.some(a => a.id === id)) return null
    return isBuiltinPanelOpen(id) ? id : null
  })

  return { expandedPanelId, expandedOpenPanelId, isPanelExpanded, togglePanelExpanded, expandPanel, collapsePanel }
}

/** Open flag of a built-in panel, read from the composable that owns it. */
function isBuiltinPanelOpen(id: string): boolean {
  switch (id) {
    case 'copilot': return useCopilotPanel().copilotOpen.value
    case 'account': return useAccount().accountOpen.value
    case 'community': return useCommunity().communityOpen.value
    case 'library': return useWidgetLibrary().libraryOpen.value
    case 'connectors': return useConnectionsPanel().connectionsOpen.value
    case 'settings': return useSettings().settingsOpen.value
    default: return false
  }
}
