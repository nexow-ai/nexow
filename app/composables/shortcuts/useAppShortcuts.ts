// Panel-toggle actions that should still fire while a panel is open.
import { COPILOT_CONTROL_SHORTCUTS } from '~/copilot/copilotControlShortcuts'
import { SHORTCUT_DEFS, eventToCombo, matchesEvent } from '~/composables/shortcuts/useShortcutConfig'
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'

const PANEL_TOGGLES = new Set([
  'toggle-connectors',
  'toggle-library',
  'toggle-copilot',
  'toggle-kwami',
  'toggle-account',
  'toggle-reputation',
  'toggle-community',
  'toggle-marketplace',
  'toggle-store',
  'toggle-themes',
  'toggle-monitor',
  'toggle-settings',
  // Acts on an open panel by definition.
  'toggle-panel-full'
])

// Chrome visibility shortcuts — always available, even when a panel is open.
const CHROME_TOGGLES = new Set([
  'toggle-header-autohide',
  'toggle-workspace-autohide',
  'toggle-toolbar',
  // Locking is a security action — it must work with a panel open, which is
  // exactly when someone would reach for it (keys on screen in Connections).
  'lock-app',
  // Finding a widget is how one gets back to the canvas from anywhere.
  'find-widget'
])

// Widget shortcuts that can be forwarded from a sandboxed iframe (focus lives
// inside the iframe document, so parent keydown listeners never see them).
const WIDGET_SHORTCUT_IDS = [
  'toggle-edit',
  'toggle-widget-lock',
  'toggle-tile',
  'minimize-widget',
  'toggle-maximize',
  'toggle-widget-fullscreen',
  'toggle-header',
  'remove-widget'
] as const

const WIDGET_SHORTCUT_ID_SET = new Set<string>(WIDGET_SHORTCUT_IDS)

export type ForwardedShortcutKey = Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'isComposing' | 'keyCode'>

