// Panel-toggle actions that should still fire while a panel is open.
import { COPILOT_CONTROL_SHORTCUTS } from '~/copilot/copilotControlShortcuts'

const PANEL_TOGGLES = new Set([
  'toggle-connectors',
  'toggle-library',
  'toggle-bots',
  'toggle-mission-control',
  'toggle-agents',
  'toggle-copilot',
  'toggle-account',
  'toggle-reputation',
  'toggle-community',
  'toggle-marketplace',
  'toggle-store',
  'toggle-themes',
  'toggle-settings'
])

// Chrome visibility shortcuts — always available, even when a panel is open.
const CHROME_TOGGLES = new Set([
  'toggle-header-autohide',
  'toggle-workspace-autohide',
  'toggle-toolbar',
  // Locking is a security action — it must work with a panel open, which is
  // exactly when someone would reach for it (keys on screen in Connections).
  'lock-app'
])

// Widget shortcuts that can be forwarded from a sandboxed iframe (focus lives
// inside the iframe document, so parent keydown listeners never see them).
const WIDGET_SHORTCUT_IDS = [
  'toggle-edit',
  'toggle-widget-lock',
  'toggle-tile',
  'minimize-widget',
  'toggle-maximize',
  'toggle-header',
  'remove-widget'
] as const

const WIDGET_SHORTCUT_ACTIONS: Record<(typeof WIDGET_SHORTCUT_IDS)[number], import('~/composables/widgets/useWidgetFocus').WidgetAction> = {
  'toggle-edit': 'toggle-edit',
  'toggle-widget-lock': 'toggle-lock',
  'toggle-tile': 'toggle-tile',
  'minimize-widget': 'minimize',
  'toggle-maximize': 'toggle-maximize',
  'toggle-header': 'toggle-header',
  'remove-widget': 'remove'
}

// View controls for the ACTIVE screen. Forwarded from a widget iframe the same
// way widget chords are — otherwise Alt +/− never fire once a sandbox has
// focus, which is most of the time a dashboard has anything on it.
const CANVAS_ZOOM_IDS = ['canvas-zoom-in', 'canvas-zoom-out', 'canvas-zoom-reset'] as const

export type ForwardedShortcutKey = Pick<KeyboardEvent, 'key' | 'altKey' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'isComposing' | 'keyCode'>

export function handleWidgetShortcutKey(e: ForwardedShortcutKey, widgetId: string): boolean {
  if (e.isComposing || e.keyCode === 229) return false

  const { connectionsOpen } = useConnectionsPanel()
  const { libraryOpen } = useWidgetLibrary()
  const { botsOpen } = useBotsPanel()
  const { agentsOpen } = useAgentsPanel()
  const { copilotOpen } = useCopilotPanel()
  const { accountOpen } = useAccount()
  const { reputationOpen } = useReputationPanel()
  const { communityOpen } = useCommunity()
  const { marketplaceOpen } = useMarketplacePanel()
  const { storeOpen } = useStorePanel()
  const { themesOpen } = useThemesPanel()
  const { settingsOpen } = useSettings()
  const { getCombo } = useShortcutConfig()
  const { focusedWidgetId, dispatchAction } = useWidgetFocus()
  const { zoomCanvas, resetCanvasZoom } = useDashboards()

  const panelOpen =
    connectionsOpen.value || libraryOpen.value || botsOpen.value || agentsOpen.value || copilotOpen.value || accountOpen.value || reputationOpen.value || communityOpen.value || marketplaceOpen.value || storeOpen.value || themesOpen.value || settingsOpen.value
  if (panelOpen) return false

  for (const id of CANVAS_ZOOM_IDS) {
    const combo = getCombo(id)
    if (combo && matchesEvent(combo, e as KeyboardEvent)) {
      if (id === 'canvas-zoom-in') zoomCanvas(1)
      else if (id === 'canvas-zoom-out') zoomCanvas(-1)
      else resetCanvasZoom()
      return true
    }
  }

  focusedWidgetId.value = widgetId

  for (const id of WIDGET_SHORTCUT_IDS) {
    const combo = getCombo(id)
    if (combo && matchesEvent(combo, e as KeyboardEvent)) {
      dispatchAction(WIDGET_SHORTCUT_ACTIONS[id])
      return true
    }
  }
  return false
}

