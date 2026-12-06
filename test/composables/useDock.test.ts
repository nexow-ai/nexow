import { afterEach, describe, expect, it, beforeEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick } from 'vue'
import { toolbarUnderDock } from '~/composables/ui-chrome/useDock'

// COMPOSABLE tests: assertions read the reactive refs useDock derives, never
// the DOM (this Nuxt/happy-dom environment doesn't re-render a component after
// a post-mount state change — see usePanelBehavior.test.ts).

type DockApi = ReturnType<typeof useDock>

function resetChromeState(viewport: number) {
  useState('nexow-panels-viewport-w').value = viewport
  useState('nexow-panels-small-screen').value = false
  useState<string[]>('nexow-panels-open-order').value = []
  useState('nexow-dock-pos').value = 1
  useState('nexow-dock-items').value = {}
  useState('nexow-dock-size').value = 'sm'
  useState('nexow-dock-width').value = 200
  useState('nexow-dock-dragging').value = false
  useState('nexow-dock-collapsed').value = false
  useState('nexow-dock-held').value = false
  useState('nexow-dock-autohide').value = true
}

function resetAllPanels() {
  useConnectionsPanel().connectionsOpen.value = false
  useWidgetLibrary().libraryOpen.value = false
  useCopilotPanel().copilotOpen.value = false
  useAccount().accountOpen.value = false
  useCommunity().communityOpen.value = false
  useSettings().settingsOpen.value = false
}

/** Mount a bare harness so useDock (and the usePanelBehavior it reads) wire
 *  into a live component scope. `seed` runs inside setup, before assertions. */
async function mountDock(viewport = 1200, seed?: (dock: DockApi) => void): Promise<DockApi> {
  let dock!: DockApi
  const Harness = defineComponent({
    setup() {
      resetChromeState(viewport)
      resetAllPanels()
      dock = useDock()
      seed?.(dock)
      return () => h('div')
    }
  })
  await mountSuspended(Harness)
  await nextTick()
  return dock
}

describe('useDock travel range', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1200 })
  })

  it('sits at the right corner by default (pos = 1)', async () => {
    const dock = await mountDock(1200)
    // travel = 1200 − 200 (pill) − 2×12 (gaps) = 976 → left = 12 + 976 = 988.
    expect(dock.travel.value).toBe(976)
    expect(dock.dockLeft.value).toBe(988)
    expect(dock.dockRight.value).toBe(1188)
  })

  it('stops the travel at the open panel strip in push mode', async () => {
    const dock = await mountDock(1200)
    useWidgetLibrary().libraryOpen.value = true // 420 default width
    await nextTick()

    // 1200 − 420 (panel) − 200 − 24 = 556 → docked right = 12 + 556 + 200 = 768,
    // i.e. 12px clear of the panel's left edge at x=780.
    expect(dock.travel.value).toBe(556)
    expect(dock.dockRight.value).toBe(768)
  })

  it('keeps full-width travel in overlay mode (pill slides under the panels)', async () => {
    const dock = await mountDock(1200, () => {
      usePanelBehavior().panelOverlay.value = true
    })
    useWidgetLibrary().libraryOpen.value = true
    await nextTick()

    expect(dock.travel.value).toBe(976)
    expect(dock.dockRight.value).toBe(1188)
  })

  it('centers the pill on small screens regardless of pos', async () => {
    const dock = await mountDock(1200, (d) => {
      d.pos.value = 0
      useState('nexow-panels-small-screen').value = true
    })
    expect(dock.dockLeft.value).toBe(500) // (1200 − 200) / 2
  })

  it('nudges by px along the travel and clamps at the ends', async () => {
    const dock = await mountDock(1200)
    dock.nudge(-244) // 244 / 976 = 0.25 of the travel
    expect(dock.pos.value).toBeCloseTo(0.75)
    dock.nudge(2000)
    expect(dock.pos.value).toBe(1)
    dock.setPos(-4)
    expect(dock.pos.value).toBe(0)
    expect(dock.dockLeft.value).toBe(12)
  })
})

describe('useDock items and popup anchoring', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1200 })
  })

  it('toggles items but refuses to hide the last visible one', async () => {
    const dock = await mountDock(1200)
    // Default cluster: the original three, Kwami's mic and Community; the other
    // panel shortcuts are opt-in.
    expect(dock.visibleItems.value).toEqual(['copilot', 'kwami', 'community', 'notifications', 'messages'])

    dock.toggleItem('copilot')
    dock.toggleItem('kwami')
    dock.toggleItem('community')
    dock.toggleItem('notifications')
    expect(dock.visibleItems.value).toEqual(['messages'])

    dock.toggleItem('messages') // last one — must stay
    expect(dock.isItemVisible('messages')).toBe(true)

    dock.toggleItem('copilot') // re-show a default item
    dock.toggleItem('settings') // opt a panel shortcut in
    expect(dock.visibleItems.value).toEqual(['copilot', 'settings', 'messages'])
  })

  it('anchors popups to the pill, clamped fully on-screen', async () => {
    const dock = await mountDock(1200)
    // Docked right: popup right edge tracks the dock's (1200 − 1188 = 12).
    expect(dock.popupRight(384)).toBe(12)

    // Docked left: preferred left would be negative, so the card shifts right
    // (right inset 1200 − 384 − 12) and stays fully on-screen.
    dock.setPos(0)
    expect(dock.popupRight(384)).toBe(804)
  })

  it('shifts popups over the panel strip when the dock sits left of open panels', async () => {
    // Push mode reserves the open panel strip; parking the pill at the left of
    // that shortened travel puts a 384-wide popup past the left screen edge if
    // it stayed right-aligned to the dock. popupRight must slide it right
    // (over the panels) instead.
    const dock = await mountDock(1200)
    useCommunity().communityOpen.value = true
    await nextTick()
    dock.setPos(0)

    expect(dock.dockRight.value - 384).toBeLessThan(12)
    expect(dock.popupRight(384)).toBe(804)
  })
})

