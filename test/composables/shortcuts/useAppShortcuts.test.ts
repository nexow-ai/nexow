// The app's whole keyboard layer. Its hard part is not "does a key fire an
// action" — it is the SUPPRESSION rules: a keypress must not act on the canvas
// behind an open panel, must not steal a character from a focused input, must
// not fire mid-IME-composition, and must be swallowed entirely while a shortcut
// is being recorded. Each of those is one `return` in onKeyDown, and each one
// deleted is a bug you only notice by typing in the wrong place.
//
// The panel-open flags, the shortcut config and the widget-focus registry all run
// FOR REAL (they are useState + localStorage), so the combos under test are the
// real defaults. Only the heavy dependencies are mocked: useDashboards and
// useCopilot open IndexedDB, useAppLock touches WebCrypto, useCommunity reaches
// for a Supabase session, and useAppearance writes to the document.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, defineComponent, nextTick } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import { useAppShortcuts, handleWidgetShortcutKey, tryDispatchShortcut, type ForwardedShortcutKey } from '~/composables/shortcuts/useAppShortcuts'
import { SHORTCUT_DEFS, useShortcutConfig } from '~/composables/shortcuts/useShortcutConfig'
import { useWidgetFocus } from '~/composables/widgets/useWidgetFocus'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'
import { useCopilotPanel } from '~/composables/ui-chrome/useCopilotPanel'
import { useSettings } from '~/composables/settings/useSettings'
import { usePanelExpand } from '~/composables/ui-chrome/usePanelExpand'

// The deep-link plugin binds a watcher over the WHOLE app surface (dashboards,
// community, appearance, …) on every mount. With the dependencies below stubbed
// it would watch `undefined` and then, after this file's host unmounts, keep
// firing against a dead wrapper — noise that has nothing to do with shortcuts.
vi.mock('~/composables/ui-chrome/useDeepLinks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/composables/ui-chrome/useDeepLinks')>()),
  bindDeepLinks: () => {}
}))

const dash = {
  addWidget: vi.fn(),
  addDashboard: vi.fn(),
  toggleLock: vi.fn(),
  dashboards: ref([{ id: 's1' }, { id: 's2' }, { id: 's3' }]),
  workspaces: ref([]),
  activeIndex: ref(1),
  activeId: ref<string | null>('s2'),
  goTo: vi.fn<(i: number) => void>(),
  undo: vi.fn(),
  redo: vi.fn(),
  zoomCanvas: vi.fn(),
  resetCanvasZoom: vi.fn()
}
const copilot = { newChat: vi.fn() }
const copilotPrefs = {
  prefs: ref({ connectorsEnabled: true, widgetsEnabled: true, webSearch: false, tradingEnabled: false }),
  toggle: vi.fn<(k: string) => void>(),
  setReasoning: vi.fn<(level: string) => void>(),
  toggleControlsOpen: vi.fn()
}
const chrome = {
  toggleMode: vi.fn(),
  toggleHeaderAutoHide: vi.fn(),
  toggleWorkspaceAutoHide: vi.fn(),
  lockNow: vi.fn(async () => {})
}
const communityOpen = ref(false)

mockNuxtImport('useDashboards', () => () => dash)
mockNuxtImport('useCopilot', () => () => copilot)
// The new-chat shortcut reaches the assistant through a DYNAMIC import (the module
// drags the whole codegen stack, so it is kept out of the entry chunk) — which the
// auto-import mock above cannot intercept. Mock the module itself as well.
vi.mock('~/composables/copilot/useCopilot', () => ({
  useCopilot: () => copilot,
  resetCopilotHydration: vi.fn()
}))
mockNuxtImport('useCopilotPrefs', () => () => copilotPrefs)
mockNuxtImport('useCommunity', () => () => ({ communityOpen }))
mockNuxtImport('useAppearance', () => () => ({ toggleMode: chrome.toggleMode }))
mockNuxtImport('useHeaderChrome', () => () => ({
  autoHide: ref(false),
  toggleAutoHide: chrome.toggleHeaderAutoHide,
  setAutoHide: vi.fn()
}))
mockNuxtImport('useWorkspaceRail', () => () => ({
  railOpen: ref(true),
  railAutoHide: ref(false),
  toggleRail: vi.fn(),
  toggleAutoHide: chrome.toggleWorkspaceAutoHide
}))
mockNuxtImport('useAppLock', () => () => ({ lockNow: chrome.lockNow }))

/** Every overlay flag tryDispatchShortcut consults, so a test can close all of them. */
function panelFlags() {
  return [
    useConnectionsPanel().connectionsOpen,
    useWidgetLibrary().libraryOpen,
    useCopilotPanel().copilotOpen,
    useAccount().accountOpen,
    communityOpen,
    useSettings().settingsOpen
  ]
}

