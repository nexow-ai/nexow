// The side-panel stack. Three invariants, all written down in the source's header
// because all three have bitten:
//
//  1. Every panel is mounted ONCE and stays mounted; push vs overlay is a class
//     swap, never a v-if. Tearing a panel down on an overlay toggle would throw
//     away the Agents/Bots graphs and every panel's scroll position.
//  2. DOM order matches PANEL_ACTIONS (the header strip, left → right) — the strip
//     and the stack have to agree or the panels come out shuffled relative to the
//     buttons that open them. The panels arrive asynchronously now, so the order
//     has to come from the TEMPLATE rather than from who finished loading first.
//  3. That first mount waits for the browser's first idle slice. Every panel tree
//     rendered on the boot tick is what put them all in the entry chunk and made a
//     phone parse the whole app before painting anything.
//
// The panels themselves are stubbed: each one boots its own data layer, and none
// of that is what this component does. The template asks for `LazyX`, which Nuxt
// resolves through X's auto-import, so the source names are mocked explicitly.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockComponent, mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PanelStack from '~/components/ui/PanelStack.vue'
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'
import { usePanelBehavior } from '~/composables/ui-chrome/usePanelBehavior'
import { usePanelExpand } from '~/composables/ui-chrome/usePanelExpand'

const { reloadNuxtApp } = vi.hoisted(() => ({ reloadNuxtApp: vi.fn() }))
mockNuxtImport('reloadNuxtApp', () => reloadNuxtApp)

/** Panel id → the component the stack renders for it. */
const COMPONENT_FOR: Record<string, string> = {
  account: 'account-panel-stub',
  reputation: 'reputation-panel-stub',
  community: 'community-panel-stub',
  marketplace: 'marketplace-panel-stub',
  store: 'store-panel-stub',
  copilot: 'copilot-panel-stub',
  kwami: 'kwami-panel-stub',
  library: 'library-panel-stub',
  bots: 'bots-panel-stub',
  agents: 'agents-panel-stub',
  connectors: 'connections-panel-stub',
  themes: 'themes-panel-stub',
  monitor: 'monitor-panel-stub',
  settings: 'settings-panel-stub'
}

mockComponent('AccountPanel', { template: '<account-panel-stub />' })
mockComponent('AccountReputationPanel', { template: '<reputation-panel-stub />' })
mockComponent('CommunityPanel', { template: '<community-panel-stub />' })
mockComponent('MarketplacePanel', { template: '<marketplace-panel-stub />' })
mockComponent('MarketplaceStorePanel', { template: '<store-panel-stub />' })
mockComponent('CopilotPanel', { template: '<copilot-panel-stub />' })
mockComponent('KwamiPanel', { template: '<kwami-panel-stub />' })
mockComponent('LibraryPanel', { template: '<library-panel-stub />' })
mockComponent('BotsPanel', { template: '<bots-panel-stub />' })
mockComponent('AgentsPanel', { template: '<agents-panel-stub />' })
mockComponent('ConnectionsPanel', { template: '<connections-panel-stub />' })
mockComponent('ThemesPanel', { template: '<themes-panel-stub />' })
mockComponent('MonitorPanel', { template: '<monitor-panel-stub />' })
mockComponent('SettingsPanel', { template: '<settings-panel-stub />' })

const mount = (overlay: boolean) =>
  mountSuspended(PanelStack, { props: { overlay } })

/** The stack root — mountSuspended wraps the SFC in Suspense, so wrapper.element
 *  is an empty outer div; assertions must target .chrome-panel-stack. */
function stack(wrapper: Awaited<ReturnType<typeof mount>>) {
  return wrapper.get('.chrome-panel-stack')
}

/** Panel tag names in DOM order. The maximized panel's backdrop also lives in the
 *  stack (it has to sit between the sheet and the other columns) — it is chrome,
 *  not a panel, so it never counts towards the strip order. */
function order(el: Element): string[] {
  return [...el.children]
    .filter(c => !c.classList.contains('chrome-panel-backdrop'))
    .map(c => c.tagName.toLowerCase())
}

const EXPECTED_ORDER = PANEL_ACTIONS.map(a => COMPONENT_FOR[a.id]!)

