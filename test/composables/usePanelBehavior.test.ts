import { describe, expect, it, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick, type Ref, type ComputedRef } from 'vue'

// These are COMPOSABLE tests: they assert the reactive state usePanelBehavior derives,
// read straight off the refs, rather than a rendered string.
//
// (They must not go through the DOM. usePanelBehavior only wires its watches inside a
// component setup — hence the mounted harness below — but this Nuxt/happy-dom
// environment never re-renders a component after a post-mount state change: the initial
// render doesn't subscribe to its refs, though $forceUpdate repaints correctly. Asserting
// on wrapper.text() therefore reads the pre-mutation DOM forever, which is what made the
// overflow cases look broken when the composable was in fact computing the right answer.)

interface PanelProbe {
  connectionsOpen: Ref<boolean>
  libraryOpen: Ref<boolean>
  botsOpen: Ref<boolean>
  agentsOpen: Ref<boolean>
  overlayActive: ComputedRef<boolean>
  overlayLocked: ComputedRef<boolean>
  panelOverlay: Ref<boolean>
  openPanelsWidth: ComputedRef<number>
  isResizing: Ref<boolean>
  setWidth: (id: string, px: number) => void
}

function resetOverlayState(viewport = 1200) {
  useState('nexow-panels-viewport-w').value = viewport
  useState<string[]>('nexow-panels-open-order').value = []
}

function resetAllPanels() {
  useConnectionsPanel().connectionsOpen.value = false
  useWidgetLibrary().libraryOpen.value = false
  useBotsPanel().botsOpen.value = false
  useAgentsPanel().agentsOpen.value = false
  useCopilotPanel().copilotOpen.value = false
  useAccount().accountOpen.value = false
  useCommunity().communityOpen.value = false
  useThemesPanel().themesOpen.value = false
  useSettings().settingsOpen.value = false
  useState<string[]>('nexow-panels-open-order').value = []
}

/** Mount a bare harness so usePanelBehavior's watches wire into a live component scope,
 *  and hand the caller the resulting refs. `seed` runs inside setup, before the watches
 *  observe anything. */
async function mountPanels(viewport: number, seed?: (p: PanelProbe) => void): Promise<PanelProbe> {
  let probe!: PanelProbe
  const Harness = defineComponent({
    setup() {
      resetOverlayState(viewport)
      resetAllPanels()
      const pb = usePanelBehavior()
      probe = {
        connectionsOpen: useConnectionsPanel().connectionsOpen,
        libraryOpen: useWidgetLibrary().libraryOpen,
        botsOpen: useBotsPanel().botsOpen,
        agentsOpen: useAgentsPanel().agentsOpen,
        overlayActive: pb.overlayActive,
        overlayLocked: pb.overlayLocked,
        panelOverlay: pb.panelOverlay,
        openPanelsWidth: pb.openPanelsWidth,
        isResizing: pb.isResizing,
        setWidth: pb.setWidth
      }
      seed?.(probe)
      return () => h('div')
    }
  })
  await mountSuspended(Harness)
  await nextTick()
  return probe
}

describe('usePanelBehavior overlay auto-force', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1200 })
  })

  it('forces overlay when several panels open would cramp the header in push mode', async () => {
    localStorage.setItem('nexow-panels-switcher', 'false')
    localStorage.setItem('nexow-panels-overlay', 'false')

    // connectors 384 + library 320 + bots 420 = 1124 of a 1200 viewport, leaving the app
    // column far under MIN_APP_COLUMN_W (560) → overlay is forced on and locked.
    const p = await mountPanels(1200, (p) => {
      p.connectionsOpen.value = true
      p.libraryOpen.value = true
      p.botsOpen.value = true
    })
    await nextTick()

    expect(p.overlayActive.value).toBe(true)
    expect(p.overlayLocked.value).toBe(true)
    expect(p.panelOverlay.value).toBe(false) // forced, not user-enabled
  })

  it('releases forced overlay once enough panels close', async () => {
    localStorage.setItem('nexow-panels-switcher', 'false')
    localStorage.setItem('nexow-panels-overlay', 'false')

    const p = await mountPanels(1200, (p) => {
      p.connectionsOpen.value = true
      p.libraryOpen.value = true
      p.botsOpen.value = true
    })
    await nextTick()
    expect(p.overlayActive.value).toBe(true)
    expect(p.overlayLocked.value).toBe(true)

    // Down to a single panel — the app column fits again, so the force is released.
    p.connectionsOpen.value = false
    p.libraryOpen.value = false
    await nextTick()

    expect(p.overlayActive.value).toBe(false)
    expect(p.overlayLocked.value).toBe(false)
  })

  it('does not lock overlay when the user already enabled it', async () => {
    localStorage.setItem('nexow-panels-switcher', 'false')
    localStorage.setItem('nexow-panels-overlay', 'true')

    const p = await mountPanels(1200, (p) => {
      p.panelOverlay.value = true
      p.connectionsOpen.value = true
      p.libraryOpen.value = true
      p.botsOpen.value = true
    })
    await nextTick()

    expect(p.overlayActive.value).toBe(true)
    expect(p.overlayLocked.value).toBe(false) // user's own choice — toggle stays free
  })
})

describe('usePanelBehavior panel overflow', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 900 })
  })

  it('closes older panels when a new open would overflow', async () => {
    // 900 viewport − 28 docked rail = 872 budget in overlay mode.
    const p = await mountPanels(900, (p) => { p.panelOverlay.value = true })

    p.libraryOpen.value = true // 320
    p.botsOpen.value = true // 420 → 740, still fits
    await nextTick()
    expect(p.openPanelsWidth.value).toBe(740)

    p.agentsOpen.value = true // +420 → 1160 > 864, so the oldest (bots) is evicted
    await nextTick()

    expect(p.libraryOpen.value).toBe(true)
    expect(p.botsOpen.value).toBe(false)
    expect(p.agentsOpen.value).toBe(true)
    expect(p.openPanelsWidth.value).toBe(740)
  })

  it('closes overflow panels after a resize drag ends', async () => {
    const p = await mountPanels(900, (p) => { p.panelOverlay.value = true })

    p.libraryOpen.value = true // 320
    p.botsOpen.value = true // 420
    await nextTick()
    expect(p.botsOpen.value).toBe(true)
    expect(p.openPanelsWidth.value).toBe(740)

    // Widening bots to 640 puts the pair at 960 > 864. The fit is only enforced once the
    // drag ENDS, and the most recently opened panel (bots) is the one that gives way.
    p.isResizing.value = true
    p.setWidth('bots', 640)
    p.isResizing.value = false
    await nextTick()

    expect(p.botsOpen.value).toBe(false)
    expect(p.openPanelsWidth.value).toBe(320)
  })

  it('counts the themes panel in openPanelsWidth', async () => {
    const p = await mountPanels(1200)
    useThemesPanel().themesOpen.value = true
    await nextTick()
    expect(p.openPanelsWidth.value).toBe(320)
  })
})