/** Inverse of eventToCombo for this environment (meta → ctrl). */
function comboToPress(combo: string): KeyboardEventInit {
  const parts = combo.toLowerCase().split('_')
  const keyPart = parts.pop()!
  const keys: Record<string, string> = {
    arrowleft: 'ArrowLeft',
    arrowright: 'ArrowRight',
    arrowup: 'ArrowUp',
    arrowdown: 'ArrowDown',
    backspace: 'Backspace',
    escape: 'Escape'
  }
  return {
    key: keys[keyPart] ?? keyPart,
    ctrlKey: parts.includes('meta'),
    shiftKey: parts.includes('shift'),
    altKey: parts.includes('alt')
  }
}

function forwardedFromCombo(combo: string): ForwardedShortcutKey {
  const init = comboToPress(combo)
  return {
    key: String(init.key),
    code: '',
    altKey: !!init.altKey,
    shiftKey: !!init.shiftKey,
    metaKey: false,
    ctrlKey: !!init.ctrlKey,
    isComposing: false,
    keyCode: 0
  }
}

/** One assertion per SHORTCUT_DEFS id — a new shortcut without a case fails the suite. */
async function assertShortcutFired(
  id: string,
  widgetHandler: ReturnType<typeof vi.fn>,
  before?: { tray: boolean, crt: boolean }
) {
  // One shortcut resolves a dynamic import before it acts (see the mock above).
  if (id === 'copilot-new-chat') {
    await vi.waitFor(() => expect(copilot.newChat, id).toHaveBeenCalledTimes(1))
    return
  }
  switch (id) {
    case 'undo': expect(dash.undo, id).toHaveBeenCalledTimes(1); break
    case 'redo': expect(dash.redo, id).toHaveBeenCalledTimes(1); break
    case 'toggle-color-mode': expect(chrome.toggleMode, id).toHaveBeenCalledTimes(1); break
    case 'toggle-lock': expect(dash.toggleLock, id).toHaveBeenCalledTimes(1); break
    case 'toggle-header-autohide': expect(chrome.toggleHeaderAutoHide, id).toHaveBeenCalledTimes(1); break
    case 'toggle-workspace-autohide': expect(chrome.toggleWorkspaceAutoHide, id).toHaveBeenCalledTimes(1); break
    case 'toggle-toolbar': {
      const { trayVisible } = useToolbar()
      expect(trayVisible.value, id).toBe(!before!.tray)
      trayVisible.value = before!.tray
      break
    }
    case 'lock-app': expect(chrome.lockNow, id).toHaveBeenCalledTimes(1); break
    case 'find-widget': {
      const open = useWidgetFinderOpen()
      expect(open.value, id).toBe(true)
      open.value = false
      break
    }
    case 'add-widget': expect(dash.addWidget, id).toHaveBeenCalledTimes(1); break
    case 'toggle-edit': expect(widgetHandler, id).toHaveBeenCalledWith('toggle-edit'); break
    case 'toggle-widget-lock': expect(widgetHandler, id).toHaveBeenCalledWith('toggle-lock'); break
    case 'toggle-tile': expect(widgetHandler, id).toHaveBeenCalledWith('toggle-tile'); break
    case 'minimize-widget': expect(widgetHandler, id).toHaveBeenCalledWith('minimize'); break
    case 'toggle-maximize': expect(widgetHandler, id).toHaveBeenCalledWith('toggle-maximize'); break
    case 'toggle-widget-fullscreen': expect(widgetHandler, id).toHaveBeenCalledWith('toggle-fullscreen'); break
    case 'toggle-header': expect(widgetHandler, id).toHaveBeenCalledWith('toggle-header'); break
    case 'remove-widget': expect(widgetHandler, id).toHaveBeenCalledWith('remove'); break
    case 'deselect-widget': expect(useWidgetFocus().focusedWidgetId.value, id).toBeNull(); break
    case 'add-screen': expect(dash.addDashboard, id).toHaveBeenCalledTimes(1); break
    case 'prev-screen': expect(dash.goTo, id).toHaveBeenCalledWith(0); break
    case 'next-screen': expect(dash.goTo, id).toHaveBeenCalledWith(2); break
    case 'canvas-zoom-in': expect(dash.zoomCanvas, id).toHaveBeenCalledWith(1); break
    case 'canvas-zoom-out': expect(dash.zoomCanvas, id).toHaveBeenCalledWith(-1); break
    case 'canvas-zoom-reset': expect(dash.resetCanvasZoom, id).toHaveBeenCalledTimes(1); break
    case 'toggle-connectors': expect(useConnectionsPanel().connectionsOpen.value, id).toBe(true); break
    case 'toggle-library': expect(useWidgetLibrary().libraryOpen.value, id).toBe(true); break
    case 'toggle-copilot': expect(useCopilotPanel().copilotOpen.value, id).toBe(true); break
    case 'toggle-kwami': expect(useKwamiPanel().kwamiOpen.value, id).toBe(true); break
    case 'copilot-toggle-controls': expect(copilotPrefs.toggleControlsOpen, id).toHaveBeenCalledTimes(1); break
    case 'copilot-toggle-connectors': expect(copilotPrefs.toggle, id).toHaveBeenCalledWith('connectorsEnabled'); break
    case 'copilot-toggle-widgets': expect(copilotPrefs.toggle, id).toHaveBeenCalledWith('widgetsEnabled'); break
    case 'copilot-toggle-web': expect(copilotPrefs.toggle, id).toHaveBeenCalledWith('webSearch'); break
    case 'copilot-toggle-trading': expect(copilotPrefs.toggle, id).toHaveBeenCalledWith('tradingEnabled'); break
    case 'copilot-toggle-app': expect(copilotPrefs.toggle, id).toHaveBeenCalledWith('appEnabled'); break
    case 'copilot-toggle-crt': {
      expect(useCopilotPanel().copilotCrt.value, id).toBe(!before!.crt)
      useCopilotPanel().copilotCrt.value = before!.crt
      break
    }
    case 'copilot-reasoning-fast': expect(copilotPrefs.setReasoning, id).toHaveBeenCalledWith('fast'); break
    case 'copilot-reasoning-balanced': expect(copilotPrefs.setReasoning, id).toHaveBeenCalledWith('balanced'); break
    case 'copilot-reasoning-deep': expect(copilotPrefs.setReasoning, id).toHaveBeenCalledWith('deep'); break
    case 'toggle-account': expect(useAccount().accountOpen.value, id).toBe(true); break
    case 'toggle-reputation': expect(useReputationPanel().reputationOpen.value, id).toBe(true); break
    case 'toggle-community': expect(communityOpen.value, id).toBe(true); break
    case 'toggle-marketplace': expect(useMarketplacePanel().marketplaceOpen.value, id).toBe(true); break
    case 'toggle-store': expect(useStorePanel().storeOpen.value, id).toBe(true); break
    case 'toggle-themes': expect(useThemesPanel().themesOpen.value, id).toBe(true); break
    case 'toggle-monitor': expect(useMonitorPanel().monitorOpen.value, id).toBe(true); break
    case 'toggle-settings': expect(useSettings().settingsOpen.value, id).toBe(true); break
    // Maximizes an OPEN panel; whether one is open depends on what fired before it,
    // so this only pins that it is handled (its own suite pins what it does).
    case 'toggle-panel-full': usePanelExpand().collapsePanel(); break
    default:
      throw new Error(`assertShortcutFired has no case for ${id}`)
  }
}

