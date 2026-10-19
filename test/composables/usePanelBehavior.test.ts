import { describe, expect, it, afterEach, beforeEach } from 'vitest'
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
  marketplaceOpen: Ref<boolean>
  kwamiOpen: Ref<boolean>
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
  useMarketplacePanel().marketplaceOpen.value = false
  useKwamiPanel().kwamiOpen.value = false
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
        marketplaceOpen: useMarketplacePanel().marketplaceOpen,
        kwamiOpen: useKwamiPanel().kwamiOpen,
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

    // connectors 384 + library 320 + marketplace 420 = 1124 of a 1200 viewport, leaving the app
    // column far under MIN_APP_COLUMN_W (560) → overlay is forced on and locked.
    const p = await mountPanels(1200, (p) => {
      p.connectionsOpen.value = true
      p.libraryOpen.value = true
      p.marketplaceOpen.value = true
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
      p.marketplaceOpen.value = true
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
      p.marketplaceOpen.value = true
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
    // 900 viewport − 24 docked rail = 876 budget in overlay mode.
    const p = await mountPanels(900, (p) => { p.panelOverlay.value = true })

    p.libraryOpen.value = true // 320
    p.marketplaceOpen.value = true // 420 → 740, still fits
    await nextTick()
    expect(p.openPanelsWidth.value).toBe(740)

    p.kwamiOpen.value = true // +380 → 1120 > 864, so the most recent other (marketplace) is evicted
    await nextTick()

    expect(p.libraryOpen.value).toBe(true)
    expect(p.marketplaceOpen.value).toBe(false)
    expect(p.kwamiOpen.value).toBe(true)
    expect(p.openPanelsWidth.value).toBe(700)
  })

  it('closes overflow panels after a resize drag ends', async () => {
    const p = await mountPanels(900, (p) => { p.panelOverlay.value = true })

    p.libraryOpen.value = true // 320
    p.marketplaceOpen.value = true // 420
    await nextTick()
    expect(p.marketplaceOpen.value).toBe(true)
    expect(p.openPanelsWidth.value).toBe(740)

    // Widening marketplace to 640 puts the pair at 960 > 864. The fit is only enforced once the
    // drag ENDS, and the most recently opened panel (marketplace) is the one that gives way.
    p.isResizing.value = true
    p.setWidth('marketplace', 640)
    p.isResizing.value = false
    await nextTick()

    expect(p.marketplaceOpen.value).toBe(false)
    expect(p.openPanelsWidth.value).toBe(320)
  })

  it('counts the themes panel in openPanelsWidth', async () => {
    const p = await mountPanels(1200)
    useThemesPanel().themesOpen.value = true
    await nextTick()
    expect(p.openPanelsWidth.value).toBe(320)
  })
})

