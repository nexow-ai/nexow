// The side-panel stack. Two invariants, both written down in the source's header
// because both have bitten:
//
//  1. Every panel is mounted ONCE and stays mounted; push vs overlay is a class
//     swap, never a v-if. Tearing a panel down on an overlay toggle would throw
//     away the Agents/Bots graphs and every panel's scroll position.
//  2. DOM order matches PANEL_ACTIONS (the header strip, left → right) — the strip
//     and the stack have to agree or the panels come out shuffled relative to the
//     buttons that open them.
//
// The panels themselves are stubbed: each one boots its own data layer, and none
// of that is what this component does.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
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

const stubs = {
  AccountPanel: true,
  CommunityPanel: true,
  MarketplacePanel: true,
  CopilotPanel: true,
  LibraryPanel: true,
  BotsPanel: true,
  AgentsPanel: true,
  ConnectionsPanel: true,
  ThemesPanel: true,
  SettingsPanel: true
}

const mount = (overlay: boolean) =>
  mountSuspended(PanelStack, { props: { overlay }, global: { stubs } })

/** The stack root — mountSuspended wraps the SFC in Suspense, so wrapper.element
 *  is an empty outer div; assertions must target .chrome-panel-stack. */
function stack(wrapper: Awaited<ReturnType<typeof mount>>) {
  return wrapper.get('.chrome-panel-stack')
}

/** Child tag names in DOM order. */
function order(el: Element): string[] {
  return [...el.children].map(c => c.tagName.toLowerCase())
}

describe('PanelStack', () => {
  it('mounts every panel in the strip, in strip order', async () => {
    const wrapper = await mount(false)
    // Every strip button must have a panel behind it.
    expect(PANEL_ACTIONS.filter(a => !COMPONENT_FOR[a.id])).toEqual([])
    const expected = PANEL_ACTIONS.map(a => COMPONENT_FOR[a.id]!)
    expect(order(stack(wrapper).element)).toEqual(expected)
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
    const wrapper = await mount(false)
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
