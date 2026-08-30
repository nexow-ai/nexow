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
import { useAppShortcuts, handleWidgetShortcutKey, type ForwardedShortcutKey } from '~/composables/shortcuts/useAppShortcuts'
import { useShortcutConfig } from '~/composables/shortcuts/useShortcutConfig'
import { useWidgetFocus } from '~/composables/widgets/useWidgetFocus'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'
import { useCopilotPanel } from '~/composables/ui-chrome/useCopilotPanel'
import { useSettings } from '~/composables/settings/useSettings'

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
const mcOpen = ref(false)
const communityOpen = ref(false)

mockNuxtImport('useDashboards', () => () => dash)
mockNuxtImport('useCopilot', () => () => copilot)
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
mockNuxtImport('useBotsMissionControl', () => () => ({ mcOpen }))

/** Every panel flag onKeyDown consults, so a test can close all of them. */
function panelFlags() {
  return [
    useConnectionsPanel().connectionsOpen,
    useWidgetLibrary().libraryOpen,
    useBotsPanel().botsOpen,
    useAgentsPanel().agentsOpen,
    useCopilotPanel().copilotOpen,
    useAccount().accountOpen,
    communityOpen,
    useMarketplacePanel().marketplaceOpen,
    useThemesPanel().themesOpen,
    useSettings().settingsOpen
  ]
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
    mcOpen.value = false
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

  describe('listener lifecycle', () => {
    it('handles keys while mounted and stops on unmount', async () => {
      await mountShortcuts()
      press({ key: 'n' })
      expect(dash.addWidget).toHaveBeenCalledTimes(1)

      host!.unmount()
      host = null
      press({ key: 'n' })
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

      press({ key: 'n' })
      expect(dash.addWidget).not.toHaveBeenCalled()

      press({ key: 'j', ctrlKey: true })
      expect(dash.addWidget).toHaveBeenCalledTimes(1)
    })

    it('never fires an action that has been unbound', async () => {
      await mountShortcuts()
      useShortcutConfig().setCombo('add-widget', '')

      const e = press({ key: 'n' })
      expect(dash.addWidget).not.toHaveBeenCalled()
      expect(e.defaultPrevented).toBe(false)
    })

    it('routes widget actions through the focused widget', async () => {
      await mountShortcuts()
      const handler = vi.fn()
      const focus = useWidgetFocus()
      focus.registerHandler('w1', handler)
      focus.focusedWidgetId.value = 'w1'

      press({ key: 'e' })
      press({ key: 'l' })
      press({ key: 'k' })
      press({ key: 's' })
      press({ key: 'f' })
      press({ key: 'h' })
      press({ key: 'Backspace' })

      expect(handler.mock.calls.map(c => c[0])).toEqual([
        'toggle-edit', 'toggle-lock', 'toggle-tile', 'minimize', 'toggle-maximize', 'toggle-header', 'remove'
      ])

      press({ key: 'Escape' })
      expect(focus.focusedWidgetId.value).toBeNull()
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

    it('zooms the canvas on Alt +/−/0, including the unshifted = twin', async () => {
      await mountShortcuts()

      press({ key: '=', altKey: true })
      expect(dash.zoomCanvas).toHaveBeenCalledWith(1)

      press({ key: '-', altKey: true })
      expect(dash.zoomCanvas).toHaveBeenCalledWith(-1)

      press({ key: '0', altKey: true })
      expect(dash.resetCanvasZoom).toHaveBeenCalledTimes(1)

      // Bare =/− must not steal typing or clash with page zoom.
      dash.zoomCanvas.mockClear()
      press({ key: '=' })
      press({ key: '-' })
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

      press({ key: 't' })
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

      press({ key: 'n' })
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

      press({ key: 'n' })
      expect(dash.addWidget).not.toHaveBeenCalled()
    })

    // keydown fires mid-composition with e.key like 'Process'; acting on it would
    // fire a shortcut in the middle of someone typing Japanese.
    it('ignores IME composition keydowns', async () => {
      await mountShortcuts()
      press({ key: 'n', isComposing: true })
      expect(dash.addWidget).not.toHaveBeenCalled()

      press({ key: 'n', keyCode: 229 })
      expect(dash.addWidget).not.toHaveBeenCalled()
    })

    it('suppresses canvas shortcuts while a panel is open', async () => {
      await mountShortcuts()
      useSettings().settingsOpen.value = true

      const e = press({ key: 'n' })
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

      press({ key: 'p' })
      expect(connectionsOpen.value).toBe(true)

      press({ key: 'p' })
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
      expect(cfg.getCombo('add-widget')).toBe('n')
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
      expect(copilot.newChat).toHaveBeenCalledTimes(1)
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
})

// Sandboxed widget iframes own their own document, so the parent's keydown
// listener never sees a key pressed inside one. The iframe forwards a plain
// snapshot of the event instead, and this is the parent-side handler.
describe('handleWidgetShortcutKey', () => {
  const key = (over: Partial<ForwardedShortcutKey> = {}): ForwardedShortcutKey => ({
    key: 'e',
    altKey: false,
    shiftKey: false,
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

    handleWidgetShortcutKey(key({ key: 'l', keyCode: 76 }), 'w9')
    handleWidgetShortcutKey(key({ key: 'k', keyCode: 75 }), 'w9')
    handleWidgetShortcutKey(key({ key: 's', keyCode: 83 }), 'w9')
    handleWidgetShortcutKey(key({ key: 'f', keyCode: 70 }), 'w9')
    handleWidgetShortcutKey(key({ key: 'h', keyCode: 72 }), 'w9')
    handleWidgetShortcutKey(key({ key: 'Backspace', keyCode: 8 }), 'w9')

    expect(handler.mock.calls.map(c => c[0]))
      .toEqual(['toggle-lock', 'toggle-tile', 'minimize', 'toggle-maximize', 'toggle-header', 'remove'])
    focus.unregisterHandler('w9')
  })

  it('reports an unhandled key so the iframe can keep it', () => {
    expect(handleWidgetShortcutKey(key({ key: 'q', keyCode: 81 }), 'w9')).toBe(false)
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
  // forwarded snapshot widget chords do — otherwise Alt +/− only work after
  // clicking empty canvas.
  it('zooms the canvas from a forwarded iframe key without stealing widget focus', () => {
    const handler = vi.fn()
    const focus = useWidgetFocus()
    focus.registerHandler('w9', handler)

    expect(handleWidgetShortcutKey(key({ key: '=', altKey: true, keyCode: 187 }), 'w9')).toBe(true)
    expect(dash.zoomCanvas).toHaveBeenCalledWith(1)
    expect(focus.focusedWidgetId.value).toBeNull()
    expect(handler).not.toHaveBeenCalled()

    handleWidgetShortcutKey(key({ key: '-', altKey: true, keyCode: 189 }), 'w9')
    expect(dash.zoomCanvas).toHaveBeenCalledWith(-1)

    handleWidgetShortcutKey(key({ key: '0', altKey: true, keyCode: 48 }), 'w9')
    expect(dash.resetCanvasZoom).toHaveBeenCalledTimes(1)

    focus.unregisterHandler('w9')
  })
})
