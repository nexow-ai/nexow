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
//  3. That first mount waits for the browser's first idle slice. Ten panel trees
//     rendered on the boot tick is what put them all in the entry chunk and made a
//     phone parse the whole app before painting anything.
//
// The panels themselves are stubbed: each one boots its own data layer, and none
// of that is what this component does. The template asks for `LazyX`, which Nuxt
// resolves through X's auto-import, so the source names are mocked explicitly.

import { describe, it, expect, vi } from 'vitest'
import { mockComponent, mountSuspended } from '@nuxt/test-utils/runtime'
import PanelStack from '~/components/ui/PanelStack.vue'
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'

/** Panel id → the component the stack renders for it. */
const COMPONENT_FOR: Record<string, string> = {
  account: 'account-panel-stub',
  community: 'community-panel-stub',
  marketplace: 'marketplace-panel-stub',
  copilot: 'copilot-panel-stub',
  library: 'library-panel-stub',
  bots: 'bots-panel-stub',
  agents: 'agents-panel-stub',
  connectors: 'connections-panel-stub',
  themes: 'themes-panel-stub',
  settings: 'settings-panel-stub'
}

mockComponent('AccountPanel', { template: '<account-panel-stub />' })
mockComponent('CommunityPanel', { template: '<community-panel-stub />' })
mockComponent('MarketplacePanel', { template: '<marketplace-panel-stub />' })
mockComponent('CopilotPanel', { template: '<copilot-panel-stub />' })
mockComponent('LibraryPanel', { template: '<library-panel-stub />' })
mockComponent('BotsPanel', { template: '<bots-panel-stub />' })
mockComponent('AgentsPanel', { template: '<agents-panel-stub />' })
mockComponent('ConnectionsPanel', { template: '<connections-panel-stub />' })
mockComponent('ThemesPanel', { template: '<themes-panel-stub />' })
mockComponent('SettingsPanel', { template: '<settings-panel-stub />' })

const mount = (overlay: boolean) =>
  mountSuspended(PanelStack, { props: { overlay } })

/** The stack root — mountSuspended wraps the SFC in Suspense, so wrapper.element
 *  is an empty outer div; assertions must target .chrome-panel-stack. */
function stack(wrapper: Awaited<ReturnType<typeof mount>>) {
  return wrapper.get('.chrome-panel-stack')
}

/** Child tag names in DOM order. */
function order(el: Element): string[] {
  return [...el.children].map(c => c.tagName.toLowerCase())
}

const EXPECTED_ORDER = PANEL_ACTIONS.map(a => COMPONENT_FOR[a.id]!)

/** Mount, then wait out the warm-up (idle slice, or its deadline). */
async function warmed(overlay = false) {
  const wrapper = await mount(overlay)
  await vi.waitFor(
    () => expect(order(stack(wrapper).element)).toHaveLength(PANEL_ACTIONS.length),
    { timeout: 4000 }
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
  })

  it('pins itself to the right edge under the header in overlay mode', async () => {
    const root = stack(await mount(true))
    expect(root.classes()).toEqual(
      expect.arrayContaining(['chrome-panel-stack--overlay', 'fixed', 'top-(--nexow-chrome-bar-size)', 'bottom-0', 'right-0', 'z-[70]', 'h-auto'])
    )
    expect(root.classes()).not.toContain('relative')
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
})
