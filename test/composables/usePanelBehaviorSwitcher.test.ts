import { describe, expect, it, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick, type Ref } from 'vue'

// Coverage for the single-panel switcher (`panelSwitcher` / `switcherActive`): when active,
// opening a panel closes the rest, and toggling it on with several open keeps only the last
// (PANEL_ACTIONS strip order). This is the "one panel at a time" behavior.
//
// Its own file so usePanelBehavior's module-level wiring guards (`_switcherWired`, …) start
// clean — see the note in usePanelBehavior.test.ts on why these are composable, not DOM,
// assertions.

interface SwitcherProbe {
  panelSwitcher: Ref<boolean>
  accountOpen: Ref<boolean>
  libraryOpen: Ref<boolean>
  marketplaceOpen: Ref<boolean>
}

function resetAll() {
  // These prefs are useState singletons that survive between tests — reset them so a
  // switcher left on by an earlier case doesn't bleed into the next.
  useState<boolean>('nexow-panels-switcher').value = false
  useState<boolean>('nexow-panels-overlay').value = false
  useAccount().accountOpen.value = false
  useCommunity().communityOpen.value = false
  useCopilotPanel().copilotOpen.value = false
  useWidgetLibrary().libraryOpen.value = false
  useMarketplacePanel().marketplaceOpen.value = false
  useKwamiPanel().kwamiOpen.value = false
  useConnectionsPanel().connectionsOpen.value = false
  useThemesPanel().themesOpen.value = false
  useSettings().settingsOpen.value = false
  useState<string[]>('nexow-panels-open-order').value = []
  useState('nexow-panels-viewport-w').value = 1200
}

/** Mount a bare harness so usePanelBehavior's watches wire into a live component scope
 *  and hand back the refs the switcher acts on. */
async function mountSwitcher(seed?: (p: SwitcherProbe) => void): Promise<SwitcherProbe> {
  let probe!: SwitcherProbe
  const Harness = defineComponent({
    setup() {
      resetAll()
      const pb = usePanelBehavior()
      probe = {
        panelSwitcher: pb.panelSwitcher,
        accountOpen: useAccount().accountOpen,
        libraryOpen: useWidgetLibrary().libraryOpen,
        marketplaceOpen: useMarketplacePanel().marketplaceOpen
      }
      seed?.(probe)
      return () => h('div')
    }
  })
  await mountSuspended(Harness)
  await nextTick()
  return probe
}

describe('usePanelBehavior single-panel switcher', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    // Wide viewport so `isSmallScreen` never forces the switcher — we drive it explicitly.
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1200 })
  })

  it('closes the other panels when a new one opens while active', async () => {
    const p = await mountSwitcher()
    p.panelSwitcher.value = true
    await nextTick()

    p.libraryOpen.value = true
    await nextTick()
    expect(p.libraryOpen.value).toBe(true)

    // Opening marketplace while the switcher is active evicts library — one panel at a time.
    p.marketplaceOpen.value = true
    await nextTick()
    expect(p.libraryOpen.value).toBe(false)
    expect(p.marketplaceOpen.value).toBe(true)

    // And opening a third closes the second.
    p.accountOpen.value = true
    await nextTick()
    expect(p.marketplaceOpen.value).toBe(false)
    expect(p.accountOpen.value).toBe(true)
  })

  it('leaves multiple panels open while the switcher is off', async () => {
    const p = await mountSwitcher()
    // panelSwitcher defaults false, wide viewport ⇒ switcher inactive.
    p.libraryOpen.value = true
    p.marketplaceOpen.value = true
    await nextTick()

    expect(p.libraryOpen.value).toBe(true)
    expect(p.marketplaceOpen.value).toBe(true)
  })

  it('keeps only the last (strip order) when the switcher is toggled on with several open', async () => {
    const p = await mountSwitcher()
    p.libraryOpen.value = true
    p.marketplaceOpen.value = true
    await nextTick()
    expect(p.libraryOpen.value).toBe(true)
    expect(p.marketplaceOpen.value).toBe(true)

    // Turning the switcher on keeps the last in PANEL_ACTIONS order (marketplace after library).
    p.panelSwitcher.value = true
    await nextTick()
    expect(p.libraryOpen.value).toBe(false)
    expect(p.marketplaceOpen.value).toBe(true)
  })
})