export function useAppShortcuts() {
  const {
    addWidget,
    addDashboard,
    toggleLock,
    dashboards,
    activeIndex,
    activeId,
    goTo,
    undo,
    redo,
    zoomCanvas,
    resetCanvasZoom
  } = useDashboards()
  const { connectionsOpen } = useConnectionsPanel()
  const { libraryOpen } = useWidgetLibrary()
  const { botsOpen } = useBotsPanel()
  const { mcOpen } = useBotsMissionControl()
  const { agentsOpen } = useAgentsPanel()
  const { copilotOpen, copilotCrt } = useCopilotPanel()
  const { newChat } = useCopilot()
  const { prefs: copilotPrefs, toggle: toggleCopilotPref, setReasoning, toggleControlsOpen } = useCopilotPrefs()
  const { accountOpen } = useAccount()
  const { reputationOpen } = useReputationPanel()
  const { communityOpen } = useCommunity()
  const { marketplaceOpen } = useMarketplacePanel()
  const { storeOpen } = useStorePanel()
  const { themesOpen } = useThemesPanel()
  const { settingsOpen } = useSettings()
  const { focusedWidgetId, dispatchAction } = useWidgetFocus()
  const { toggleMode } = useAppearance()
  const { toggleAutoHide: toggleHeaderAutoHide } = useHeaderChrome()
  const { toggleAutoHide: toggleWorkspaceAutoHide } = useWorkspaceRail()
  const { toggleTray } = useToolbar()
  const { getCombo, recording, setCombo } = useShortcutConfig()
  const { lockNow } = useAppLock()

  watch(activeId, () => {
    focusedWidgetId.value = null
  })

  const actions: Record<string, () => void> = {
    'undo': () => undo(),
    'redo': () => redo(),
    'toggle-color-mode': () => toggleMode(),
    'toggle-lock': () => toggleLock(),
    'toggle-header-autohide': () => toggleHeaderAutoHide(),
    'toggle-workspace-autohide': () => toggleWorkspaceAutoHide(),
    'toggle-toolbar': () => toggleTray(),
    // No-op unless App Lock is on, so this can't strand a user behind a PIN
    // they never set.
    'lock-app': () => { void lockNow() },
    'add-widget': () => addWidget(),
    'toggle-edit': () => dispatchAction('toggle-edit'),
    'toggle-widget-lock': () => dispatchAction('toggle-lock'),
    'toggle-tile': () => dispatchAction('toggle-tile'),
    'minimize-widget': () => dispatchAction('minimize'),
    'toggle-maximize': () => dispatchAction('toggle-maximize'),
    'toggle-header': () => dispatchAction('toggle-header'),
    'remove-widget': () => dispatchAction('remove'),
    'deselect-widget': () => { focusedWidgetId.value = null },
    'add-screen': () => addDashboard(),
    'prev-screen': () => {
      const idx = activeIndex.value
      if (idx > 0) goTo(idx - 1)
    },
    'next-screen': () => {
      const idx = activeIndex.value
      if (idx < dashboards.value.length - 1) goTo(idx + 1)
    },
    // The ACTIVE screen's canvas, not the app: page zoom is Ctrl +/−/0, owned by
    // useUiZoom. No dashboard id — the store defaults to the screen in view.
    'canvas-zoom-in': () => zoomCanvas(1),
    'canvas-zoom-out': () => zoomCanvas(-1),
    'canvas-zoom-reset': () => resetCanvasZoom(),
    'toggle-connectors': () => { connectionsOpen.value = !connectionsOpen.value },
    'toggle-library': () => { libraryOpen.value = !libraryOpen.value },
    'toggle-bots': () => { botsOpen.value = !botsOpen.value },
    'toggle-mission-control': () => { mcOpen.value = !mcOpen.value },
    'toggle-agents': () => { agentsOpen.value = !agentsOpen.value },
    'toggle-copilot': () => { copilotOpen.value = !copilotOpen.value },
    'copilot-new-chat': () => { if (copilotOpen.value) newChat() },
    'copilot-toggle-controls': () => { if (copilotOpen.value) toggleControlsOpen() },
    'copilot-toggle-connectors': () => { if (copilotOpen.value) toggleCopilotPref('connectorsEnabled') },
    'copilot-toggle-widgets': () => { if (copilotOpen.value) toggleCopilotPref('widgetsEnabled') },
    'copilot-toggle-web': () => { if (copilotOpen.value) toggleCopilotPref('webSearch') },
    'copilot-toggle-trading': () => {
      if (copilotOpen.value && copilotPrefs.value.connectorsEnabled) toggleCopilotPref('tradingEnabled')
    },
    'copilot-toggle-crt': () => { if (copilotOpen.value) copilotCrt.value = !copilotCrt.value },
    'copilot-reasoning-fast': () => { if (copilotOpen.value) setReasoning('fast') },
    'copilot-reasoning-balanced': () => { if (copilotOpen.value) setReasoning('balanced') },
    'copilot-reasoning-deep': () => { if (copilotOpen.value) setReasoning('deep') },
    'toggle-account': () => { accountOpen.value = !accountOpen.value },
    'toggle-reputation': () => { reputationOpen.value = !reputationOpen.value },
    'toggle-community': () => { communityOpen.value = !communityOpen.value },
    'toggle-marketplace': () => { marketplaceOpen.value = !marketplaceOpen.value },
    'toggle-store': () => { storeOpen.value = !storeOpen.value },
    'toggle-themes': () => { themesOpen.value = !themesOpen.value },
    'toggle-settings': () => { settingsOpen.value = !settingsOpen.value },
  }

  function isInputFocused(): boolean {
    const el = document.activeElement
    if (!el) return false
    const tag = el.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
    if ((el as HTMLElement).isContentEditable) return true
    return false
  }

  function onKeyDown(e: KeyboardEvent) {
    // Ignore IME composition: keydown fires mid-composition with e.key like
    // 'Process', which would record a bogus combo or mis-fire a shortcut.
    if (e.isComposing || e.keyCode === 229) return
    if (recording.value) {
      e.preventDefault()
      if (e.key === 'Escape') {
        recording.value = null
        return
      }
      const combo = eventToCombo(e)
      if (!combo) return
      setCombo(recording.value, combo)
      recording.value = null
      return
    }

    // Copilot chat shortcuts work even while the composer is focused.
    if (copilotOpen.value) {
      for (const def of SHORTCUT_DEFS) {
        if (!COPILOT_CONTROL_SHORTCUTS.has(def.id)) continue
        const combo = getCombo(def.id)
        if (combo && matchesEvent(combo, e)) {
          e.preventDefault()
          actions[def.id]?.()
          return
        }
      }
    }

    if (isInputFocused()) return

    // When any overlay panel is open, suppress app shortcuts so keys don't act on
    // the canvas behind it — except the panel toggles themselves (so the same
    // shortcut still closes/switches panels). Escape and digits are left for the
    // panel's own handling.
    const panelOpen =
      connectionsOpen.value || libraryOpen.value || botsOpen.value || agentsOpen.value || copilotOpen.value || accountOpen.value || reputationOpen.value || communityOpen.value || marketplaceOpen.value || storeOpen.value || themesOpen.value || settingsOpen.value

    for (const def of SHORTCUT_DEFS) {
      const combo = getCombo(def.id)
      if (combo && matchesEvent(combo, e)) {
        if (panelOpen && !PANEL_TOGGLES.has(def.id) && !CHROME_TOGGLES.has(def.id) && !(copilotOpen.value && COPILOT_CONTROL_SHORTCUTS.has(def.id))) return
        e.preventDefault()
        actions[def.id]?.()
        return
      }
    }

    if (panelOpen) return

    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      const digit = parseInt(e.key)
      if (digit >= 1 && digit <= 9) {
        e.preventDefault()
        goTo(digit - 1)
      }
    }
  }

  onMounted(() => {
    document.addEventListener('keydown', onKeyDown)
  })
  onBeforeUnmount(() => {
    document.removeEventListener('keydown', onKeyDown)
  })
}
