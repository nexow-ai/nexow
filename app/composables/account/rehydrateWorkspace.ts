// Re-read in-memory singletons from storage after an account switch, without a
// full page reload. importBundle rewrites IndexedDB + localStorage, but every
// useState composable still holds the previous account's values until this runs.

import { cancelWorkspacesPersist } from '~/composables/widgets/useDashboards'
import { resetCopilotHydration } from '~/composables/copilot/useCopilot'
import { reloadPersistedBooleanState, reloadPersistedNullableStringState } from '~/composables/ui-chrome/usePersistedState'
import { reloadToolbarPos } from '~/composables/ui-chrome/useToolbarPosition'
import { reloadDockPrefs } from '~/composables/ui-chrome/useDock'
import { backingStore, clearWindowScopedSession } from '~/utils/persistence/windowScope'

/** Bump to remount the workspace tree (widget iframes, canvases). */
export function useWorkspaceSession() {
  const revision = useState('nexow-workspace-session', () => 0)
  function bump() {
    revision.value++
  }
  return { revision, bump }
}

function reloadJsonState(key: string, fallback: Record<string, boolean> = {}) {
  const state = useState<Record<string, boolean>>(key, () => fallback)
  try {
    const saved = backingStore(key)?.getItem(key)
    state.value = saved ? (JSON.parse(saved) as Record<string, boolean>) : fallback
  } catch {
    state.value = fallback
  }
}

function reloadBooleanPref(key: string, fallback = false) {
  const state = useState<boolean>(key, () => fallback)
  try {
    const saved = backingStore(key)?.getItem(key)
    state.value = saved != null ? saved === 'true' : fallback
  } catch {
    state.value = fallback
  }
}

function reloadPanelWidths() {
  const state = useState<Record<string, number>>('nexow-panels-widths', () => ({}))
  try {
    const saved = backingStore('nexow-panels-widths')?.getItem('nexow-panels-widths')
    state.value = saved ? (JSON.parse(saved) as Record<string, number>) : {}
  } catch {
    state.value = {}
  }
}

function clearTransientUiState() {
  useState<string | null>('nexow-highlight-widget', () => null).value = null
  useState<string | null>('nexow-focused-widget', () => null).value = null
  useState<string[]>('nexow-widget-selection', () => []).value = []
  useState<boolean>('nexow-widget-selecting', () => false).value = false
  useState<string | null>('nexow-link-pick-source', () => null).value = null
  useState<string | null>('nexow-link-pick-target', () => null).value = null
  useState<boolean>('nexow-link-pick-dragging', () => false).value = false
  useState<string | null>('overlay-context-menu', () => null).value = null
  useState('nexow-screenshot-crop', () => null).value = null
  useState('nexow-widget-views', () => ({})).value = {}
  useState('nexow-copilot-messages', () => []).value = []
  useState('nexow-copilot-status', () => 'ready').value = 'ready'
  useState('nexow-copilot-pending', () => []).value = []
  useState('nexow-copilot-conversations', () => []).value = []
  useState('nexow:widget-conn-usage', () => ({})).value = {}
}

/** Reset bot/agent cloud lists so the next open re-fetches for the new user. */
function resetCloudPanels() {
  useState('bots', () => []).value = []
  useState('bots-loaded', () => false).value = false
  useState('bots-loading', () => false).value = false
  useState('agents', () => []).value = []
  useState('agents-loaded', () => false).value = false
  useState('bot-runs', () => []).value = []
  useState('bot-runs-loaded', () => false).value = false
  useState('bot-inbox', () => []).value = []
  useState('bot-inbox-loaded', () => false).value = false
}

/** Adopt the active account's on-disk workspace into every live singleton. */
export async function rehydrateWorkspace(): Promise<void> {
  if (!import.meta.client) return

  cancelWorkspacesPersist()

  // Fresh account → fresh view: drop this window's open-panels / widths / active-view
  // session state so the reloads below fall back to defaults instead of carrying the
  // previous account's view. (reloadFromStorage resets the active workspace/screen.)
  clearWindowScopedSession()

  useDashboards().reloadFromStorage()
  useAppearance().reloadPrefsFromStorage()
  useApiKey().reloadFromStorage()
  useShortcutConfig().reloadFromStorage()

  reloadJsonState('nexow-panels-hidden')
  reloadPersistedBooleanState('nexow-panel-button-labels', false)
  reloadJsonState('nexow-toolbar-hidden')
  reloadPersistedBooleanState('nexow-toolbar-tray-visible', true)
  reloadToolbarPos()
  reloadDockPrefs()
  reloadBooleanPref('nexow-header-autohide')
  reloadBooleanPref('nexow-workspace-rail-open', true)
  reloadBooleanPref('nexow-workspace-rail-autohide')
  reloadPanelWidths()

  reloadPersistedBooleanState('nexow-panels-switcher', true)
  reloadPersistedBooleanState('nexow-panels-overlay', false)
  reloadPersistedBooleanState('nexow-panels-resizable', true)
  reloadPersistedBooleanState('nexow-library-open')
  reloadPersistedBooleanState('nexow-connectors-open')
  reloadPersistedNullableStringState('nexow-connectors-selected')
  reloadPersistedBooleanState('nexow-bots-open')
  reloadPersistedBooleanState('nexow-bots-welcome-dismissed')
  reloadPersistedBooleanState('nexow-agents-open')
  reloadPersistedBooleanState('nexow-copilot-open')
  reloadPersistedBooleanState('nexow-copilot-crt', true)
  reloadPersistedBooleanState('nexow-account-open')
  reloadPersistedBooleanState('nexow-community-open')
  reloadPersistedBooleanState('nexow-settings-open')
  reloadPersistedNullableStringState('nexow-copilot-active')

  await useConnections().reloadFromStorage()

  await Promise.all([
    useWidgetLibrary().loadLibrary(),
    useGroupLibrary().loadGroupLibrary(),
    useLinks().load(),
    useWidgetThumbnails().loadThumbnails()
  ])

  clearTransientUiState()
  resetCloudPanels()

  useCredits().reset()
  void useCredits().load()

  resetCopilotHydration()
  await useCopilot().reloadFromStorage()

  useWorkspaceSession().bump()
}