const Host = defineComponent({
  setup() {
    useAppShortcuts()
    return () => null
  }
})

// The listener is attached to `document`, so a host left mounted keeps handling
// keys — two live hosts would run every action twice. One per test, torn down.
let host: VueWrapper | null = null
async function mountShortcuts() {
  host = await mountSuspended(Host) as unknown as VueWrapper
}

/** Press a key at the document, the way the real listener sees it. */
function press(init: KeyboardEventInit): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  document.dispatchEvent(e)
  return e
}

let focused: HTMLElement | null = null

describe('useAppShortcuts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useShortcutConfig().resetAll()
    useShortcutConfig().recording.value = null
    for (const flag of panelFlags()) flag.value = false
    dash.activeIndex.value = 1
    dash.activeId.value = 's2'
    useWidgetFocus().focusedWidgetId.value = null
  })

  afterEach(() => {
    host?.unmount()
    host = null
    focused?.remove()
    focused = null
  })

  // Shift+X: the panel you opened last becomes a sheet over the app, and back.
  describe('maximizing the open panel', () => {
    beforeEach(() => usePanelExpand().collapsePanel())

    it('does nothing with no panel open', async () => {
      await mountShortcuts()
      press({ key: 'X', shiftKey: true })
      expect(usePanelExpand().expandedPanelId.value).toBeNull()
    })

    it('maximizes the open panel, then restores it', async () => {
      await mountShortcuts()
      useSettings().settingsOpen.value = true
      await nextTick()

      press({ key: 'X', shiftKey: true })
      expect(usePanelExpand().expandedPanelId.value).toBe('settings')

      press({ key: 'X', shiftKey: true })
      expect(usePanelExpand().expandedPanelId.value).toBeNull()
    })
  })

  describe('listener lifecycle', () => {
    it('handles keys while mounted and stops on unmount', async () => {
      await mountShortcuts()
      press({ key: 'N', shiftKey: true })
      expect(dash.addWidget).toHaveBeenCalledTimes(1)

      host!.unmount()
      host = null
      press({ key: 'N', shiftKey: true })
      expect(dash.addWidget).toHaveBeenCalledTimes(1)
    })
  })

  describe('dispatch', () => {
    it('runs the action bound to a combo and swallows the key', async () => {
      await mountShortcuts()

      const e = press({ key: 'z', ctrlKey: true }) // `meta_z` means ctrl off a Mac
      expect(dash.undo).toHaveBeenCalledTimes(1)
      expect(e.defaultPrevented).toBe(true)

      press({ key: 'z', ctrlKey: true, shiftKey: true })
      expect(dash.redo).toHaveBeenCalledTimes(1)
    })

    it('leaves an unbound key for the browser', async () => {
      await mountShortcuts()
      const e = press({ key: 'q', ctrlKey: true })
      expect(e.defaultPrevented).toBe(false)
    })

    it('follows a rebound combo instead of the default', async () => {
      await mountShortcuts()
      useShortcutConfig().setCombo('add-widget', 'meta_j')

      press({ key: 'N', shiftKey: true })
      expect(dash.addWidget).not.toHaveBeenCalled()

      press({ key: 'j', ctrlKey: true })
      expect(dash.addWidget).toHaveBeenCalledTimes(1)
    })

    it('never fires an action that has been unbound', async () => {
      await mountShortcuts()
      useShortcutConfig().setCombo('add-widget', '')

      const e = press({ key: 'N', shiftKey: true })
      expect(dash.addWidget).not.toHaveBeenCalled()
      expect(e.defaultPrevented).toBe(false)
    })

    it('routes widget actions through the focused widget', async () => {
      await mountShortcuts()
      const handler = vi.fn()
      const focus = useWidgetFocus()
      focus.registerHandler('w1', handler)
      focus.focusedWidgetId.value = 'w1'

      press({ key: 'E', shiftKey: true })
      press({ key: 'l', altKey: true })
      press({ key: 'O', shiftKey: true })
      press({ key: 's', altKey: true })
      press({ key: 'f', ctrlKey: true })
      press({ key: 'F', shiftKey: true })
      press({ key: 'h', ctrlKey: true })
      press({ key: 'Backspace' })

      expect(handler.mock.calls.map(c => c[0])).toEqual([
        'toggle-edit', 'toggle-lock', 'toggle-tile', 'minimize', 'toggle-maximize', 'toggle-fullscreen', 'toggle-header', 'remove'
      ])

      press({ key: 'Escape' })
      expect(focus.focusedWidgetId.value).toBeNull()
      focus.unregisterHandler('w1')
    })

    // Restoring tile controls must keep the modifier-based defaults: bare K must
    // remain available inside widgets; Shift+K and Ctrl+K already have owners.
    it('uses Shift+O for tiles and leaves bare K available', async () => {
      await mountShortcuts()
      const handler = vi.fn()
      const focus = useWidgetFocus()
      focus.registerHandler('w1', handler)
      focus.focusedWidgetId.value = 'w1'

      expect(press({ key: 'k' }).defaultPrevented).toBe(false)
      expect(handler).not.toHaveBeenCalled()
      expect(press({ key: 'o' }).defaultPrevented).toBe(false)
      expect(handler).not.toHaveBeenCalled()

      expect(press({ key: 'O', shiftKey: true }).defaultPrevented).toBe(true)
      expect(handler).toHaveBeenCalledExactlyOnceWith('toggle-tile')
      focus.unregisterHandler('w1')
    })

    // Widget shortcuts act on whatever is focused, so a screen switch has to drop
    // the focus — otherwise Backspace would delete a widget on another screen.
    it('clears the focused widget when the screen changes', async () => {
      await mountShortcuts()
      useWidgetFocus().focusedWidgetId.value = 'w1'

      dash.activeId.value = 's3'
      await nextTick()

      expect(useWidgetFocus().focusedWidgetId.value).toBeNull()
    })

    it('zooms the canvas on +/−/0, including the shifted = twin', async () => {
      await mountShortcuts()

      press({ key: '+' })
      expect(dash.zoomCanvas).toHaveBeenCalledWith(1)

      press({ key: '-' })
      expect(dash.zoomCanvas).toHaveBeenCalledWith(-1)

      press({ key: '0' })
      expect(dash.resetCanvasZoom).toHaveBeenCalledTimes(1)

      dash.zoomCanvas.mockClear()
      press({ key: '=', shiftKey: true })
      expect(dash.zoomCanvas).toHaveBeenCalledWith(1)

      // Ctrl± is page zoom, not the canvas.
      dash.zoomCanvas.mockClear()
      press({ key: '+', ctrlKey: true })
      press({ key: '-', ctrlKey: true })
      expect(dash.zoomCanvas).not.toHaveBeenCalled()
    })

    it('stops at the ends of the screen list', async () => {
      await mountShortcuts()

      dash.activeIndex.value = 0
      press({ key: 'ArrowLeft', ctrlKey: true })
      expect(dash.goTo).not.toHaveBeenCalled()

      dash.activeIndex.value = 2
      press({ key: 'ArrowRight', ctrlKey: true })
      expect(dash.goTo).not.toHaveBeenCalled()

      dash.activeIndex.value = 1
      press({ key: 'ArrowLeft', ctrlKey: true })
      expect(dash.goTo).toHaveBeenCalledWith(0)

      press({ key: 'ArrowRight', ctrlKey: true })
      expect(dash.goTo).toHaveBeenLastCalledWith(2)
    })

    it('adds screens and widgets, and toggles the canvas lock', async () => {
      await mountShortcuts()

      press({ key: 't', altKey: true })
      expect(dash.addDashboard).toHaveBeenCalledTimes(1)

      press({ key: 'L', shiftKey: true })
      expect(dash.toggleLock).toHaveBeenCalledTimes(1)

      press({ key: 'D', ctrlKey: true, shiftKey: true })
      expect(chrome.toggleMode).toHaveBeenCalledTimes(1)

      press({ key: 'U', shiftKey: true })
      // The toolbar tray toggle runs for real — assert it flipped, then restore.
      const { trayVisible, toggleTray } = useToolbar()
      expect(trayVisible.value).toBe(false)
      toggleTray()
    })
  })

  describe('digit screen jumps', () => {
    it('jumps to a screen by number', async () => {
      await mountShortcuts()
      const e = press({ key: '3' })
      expect(dash.goTo).toHaveBeenCalledWith(2)
      expect(e.defaultPrevented).toBe(true)
    })

    // Ctrl+1 etc. belong to the browser's own tab switching.
    it('ignores digits pressed with a modifier', async () => {
      await mountShortcuts()
      press({ key: '3', ctrlKey: true })
      press({ key: '3', altKey: true })
      press({ key: '3', shiftKey: true })
      expect(dash.goTo).not.toHaveBeenCalled()
    })

    it('ignores 0 and non-digits', async () => {
      await mountShortcuts()
      press({ key: '0' })
      press({ key: 'x' })
      expect(dash.goTo).not.toHaveBeenCalled()
    })
  })

  describe('suppression', () => {
    it('ignores keys while an input is focused', async () => {
      await mountShortcuts()
      const input = document.createElement('input')
      document.body.appendChild(input)
      input.focus()
      focused = input

      press({ key: 'N', shiftKey: true })
      expect(dash.addWidget).not.toHaveBeenCalled()
    })

    it('ignores keys inside a contenteditable', async () => {
      await mountShortcuts()
      const div = document.createElement('div')
      document.body.appendChild(div)
      // happy-dom does not derive isContentEditable from the attribute.
      Object.defineProperty(div, 'isContentEditable', { value: true, configurable: true })
      div.tabIndex = 0
      div.focus()
      focused = div

      press({ key: 'N', shiftKey: true })
      expect(dash.addWidget).not.toHaveBeenCalled()
    })

    // keydown fires mid-composition with e.key like 'Process'; acting on it would
    // fire a shortcut in the middle of someone typing Japanese.
    it('ignores IME composition keydowns', async () => {
      await mountShortcuts()
      press({ key: 'N', shiftKey: true, isComposing: true })
      expect(dash.addWidget).not.toHaveBeenCalled()

      press({ key: 'N', shiftKey: true, keyCode: 229 })
      expect(dash.addWidget).not.toHaveBeenCalled()
    })

    it('suppresses canvas shortcuts while a panel is open', async () => {
      await mountShortcuts()
      useSettings().settingsOpen.value = true

      const e = press({ key: 'N', shiftKey: true })
      expect(dash.addWidget).not.toHaveBeenCalled()
      // Not swallowed either — the open panel may want the key.
      expect(e.defaultPrevented).toBe(false)

      press({ key: '3' })
      expect(dash.goTo).not.toHaveBeenCalled()
    })

    // The same shortcut that opened a panel has to be able to close it.
    it('keeps panel toggles alive while a panel is open', async () => {
      await mountShortcuts()
      const { connectionsOpen } = useConnectionsPanel()
      useSettings().settingsOpen.value = true

      press({ key: 'P', shiftKey: true })
      expect(connectionsOpen.value).toBe(true)

      press({ key: 'P', shiftKey: true })
      expect(connectionsOpen.value).toBe(false)
    })

    // Chrome toggles — and App Lock, which is exactly what you reach for when a
    // panel full of API keys is on screen.
    it('keeps chrome toggles and App Lock alive while a panel is open', async () => {
      await mountShortcuts()
      useSettings().settingsOpen.value = true

      press({ key: 'H', shiftKey: true })
      expect(chrome.toggleHeaderAutoHide).toHaveBeenCalledTimes(1)

      press({ key: 'W', shiftKey: true })
      expect(chrome.toggleWorkspaceAutoHide).toHaveBeenCalledTimes(1)

      press({ key: 'L', ctrlKey: true, shiftKey: true })
      expect(chrome.lockNow).toHaveBeenCalledTimes(1)
    })
  })

  describe('recording a new combo', () => {
    it('captures the next chord and exits recording', async () => {
      await mountShortcuts()
      const cfg = useShortcutConfig()
      cfg.recording.value = 'add-widget'

      const e = press({ key: 'k', ctrlKey: true, altKey: true })

      expect(e.defaultPrevented).toBe(true)
      expect(cfg.getCombo('add-widget')).toBe('meta_alt_k')
      expect(cfg.recording.value).toBeNull()
      // The recorded chord must not ALSO run an action.
      expect(dash.addWidget).not.toHaveBeenCalled()
    })

    it('cancels on Escape without changing the binding', async () => {
      await mountShortcuts()
      const cfg = useShortcutConfig()
      cfg.recording.value = 'add-widget'

      press({ key: 'Escape' })
      expect(cfg.recording.value).toBeNull()
      expect(cfg.getCombo('add-widget')).toBe('shift_n')
    })

    // A bare modifier keydown arrives first; committing on it would bind "shift".
    it('stays in recording mode through the modifier keydowns', async () => {
      await mountShortcuts()
      const cfg = useShortcutConfig()
      cfg.recording.value = 'add-widget'

      press({ key: 'Shift', shiftKey: true })
      expect(cfg.recording.value).toBe('add-widget')

      press({ key: 'y', shiftKey: true })
      expect(cfg.getCombo('add-widget')).toBe('shift_y')
    })

    // Recording swallows EVERYTHING, or the key being recorded would also act.
    it('swallows unrelated keys while recording', async () => {
      await mountShortcuts()
      useShortcutConfig().recording.value = 'add-widget'

      const e = press({ key: 'z', ctrlKey: true })
      expect(e.defaultPrevented).toBe(true)
      expect(dash.undo).not.toHaveBeenCalled()
    })
  })

  describe('copilot controls', () => {
    it('does nothing while the Copilot panel is closed', async () => {
      await mountShortcuts()
      press({ key: 'n', ctrlKey: true, shiftKey: true })
      expect(copilot.newChat).not.toHaveBeenCalled()
    })

    // These are composer controls, so they must beat the focused-input guard —
    // the composer is an input, and it is where your hands already are.
    it('fires even while the composer is focused', async () => {
      await mountShortcuts()
      useCopilotPanel().copilotOpen.value = true
      const input = document.createElement('input')
      document.body.appendChild(input)
      input.focus()
      focused = input

      const e = press({ key: 'n', ctrlKey: true, shiftKey: true })
      await vi.waitFor(() => expect(copilot.newChat).toHaveBeenCalledTimes(1))
      expect(e.defaultPrevented).toBe(true)

      press({ key: 'b', altKey: true })
      expect(copilotPrefs.setReasoning).toHaveBeenCalledWith('balanced')

      press({ key: '3', ctrlKey: true, altKey: true })
      expect(copilotPrefs.toggle).toHaveBeenCalledWith('webSearch')

      press({ key: 's', ctrlKey: true, altKey: true })
      expect(copilotPrefs.toggleControlsOpen).toHaveBeenCalledTimes(1)
    })

    it('toggles the CRT skin', async () => {
      await mountShortcuts()
      const { copilotOpen, copilotCrt } = useCopilotPanel()
      copilotOpen.value = true
      const before = copilotCrt.value

      press({ key: '5', ctrlKey: true, altKey: true })
      expect(copilotCrt.value).toBe(!before)
      copilotCrt.value = before
    })

    // Trading rides on top of connectors — with connectors off there is nothing
    // for a trading toggle to mean.
    it('gates the trading toggle behind connectors', async () => {
      await mountShortcuts()
      useCopilotPanel().copilotOpen.value = true

      copilotPrefs.prefs.value = { ...copilotPrefs.prefs.value, connectorsEnabled: false }
      press({ key: '4', ctrlKey: true, altKey: true })
      expect(copilotPrefs.toggle).not.toHaveBeenCalledWith('tradingEnabled')

      copilotPrefs.prefs.value = { ...copilotPrefs.prefs.value, connectorsEnabled: true }
      press({ key: '4', ctrlKey: true, altKey: true })
      expect(copilotPrefs.toggle).toHaveBeenCalledWith('tradingEnabled')
    })
  })

  describe('every recordable shortcut', () => {
    it('fires the bound action on its default combo', async () => {
      await mountShortcuts()
      const handler = vi.fn()
      const focus = useWidgetFocus()
      focus.registerHandler('w1', handler)

      for (const def of SHORTCUT_DEFS) {
        vi.clearAllMocks()
        handler.mockClear()
        for (const flag of panelFlags()) flag.value = false
            dash.activeIndex.value = 1
        focus.focusedWidgetId.value = 'w1'
        copilotPrefs.prefs.value = { connectorsEnabled: true, widgetsEnabled: true, webSearch: false, tradingEnabled: false }
        if (def.id.startsWith('copilot-')) useCopilotPanel().copilotOpen.value = true

        const before = {
          tray: useToolbar().trayVisible.value,
          crt: useCopilotPanel().copilotCrt.value
        }
        const e = press(comboToPress(def.defaultCombo))
        expect(e.defaultPrevented, def.id).toBe(true)
        await assertShortcutFired(def.id, handler, before)
      }

      focus.unregisterHandler('w1')
    })
  })
})

