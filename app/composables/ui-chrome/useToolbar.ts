// Header toolbar: the configurable strip of fast actions that hangs under the
// header in its own tray, docked left or right (add widget, undo/redo, lock,
// clean, color mode). Each action can be hidden/shown from the toolbar's
// right-click menu; the wiring (handlers, dynamic icons, disabled state) lives in
// HeaderToolbar, while this composable owns only the action catalogue +
// per-action visibility. The tray's dock side lives in useToolbarPosition.
//
// Persistence mirrors useShortcutConfig: useState + a module-level guard +
// localStorage load on the client + a deep watch that writes back.

import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

const TRAY_VISIBLE_KEY = 'nexow-toolbar-tray-visible'

export interface ToolbarActionDef {
  id: string
  /** i18n key under `header.toolbar.<labelKey>` — the action's name in the menu. */
  labelKey: string
  /** Representative icon for the show/hide menu (the live toolbar button may use
   *  a state-dependent icon, e.g. lock/unlock). */
  icon: string
}

// Order here is the order the actions appear in the toolbar AND in the
// show/hide menu, so the menu always reads top-to-bottom like the toolbar.
export const TOOLBAR_ACTIONS: ToolbarActionDef[] = [
  { id: 'add-widget', labelKey: 'addWidget', icon: 'i-lucide-plus' },
  { id: 'quick-insert', labelKey: 'quickInsert', icon: 'i-lucide-shapes' },
  { id: 'auto-layout', labelKey: 'autoLayout', icon: 'i-lucide-layout-dashboard' },
  { id: 'refresh-all', labelKey: 'refreshAll', icon: 'i-lucide-refresh-cw' },
  { id: 'screenshot', labelKey: 'screenshot', icon: 'i-lucide-camera' },
  { id: 'undo', labelKey: 'undo', icon: 'i-lucide-undo-2' },
  { id: 'redo', labelKey: 'redo', icon: 'i-lucide-redo-2' },
  { id: 'toggle-lock', labelKey: 'lock', icon: 'i-lucide-lock' },
  { id: 'toggle-color-mode', labelKey: 'colorMode', icon: 'i-lucide-sun-moon' },
  { id: 'credits', labelKey: 'credits', icon: 'i-lucide-coins' },
  { id: 'cloud-sync', labelKey: 'cloudSync', icon: 'i-lucide-cloud' }
]

const STORAGE_KEY = 'nexow-toolbar-hidden'
let _initialized = false

// Actions that start hidden on a fresh install (everything else defaults to
// visible). The stored map below records a *flip from default*, not raw
// hidden state, so toggling one of these back on works the same way as any
// other action.
const DEFAULT_HIDDEN = new Set<string>(['cloud-sync'])

export function useToolbar() {
  // Whole tray under the header — toggled from the header context menu.
  const trayVisible = usePersistedBooleanState(TRAY_VISIBLE_KEY, true)

  // Map of action ids → true where the user has flipped that action away from
  // its default visibility. Default empty = every action uses its built-in
  // default (visible, except DEFAULT_HIDDEN), so a fresh install shows the
  // standard toolbar.
  const hidden = useState<Record<string, boolean>>(STORAGE_KEY, () => ({}))

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved) hidden.value = JSON.parse(saved)
    }
    catch {}

    watch(hidden, (v) => {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(v)) }
      catch {}
    }, { deep: true })
  }

  function isVisible(id: string): boolean {
    const defaultVisible = !DEFAULT_HIDDEN.has(id)
    return hidden.value[id] ? !defaultVisible : defaultVisible
  }

  // Toggle a single action's visibility away from (or back to) its default.
  // We replace the object (rather than mutate a key) so the watch fires and
  // any deleted keys don't linger.
  function toggle(id: string) {
    const next = { ...hidden.value }
    if (next[id]) delete next[id]
    else next[id] = true
    hidden.value = next
  }

  /** Action defs currently visible, in toolbar order. */
  const visibleActions = computed(() => TOOLBAR_ACTIONS.filter(a => isVisible(a.id)))

  function toggleTray() {
    trayVisible.value = !trayVisible.value
  }

  return { hidden, isVisible, toggle, visibleActions, trayVisible, toggleTray }
}