describe('useDock auto-hide', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1200 })
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('folds into the puck once idle, keeping the anchored edge put', async () => {
    const dock = await mountDock(1200)
    dock.armIdle()
    expect(dock.collapsed.value).toBe(false)

    vi.advanceTimersByTime(2500)
    expect(dock.collapsed.value).toBe(true)
    // sm puck = 36px button + a 3px ring + 1px border each side; docked right,
    // so the right edge stays at 1188 and only the left one moves in.
    expect(dock.renderedWidth.value).toBe(44)
    expect(dock.dockRight.value).toBe(1188)
    expect(dock.dockLeft.value).toBe(1144)
    dock.cancelIdle()
  })

  it('holds the pill open while something needs it, then resumes the countdown', async () => {
    const dock = await mountDock(1200)
    dock.hold(true) // pointer inside / popup open / drag in flight
    vi.advanceTimersByTime(10_000)
    expect(dock.collapsed.value).toBe(false)

    dock.hold(false)
    vi.advanceTimersByTime(2500)
    expect(dock.collapsed.value).toBe(true)

    dock.wake() // hover on the puck
    expect(dock.collapsed.value).toBe(false)
    vi.advanceTimersByTime(2499)
    expect(dock.collapsed.value).toBe(false)
    vi.advanceTimersByTime(1)
    expect(dock.collapsed.value).toBe(true)
    dock.cancelIdle()
  })

  it('stays minimized while the menu that minimized it is still held open', async () => {
    const dock = await mountDock(1200)
    // "Minimize dock" is selected from the right-click menu — which is itself a
    // hold (pointer on the pill, menu open). A hold must not unfold it.
    dock.hold(true)
    dock.toggleMinimized()
    expect(dock.collapsed.value).toBe(true)
    dock.hold(true)
    expect(dock.collapsed.value).toBe(true)

    dock.hold(false) // menu closed, pointer gone
    expect(dock.collapsed.value).toBe(true)

    dock.toggleMinimized() // unchecking it unfolds
    expect(dock.collapsed.value).toBe(false)
    dock.cancelIdle()
  })

  it('pins the pill open when auto-hide is switched off', async () => {
    const dock = await mountDock(1200)
    dock.toggleAutoHide()
    expect(dock.autoHide.value).toBe(false)

    vi.advanceTimersByTime(10_000)
    expect(dock.collapsed.value).toBe(false)
    expect(dock.renderedWidth.value).toBe(200)

    dock.toggleAutoHide()
    vi.advanceTimersByTime(2500)
    expect(dock.collapsed.value).toBe(true)
    dock.cancelIdle()
  })
})

// The dock lifts over a toolbar on the window floor ONLY when the toolbar runs under it;
// side by side, both keep the bottom. Judged against the UNFOLDED pill, so folding into the
// puck never drops it and unfolding never lifts it back under the pointer.
describe('useDock and a floor toolbar', () => {
  afterEach(() => {
    useState('nexow-panels-viewport-w').value = 0
  })

  it('lifts only when the toolbar overlaps the pill (or comes within the gap)', () => {
    const dock = { left: 900, right: 1100 }
    expect(toolbarUnderDock({ start: 950, end: 1200 }, dock)).toBe(true) // under it
    expect(toolbarUnderDock({ start: 100, end: 400 }, dock)).toBe(false) // far left
    expect(toolbarUnderDock({ start: 1105, end: 1300 }, dock)).toBe(true) // within the gap
    expect(toolbarUnderDock({ start: 1120, end: 1300 }, dock)).toBe(false) // clear of it
    // Not measured yet: assume underneath rather than stack one on the other.
    expect(toolbarUnderDock(null, dock)).toBe(true)
  })

  it('keeps the unfolded footprint while the pill is folded', async () => {
    const dock = await mountDock(1200)
    dock.setPos(0.5)
    const open = { ...dock.expandedSpan.value }
    expect(open.right - open.left).toBe(200)
    dock.collapsed.value = true
    await nextTick()
    expect(dock.expandedSpan.value).toEqual(open)
    // The puck sits inside it.
    expect(dock.dockLeft.value).toBeGreaterThanOrEqual(open.left)
    expect(dock.dockRight.value).toBeLessThanOrEqual(open.right)
    dock.collapsed.value = false
  })
})