// Sandboxed widget iframes own their own document, so the parent's keydown
// listener never sees a key pressed inside one. The iframe forwards a plain
// snapshot of the event instead, and this is the parent-side handler.
describe('handleWidgetShortcutKey', () => {
  const key = (over: Partial<ForwardedShortcutKey> = {}): ForwardedShortcutKey => ({
    key: 'E',
    code: 'KeyE',
    altKey: false,
    shiftKey: true,
    metaKey: false,
    ctrlKey: false,
    isComposing: false,
    keyCode: 69,
    ...over
  })

  beforeEach(() => {
    useShortcutConfig().resetAll()
    for (const flag of panelFlags()) flag.value = false
    useWidgetFocus().focusedWidgetId.value = null
  })

  it('focuses the forwarding widget and dispatches its action', () => {
    const handler = vi.fn()
    const focus = useWidgetFocus()
    focus.registerHandler('w9', handler)

    expect(handleWidgetShortcutKey(key(), 'w9')).toBe(true)
    expect(focus.focusedWidgetId.value).toBe('w9')
    expect(handler).toHaveBeenCalledWith('toggle-edit')
    focus.unregisterHandler('w9')
  })

  it('maps every forwardable id to its widget action', () => {
    const handler = vi.fn()
    const focus = useWidgetFocus()
    focus.registerHandler('w9', handler)

    handleWidgetShortcutKey(key({ key: 'l', keyCode: 76, shiftKey: false, altKey: true }), 'w9')
    handleWidgetShortcutKey(key({ key: 'O', code: 'KeyO', keyCode: 79 }), 'w9')
    handleWidgetShortcutKey(key({ key: 's', keyCode: 83, shiftKey: false, altKey: true }), 'w9')
    handleWidgetShortcutKey(key({ key: 'f', keyCode: 70, shiftKey: false, ctrlKey: true }), 'w9')
    handleWidgetShortcutKey(key({ key: 'F', keyCode: 70 }), 'w9')
    handleWidgetShortcutKey(key({ key: 'h', keyCode: 72, shiftKey: false, ctrlKey: true }), 'w9')
    handleWidgetShortcutKey(key({ key: 'Backspace', keyCode: 8, shiftKey: false }), 'w9')

    expect(handler.mock.calls.map(c => c[0]))
      .toEqual(['toggle-lock', 'toggle-tile', 'minimize', 'toggle-maximize', 'toggle-fullscreen', 'toggle-header', 'remove'])
    focus.unregisterHandler('w9')
  })

  it('reports an unhandled key so the iframe can keep it', () => {
    expect(handleWidgetShortcutKey(key({ key: 'q', keyCode: 81 }), 'w9')).toBe(false)
  })

  it('leaves bare K and O inside the widget iframe', () => {
    const focus = useWidgetFocus()
    const handler = vi.fn()
    focus.registerHandler('w9', handler)

    expect(handleWidgetShortcutKey(key({ key: 'k', code: 'KeyK', keyCode: 75, shiftKey: false }), 'w9')).toBe(false)
    expect(handleWidgetShortcutKey(key({ key: 'o', code: 'KeyO', keyCode: 79, shiftKey: false }), 'w9')).toBe(false)
    expect(handler).not.toHaveBeenCalled()
    expect(focus.focusedWidgetId.value).toBeNull()
    focus.unregisterHandler('w9')
  })

  it('declines while a panel is open, without stealing focus', () => {
    useSettings().settingsOpen.value = true
    const handler = vi.fn()
    const focus = useWidgetFocus()
    focus.registerHandler('w9', handler)

    expect(handleWidgetShortcutKey(key(), 'w9')).toBe(false)
    expect(focus.focusedWidgetId.value).toBeNull()
    expect(handler).not.toHaveBeenCalled()

    useSettings().settingsOpen.value = false
    focus.unregisterHandler('w9')
  })

  it('declines a composition keydown', () => {
    expect(handleWidgetShortcutKey(key({ isComposing: true }), 'w9')).toBe(false)
    expect(handleWidgetShortcutKey(key({ keyCode: 229 }), 'w9')).toBe(false)
  })

  it('declines an unbound action', () => {
    useShortcutConfig().setCombo('toggle-edit', '')
    expect(handleWidgetShortcutKey(key(), 'w9')).toBe(false)
  })

  // Focus lives inside the sandbox, so canvas zoom has to accept the same
  // forwarded snapshot widget chords do — otherwise +/− only work after
  // clicking empty canvas.
  it('zooms the canvas from a forwarded iframe key without stealing widget focus', () => {
    const handler = vi.fn()
    const focus = useWidgetFocus()
    focus.registerHandler('w9', handler)

    expect(handleWidgetShortcutKey(key({ key: '+', keyCode: 187, shiftKey: false }), 'w9')).toBe(true)
    expect(dash.zoomCanvas).toHaveBeenCalledWith(1)
    expect(focus.focusedWidgetId.value).toBeNull()
    expect(handler).not.toHaveBeenCalled()

    handleWidgetShortcutKey(key({ key: '-', keyCode: 189, shiftKey: false }), 'w9')
    expect(dash.zoomCanvas).toHaveBeenCalledWith(-1)

    handleWidgetShortcutKey(key({ key: '0', keyCode: 48, shiftKey: false }), 'w9')
    expect(dash.resetCanvasZoom).toHaveBeenCalledTimes(1)

    focus.unregisterHandler('w9')
  })

  // Spanish ISO: Shift + the + key produces `*` (code BracketRight).
  it('zooms from a forwarded iframe key whose Shift-rewritten glyph is not +/−', () => {
    expect(handleWidgetShortcutKey(key({ key: '*', shiftKey: true, code: 'BracketRight' }), 'w9')).toBe(true)
    expect(dash.zoomCanvas).toHaveBeenCalledWith(1)

    expect(handleWidgetShortcutKey(key({ key: '_', shiftKey: true, code: 'Slash' }), 'w9')).toBe(true)
    expect(dash.zoomCanvas).toHaveBeenCalledWith(-1)
  })

  it('dispatches every recordable shortcut from a forwarded iframe key', async () => {
    const handler = vi.fn()
    const focus = useWidgetFocus()
    focus.registerHandler('w9', handler)

    for (const def of SHORTCUT_DEFS) {
      vi.clearAllMocks()
      handler.mockClear()
      for (const flag of panelFlags()) flag.value = false
        dash.activeIndex.value = 1
      focus.focusedWidgetId.value = def.id.startsWith('toggle-') && def.group === 'Widgets' ? null : 'w9'
      if (def.id.startsWith('copilot-')) useCopilotPanel().copilotOpen.value = true
      if (def.id === 'deselect-widget') focus.focusedWidgetId.value = 'w9'

      const before = {
        tray: useToolbar().trayVisible.value,
        crt: useCopilotPanel().copilotCrt.value
      }
      expect(handleWidgetShortcutKey(forwardedFromCombo(def.defaultCombo), 'w9'), def.id).toBe(true)
      await assertShortcutFired(def.id, handler, before)
    }

    focus.unregisterHandler('w9')
  })

  it('keeps panel toggles alive from an iframe while another panel is open', () => {
    useSettings().settingsOpen.value = true
    expect(handleWidgetShortcutKey(key({ key: 'p', code: 'KeyP', keyCode: 80 }), 'w9')).toBe(true)
    expect(useConnectionsPanel().connectionsOpen.value).toBe(true)
  })

  it('jumps to a screen by number from a forwarded iframe key', () => {
    expect(handleWidgetShortcutKey(key({ key: '3', code: 'Digit3', shiftKey: false, keyCode: 51 }), 'w9')).toBe(true)
    expect(dash.goTo).toHaveBeenCalledWith(2)
  })
})