describe('usePanelBehavior same-size panels', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1600 })
    useState<Record<string, number>>('nexow-panels-width').value = {}
    useState<boolean>('nexow-panels-same-size').value = false
  })

  interface SameSizeProbe {
    setWidth: (id: string, px: number) => void
    widthFor: (id: string) => number
    panelSameSize: Ref<boolean>
    libraryOpen: Ref<boolean>
    marketplaceOpen: Ref<boolean>
  }

  async function mountSameSize(): Promise<SameSizeProbe> {
    let probe!: SameSizeProbe
    const Harness = defineComponent({
      setup() {
        resetOverlayState(1600)
        resetAllPanels()
        useState<Record<string, number>>('nexow-panels-width').value = {}
        const pb = usePanelBehavior()
        probe = {
          setWidth: pb.setWidth,
          widthFor: pb.widthFor,
          panelSameSize: pb.panelSameSize,
          libraryOpen: useWidgetLibrary().libraryOpen,
          marketplaceOpen: useMarketplacePanel().marketplaceOpen
        }
        return () => h('div')
      }
    })
    await mountSuspended(Harness)
    await nextTick()
    return probe
  }

  it('writes one resize to every panel while same-size is on', async () => {
    const p = await mountSameSize()
    p.panelSameSize.value = true
    await nextTick()

    p.setWidth('library', 500)
    await nextTick()

    expect(p.widthFor('library')).toBe(500)
    expect(p.widthFor('marketplace')).toBe(500)
    expect(p.widthFor('kwami')).toBe(500)
    expect(p.widthFor('settings')).toBe(500)
  })

  it('equalizes all panels to the open panel when the pref turns on', async () => {
    const p = await mountSameSize()
    p.setWidth('marketplace', 480)
    p.marketplaceOpen.value = true
    await nextTick()

    expect(p.widthFor('library')).not.toBe(480)

    p.panelSameSize.value = true
    await nextTick()

    expect(p.widthFor('marketplace')).toBe(480)
    expect(p.widthFor('library')).toBe(480)
    expect(p.widthFor('connectors')).toBe(480)
  })

  it('keeps per-panel widths independent when same-size is off', async () => {
    const p = await mountSameSize()
    p.setWidth('library', 300)
    p.setWidth('marketplace', 500)
    await nextTick()

    expect(p.widthFor('library')).toBe(300)
    expect(p.widthFor('marketplace')).toBe(500)
  })
})

describe('usePanelBehavior phone view', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 })
  })

  interface PhoneProbe {
    widthFor: (id: string) => number
    overlayActive: ComputedRef<boolean>
    isPhone: Ref<boolean>
    libraryOpen: Ref<boolean>
  }

  // happy-dom stubs matchMedia to matches=false, so the phone flag never flips on its
  // own here — drive `isPhone` (the shared small-screen useState) directly after mount.
  async function mountPhone(): Promise<PhoneProbe> {
    let probe!: PhoneProbe
    const Harness = defineComponent({
      setup() {
        resetOverlayState(390)
        resetAllPanels()
        useState('nexow-panels-width').value = {}
        const pb = usePanelBehavior()
        probe = {
          widthFor: pb.widthFor,
          overlayActive: pb.overlayActive,
          isPhone: pb.isPhone,
          libraryOpen: useWidgetLibrary().libraryOpen
        }
        return () => h('div')
      }
    })
    await mountSuspended(Harness)
    await nextTick()
    return probe
  }

  it('spans the full viewport and forces overlay for the single open panel', async () => {
    const p = await mountPhone()
    p.isPhone.value = true
    p.libraryOpen.value = true
    await nextTick()

    expect(p.overlayActive.value).toBe(true)
    expect(p.widthFor('library')).toBe(390) // window width, not the 320 default
  })

  it('never persists the viewport-derived width over the stored desktop column', async () => {
    const p = await mountPhone()
    p.isPhone.value = true
    p.libraryOpen.value = true
    await nextTick()

    // enforcePanelFit is a no-op on phones, so opening the panel must not stamp a
    // 390px override into the persisted per-panel widths map.
    expect(useState<Record<string, number>>('nexow-panels-width').value.library).toBeUndefined()
  })
})

// The chrome that positions itself in px off `viewportW` (the toolbar tray, the
// dock pill) lives inside the CSS-zoomed root, so the tracked width has to be in
// the same LAYOUT px as the panel columns it is weighed against — window.innerWidth
// is not, and CSS zoom fires no resize event to correct it.
describe('usePanelBehavior viewport width under UI zoom', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1200 })
    useState('nexow-ui-zoom').value = 1
  })

  afterEach(() => {
    useState('nexow-ui-zoom').value = 1
  })

  it('tracks the zoomed layout width, not the raw window width', async () => {
    await mountPanels(1200)

    useState('nexow-ui-zoom').value = 1.5
    await nextTick()
    expect(useState('nexow-panels-viewport-w').value).toBe(800)

    useState('nexow-ui-zoom').value = 0.5
    await nextTick()
    expect(useState('nexow-panels-viewport-w').value).toBe(2400)
  })
})