function useShortcutActions(): Record<string, () => void> {
  const {
    addWidget,
    addDashboard,
    toggleLock,
    dashboards,
    activeIndex,
    goTo,
    undo,
    redo,
    zoomCanvas,
    resetCanvasZoom
  } = useDashboards()
  const { connectionsOpen } = useConnectionsPanel()
  const { libraryOpen } = useWidgetLibrary()
  const { copilotOpen, copilotCrt } = useCopilotPanel()
  // useCopilot pulls the whole assistant graph behind it (its tool deps reach the
  // widget chat, the codegen client and the venue catalogue). This module is set up
  // by the workspace on every boot, so a static call would put all of that in the
  // entry bundle for one keyboard shortcut. Loaded when the shortcut is pressed —
  // which can only happen with the panel already open, so the chunk is already here.
  const nuxtApp = useNuxtApp()
  async function newCopilotChat(): Promise<void> {
    const { useCopilot } = await import('~/composables/copilot/useCopilot')
    await nuxtApp.runWithContext(() => useCopilot().newChat())
  }
  const { prefs: copilotPrefs, toggle: toggleCopilotPref, setReasoning, toggleControlsOpen } = useCopilotPrefs()
  const { kwamiOpen } = useKwamiPanel()
  const { accountOpen } = useAccount()
  const { reputationOpen } = useReputationPanel()
  const { communityOpen } = useCommunity()
  const { marketplaceOpen } = useMarketplacePanel()
  const { storeOpen } = useStorePanel()
  const { themesOpen } = useThemesPanel()
  const { monitorOpen } = useMonitorPanel()
  const { settingsOpen } = useSettings()
  const { focusedWidgetId, dispatchAction } = useWidgetFocus()
  const { toggleMode } = useAppearance()
  const { toggleAutoHide: toggleHeaderAutoHide } = useHeaderChrome()
  const { toggleAutoHide: toggleWorkspaceAutoHide } = useWorkspaceRail()
  const { toggleTray } = useToolbar()
  const { lockNow } = useAppLock()
  const finderOpen = useWidgetFinderOpen()

  return {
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
    'find-widget': () => { finderOpen.value = !finderOpen.value },
    'add-widget': () => addWidget(),
    'toggle-edit': () => dispatchAction('toggle-edit'),
    'toggle-widget-lock': () => dispatchAction('toggle-lock'),
    'toggle-tile': () => dispatchAction('toggle-tile'),
    'minimize-widget': () => dispatchAction('minimize'),
    'toggle-maximize': () => dispatchAction('toggle-maximize'),
    'toggle-widget-fullscreen': () => dispatchAction('toggle-fullscreen'),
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
    'toggle-copilot': () => { copilotOpen.value = !copilotOpen.value },
    'copilot-new-chat': () => { if (copilotOpen.value) void newCopilotChat() },
    'copilot-toggle-controls': () => { if (copilotOpen.value) toggleControlsOpen() },
    'copilot-toggle-connectors': () => { if (copilotOpen.value) toggleCopilotPref('connectorsEnabled') },
    'copilot-toggle-widgets': () => { if (copilotOpen.value) toggleCopilotPref('widgetsEnabled') },
    'copilot-toggle-web': () => { if (copilotOpen.value) toggleCopilotPref('webSearch') },
    'copilot-toggle-app': () => { if (copilotOpen.value) toggleCopilotPref('appEnabled') },
    'copilot-toggle-trading': () => {
      if (copilotOpen.value && copilotPrefs.value.connectorsEnabled) toggleCopilotPref('tradingEnabled')
    },
    'copilot-toggle-crt': () => { if (copilotOpen.value) copilotCrt.value = !copilotCrt.value },
    'copilot-reasoning-fast': () => { if (copilotOpen.value) setReasoning('fast') },
    'copilot-reasoning-balanced': () => { if (copilotOpen.value) setReasoning('balanced') },
    'copilot-reasoning-deep': () => { if (copilotOpen.value) setReasoning('deep') },
    'toggle-account': () => { accountOpen.value = !accountOpen.value },
    // Kwami / Reputation / Marketplace / Store / Themes / Monitor live INSIDE another
    // panel now (Copilot / Account / Widgets / Marketplace / Settings; Monitor is
    // Settings → Performance).
    // Their facades read "open" as "the host is open on that tab", so these still
    // toggle the view the shortcut names.
    'toggle-kwami': () => { kwamiOpen.value = !kwamiOpen.value },
    'toggle-reputation': () => { reputationOpen.value = !reputationOpen.value },
    'toggle-community': () => { communityOpen.value = !communityOpen.value },
    'toggle-marketplace': () => { marketplaceOpen.value = !marketplaceOpen.value },
    'toggle-store': () => { storeOpen.value = !storeOpen.value },
    'toggle-themes': () => { themesOpen.value = !themesOpen.value },
    'toggle-monitor': () => { monitorOpen.value = !monitorOpen.value },
    'toggle-settings': () => { settingsOpen.value = !settingsOpen.value },
    // Restore the maximized panel, else maximize the one opened last (the strip's
    // open order, most recent last). Nothing open: nothing to do.
    'toggle-panel-full': () => {
      const { expandedPanelId, collapsePanel, expandPanel } = usePanelExpand()
      if (expandedPanelId.value) return collapsePanel()
      const order = useState<string[]>('nexow-panels-open-order', () => []).value
      const { isPanelOpen } = usePanelBehavior()
      const target = [...order].reverse().find(id => isPanelOpen(id))
        // The order is kept by the panel stack; before it has run, strip order.
        ?? PANEL_ACTIONS.map(a => a.id).find(id => isPanelOpen(id))
      if (target) expandPanel(target)
    }
  }
}