// The app shell of the full-page views (community feed, public profile) wires the
// shortcuts with `panelsOnly`: there is no canvas there, so nothing but the panel
// toggles (and the lock) may fire.
describe('tryDispatchShortcut — panelsOnly (the app shell)', () => {
  beforeEach(() => {
    useShortcutConfig().resetAll()
    for (const flag of panelFlags()) flag.value = false
    dash.goTo.mockClear()
  })

  it('toggles every panel by its own combo', () => {
    const cfg = useShortcutConfig()
    const toggles: Array<[string, { value: boolean }]> = [
      ['toggle-copilot', useCopilotPanel().copilotOpen],
      ['toggle-marketplace', useMarketplacePanel().marketplaceOpen],
      ['toggle-connectors', useConnectionsPanel().connectionsOpen],
      ['toggle-settings', useSettings().settingsOpen],
      ['toggle-account', useAccount().accountOpen]
    ]
    for (const [id, flag] of toggles) {
      for (const other of panelFlags()) other.value = false
      const combo = cfg.getCombo(id)
      expect(combo, id).toBeTruthy()
      expect(tryDispatchShortcut(forwardedFromCombo(combo!), { panelsOnly: true }), id).toBe(true)
      expect(flag.value, id).toBe(true)
    }
  })

  it('leaves the canvas shortcuts alone: no widget is added, no screen is switched', () => {
    const cfg = useShortcutConfig()
    for (const id of ['add-widget', 'add-screen', 'next-screen', 'find-widget', 'toggle-toolbar']) {
      const combo = cfg.getCombo(id)
      if (!combo) continue
      expect(tryDispatchShortcut(forwardedFromCombo(combo), { panelsOnly: true }), id).toBe(false)
    }
    expect(tryDispatchShortcut(forwardedFromCombo('3'), { panelsOnly: true })).toBe(false)
    expect(dash.goTo).not.toHaveBeenCalled()
  })
})
