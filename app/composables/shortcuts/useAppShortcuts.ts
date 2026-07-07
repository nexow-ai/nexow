// Panel-toggle actions that should still fire while a panel is open.
const PANEL_TOGGLES = new Set([
  'toggle-connectors',
  'toggle-library',
  'toggle-bots',
  'toggle-account',
  'toggle-community',
  'toggle-settings'
])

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
    redo
  } = useDashboards()
  const { connectorsOpen } = useConnectorsPanel()
  const { libraryOpen } = useWidgetLibrary()
  const { botsOpen } = useBotsPanel()
  const { accountOpen } = useAccount()
  const { communityOpen } = useCommunity()
  const { settingsOpen } = useSettings()
  const auth = useAuth()
  const { focusedWidgetId, dispatchAction } = useWidgetFocus()
  const { toggleMode } = useAppearance()
  const { getCombo, recording, setCombo } = useShortcutConfig()

  watch(activeId, () => {
    focusedWidgetId.value = null
  })

  const actions: Record<string, () => void> = {
    'undo': () => undo(),
    'redo': () => redo(),
    'toggle-color-mode': () => toggleMode(),
    'toggle-lock': () => toggleLock(),
    'add-widget': () => addWidget(),
    'toggle-edit': () => dispatchAction('toggle-edit'),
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
    'toggle-connectors': () => { connectorsOpen.value = !connectorsOpen.value },
    'toggle-library': () => { libraryOpen.value = !libraryOpen.value },
    // Bots is logged-in only — the shortcut is a no-op while signed out.
    'toggle-bots': () => { if (auth.isAuthenticated.value) botsOpen.value = !botsOpen.value },
    'toggle-account': () => { accountOpen.value = !accountOpen.value },
    'toggle-community': () => { communityOpen.value = !communityOpen.value },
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

    if (isInputFocused()) return

    // When any overlay panel is open, suppress app shortcuts so keys don't act on
    // the canvas behind it — except the panel toggles themselves (so the same
    // shortcut still closes/switches panels). Escape and digits are left for the
    // panel's own handling.
    const panelOpen =
      connectorsOpen.value || libraryOpen.value || botsOpen.value || accountOpen.value || communityOpen.value || settingsOpen.value

    for (const def of SHORTCUT_DEFS) {
      const combo = getCombo(def.id)
      if (combo && matchesEvent(combo, e)) {
        if (panelOpen && !PANEL_TOGGLES.has(def.id)) return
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