/** Mount, then wait out the warm-up (idle slice, or its deadline). */
async function warmed(overlay = false) {
  const wrapper = await mount(overlay)
  await vi.waitFor(
    () => expect(order(stack(wrapper).element)).toHaveLength(PANEL_ACTIONS.length),
    // The warm-up waits the idle period (8s of quiet input) before its first panel.
    { timeout: 16_000 }
  )
  return wrapper
}

describe('PanelStack', () => {
  it('mounts every panel in the strip, in strip order', async () => {
    const wrapper = await warmed()
    // Every strip button must have a panel behind it.
    expect(PANEL_ACTIONS.filter(a => !COMPONENT_FOR[a.id])).toEqual([])
    expect(order(stack(wrapper).element)).toEqual(EXPECTED_ORDER)
  })

  // The boot tick paints the dashboard, not ten panels nobody opened. Panels are
  // async chunks that arrive afterwards — this is what keeps them out of the entry
  // bundle a phone has to parse before the first frame.
  it('renders no panel on the first tick', async () => {
    const wrapper = await mount(false)
    expect(order(stack(wrapper).element)).toEqual([])
  })

  it('sits in flow and full height in push mode', async () => {
    const root = stack(await mount(false))
    expect(root.classes()).toEqual(expect.arrayContaining(['chrome-panel-stack', 'relative', 'z-[70]', 'h-full']))
    expect(root.classes()).not.toContain('fixed')
    expect(root.classes()).not.toContain('chrome-panel-stack--overlay')
    // --docked is what the chrome styles off: on the header's row, the panels hand
    // their title-bar rule to the accent and hung tab rows hang from it.
    expect(root.classes()).toContain('chrome-panel-stack--docked')
  })

  it('pins itself to the right edge under the header in overlay mode', async () => {
    const root = stack(await mount(true))
    expect(root.classes()).toEqual(
      expect.arrayContaining(['chrome-panel-stack--overlay', 'fixed', 'top-(--nexow-chrome-bar-size)', 'bottom-0', 'right-0', 'z-[70]', 'h-auto'])
    )
    expect(root.classes()).not.toContain('relative')
    expect(root.classes()).not.toContain('chrome-panel-stack--docked')
  })

  it('stays above the header and both docks in either mode', async () => {
    // z-[70] beats the header (z-50), the bottom dock (z-35) and the toolbar dock
    // (z-30) — panel chrome must never be painted over by their glows.
    for (const overlay of [false, true]) {
      expect(stack(await mount(overlay)).classes()).toContain('z-[70]')
    }
  })

  it('keeps every panel mounted when overlay is toggled', async () => {
    const wrapper = await warmed()
    const root = stack(wrapper)
    const before = order(root.element)
    const instances = [...root.element.children]

    await wrapper.setProps({ overlay: true })
    expect(order(root.element)).toEqual(before)
    // Same element objects: a class swap, not a remount.
    expect([...root.element.children]).toEqual(instances)

    await wrapper.setProps({ overlay: false })
    expect([...root.element.children]).toEqual(instances)
  })

  // A dead Lazy* import (Nuxt restart 503, stale deploy hash) is sticky in the
  // browser's module map — remounting the same URL never retries the network.
  // PanelStack recovers by reloading the app once; open state is in sessionStorage
  // so the panel the user wanted comes back with the reload.
  it('reloads the app when a panel chunk fails to load', async () => {
    reloadNuxtApp.mockClear()
    await warmed()
    vi.useFakeTimers()
    try {
      // Warm-up failure of a closed panel stays quiet; the reload fires when the
      // user opens it (or when an already-open panel's chunk dies).
      window.dispatchEvent(new ErrorEvent('error', {
        error: new TypeError(
          'Failed to fetch dynamically imported module: http://127.0.0.1:3000/_nuxt/components/marketplace/MarketplacePanel.vue'
        )
      }))
      usePanelBehavior().setPanelOpen('marketplace', true)
      await nextTick()
      await vi.advanceTimersByTimeAsync(2_000)
      expect(reloadNuxtApp).toHaveBeenCalledWith({ force: true, persistState: true })
    }
    finally {
      vi.useRealTimers()
      try { sessionStorage.removeItem('nexow-panel-chunk-reload') }
      catch { /* jsdom */ }
    }
  })

  // Maximizing a panel is a REPOSITION (see usePanelExpand): the stack only owns
  // the two pieces one panel can't — the shared backdrop, and lifting the whole
  // stacking context over the chrome accent while the sheet is up.
  describe('maximized panel', () => {
    beforeEach(() => {
      const { setPanelOpen } = usePanelBehavior()
      const { collapsePanel } = usePanelExpand()
      collapsePanel()
      for (const a of PANEL_ACTIONS) setPanelOpen(a.id, false)
    })

    it('paints a backdrop and clears the chrome accent while a panel is expanded', async () => {
      const wrapper = await warmed()
      expect(stack(wrapper).find('.chrome-panel-backdrop').exists()).toBe(false)
      expect(stack(wrapper).classes()).toContain('z-[70]')

      usePanelBehavior().setPanelOpen('library', true)
      usePanelExpand().togglePanelExpanded('library')
      await nextTick()

      expect(stack(wrapper).find('.chrome-panel-backdrop').exists()).toBe(true)
      // z-80 is the chrome accent; the sheet is a modal over the whole app.
      expect(stack(wrapper).classes()).toContain('z-[85]')
      expect(stack(wrapper).classes()).not.toContain('z-[70]')
      // Still every panel, still in strip order — expanding remounts nothing.
      expect(order(stack(wrapper).element)).toEqual(EXPECTED_ORDER)
    })

    it('ignores an expanded id whose panel is not open', async () => {
      const wrapper = await warmed()
      usePanelExpand().togglePanelExpanded('library')
      await nextTick()
      expect(stack(wrapper).find('.chrome-panel-backdrop').exists()).toBe(false)
    })

    it('restores the panel when the backdrop is clicked', async () => {
      const wrapper = await warmed()
      usePanelBehavior().setPanelOpen('library', true)
      usePanelExpand().togglePanelExpanded('library')
      await nextTick()

      await stack(wrapper).find('.chrome-panel-backdrop').trigger('click')
      expect(usePanelExpand().expandedPanelId.value).toBe(null)
    })

    it('restores the panel on Escape', async () => {
      await warmed()
      usePanelBehavior().setPanelOpen('library', true)
      usePanelExpand().togglePanelExpanded('library')
      await nextTick()

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      expect(usePanelExpand().expandedPanelId.value).toBe(null)
    })

    // Closing a maximized panel must not leave the expansion armed, or reopening
    // it later would come back as a sheet nobody asked for.
    it('restores the panel when it is closed', async () => {
      await warmed()
      const { setPanelOpen } = usePanelBehavior()
      setPanelOpen('library', true)
      usePanelExpand().togglePanelExpanded('library')
      await nextTick()

      setPanelOpen('library', false)
      await nextTick()
      expect(usePanelExpand().expandedPanelId.value).toBe(null)
    })
  })
})

// Opening and closing are a width snap plus a compositor slide (see the source): the
// stack marks the panel root for the slide's duration, and holds a closing panel's
// column at its width while the content leaves.
describe('PanelStack slide', () => {
  it('marks a panel sliding in, then out with its width held, and clears both', async () => {
    const wrapper = await warmed()
    const { setPanelOpen, widthFor } = usePanelBehavior()
    const pane = () => stack(wrapper).element.querySelector('library-panel-stub')!

    setPanelOpen('library', true)
    await wrapper.vm.$nextTick()
    expect(pane().classList.contains('chrome-panel-sliding-in')).toBe(true)
    await new Promise(r => setTimeout(r, 260))
    expect(pane().classList.contains('chrome-panel-sliding-in')).toBe(false)

    setPanelOpen('library', false)
    await wrapper.vm.$nextTick()
    expect(pane().classList.contains('chrome-panel-sliding-out')).toBe(true)
    expect(pane().getAttribute('style')).toContain(`--nexow-panel-w: ${widthFor('library')}px`)
    await new Promise(r => setTimeout(r, 260))
    expect(pane().classList.contains('chrome-panel-sliding-out')).toBe(false)
    expect(pane().getAttribute('style') ?? '').not.toContain('--nexow-panel-w')
  })
})