function isOverlayOpen(): boolean {
  const { connectionsOpen } = useConnectionsPanel()
  const { libraryOpen } = useWidgetLibrary()
  const { copilotOpen } = useCopilotPanel()
  const { accountOpen } = useAccount()
  const { communityOpen } = useCommunity()
  const { settingsOpen } = useSettings()
  const { anyOpen: customPanelOpen } = useCustomPanels()
  // Kwami / Reputation / Marketplace / Store / Themes / Monitor are tabs of these
  // hosts, so the hosts' flags already cover them.
  return connectionsOpen.value || libraryOpen.value || copilotOpen.value || accountOpen.value || communityOpen.value || settingsOpen.value || customPanelOpen.value
}

function shortcutAllowedWhileOverlay(id: string): boolean {
  if (PANEL_TOGGLES.has(id) || CHROME_TOGGLES.has(id)) return true
  const { copilotOpen } = useCopilotPanel()
  return copilotOpen.value && COPILOT_CONTROL_SHORTCUTS.has(id)
}

/**
 * Match a key against the live shortcut table and run the bound action.
 * Used by the document listener and by keys forwarded out of a widget iframe
 * (the parent never sees those keydowns otherwise).
 */
export function tryDispatchShortcut(
  e: ForwardedShortcutKey,
  opts?: { widgetId?: string; panelsOnly?: boolean; onPanelToggle?: (id: string) => void }
): boolean {
  if (e.isComposing || e.keyCode === 229) return false

  const { getCombo } = useShortcutConfig()
  const { focusedWidgetId } = useWidgetFocus()
  const { goTo } = useDashboards()
  const actions = useShortcutActions()
  const overlayOpen = isOverlayOpen()
  const ev = e as KeyboardEvent

  for (const def of SHORTCUT_DEFS) {
    const combo = getCombo(def.id)
    if (!combo || !matchesEvent(combo, ev)) continue
    // Off the canvas (the app shell) only the panel toggles and the lock mean anything.
    if (opts?.panelsOnly && !PANEL_TOGGLES.has(def.id) && def.id !== 'lock-app') return false
    if (overlayOpen && !shortcutAllowedWhileOverlay(def.id)) return false
    // The app shell has no side panels: a panel toggle leads to the panel's page.
    if (opts?.onPanelToggle && PANEL_TOGGLES.has(def.id)) {
      opts.onPanelToggle(def.id)
      return true
    }
    if (opts?.widgetId && WIDGET_SHORTCUT_ID_SET.has(def.id)) {
      focusedWidgetId.value = opts.widgetId
    }
    actions[def.id]?.()
    return true
  }

  if (overlayOpen || opts?.panelsOnly) return false

  if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
    const digit = parseInt(e.key)
    if (digit >= 1 && digit <= 9) {
      goTo(digit - 1)
      return true
    }
  }
  return false
}

export function handleWidgetShortcutKey(e: ForwardedShortcutKey, widgetId: string): boolean {
  return tryDispatchShortcut(e, { widgetId })
}

/**
 * Wire the app's keyboard shortcuts for as long as the caller is mounted.
 * `panelsOnly`: the app shell of the full-page views — the panel toggles, the Copilot
 * chat controls and shortcut recording work there; the canvas actions do not.
 * `onPanelToggle`: called with the shortcut id instead of toggling the panel's flag
 * (the shell sends it to the panel's page).
 */
export function useAppShortcuts(options: { panelsOnly?: boolean; onPanelToggle?: (id: string) => void } = {}) {
  const { activeId } = useDashboards()
  const { focusedWidgetId } = useWidgetFocus()
  const { copilotOpen } = useCopilotPanel()
  const { getCombo, recording, setCombo } = useShortcutConfig()
  const actions = useShortcutActions()

  watch(activeId, () => {
    focusedWidgetId.value = null
  })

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

    if (tryDispatchShortcut(e, { panelsOnly: options.panelsOnly, onPanelToggle: options.onPanelToggle })) e.preventDefault()
  }

  onMounted(() => {
    document.addEventListener('keydown', onKeyDown)
  })
  onBeforeUnmount(() => {
    document.removeEventListener('keydown', onKeyDown)
  })
}
