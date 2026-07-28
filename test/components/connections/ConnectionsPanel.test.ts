import { describe, it, expect } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ConnectionsPanel from '~/components/connections/ConnectionsPanel.vue'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'

// The catalog/detail bodies are exercised elsewhere; stub them so this suite
// isolates the panel's open/close chrome and tab bar.
const stubs = {
  ConnectionsCatalog: {
    props: ['tab'],
    template: '<div data-testid="catalog" :data-tab="tab" />'
  },
  ConnectionsVenueDetail: true
}

describe('ConnectionsPanel', () => {
  const tabButton = (wrapper: Awaited<ReturnType<typeof mountSuspended>>, label: string) =>
    wrapper.find(`button[aria-label="${label}"]`)

  it('collapses to zero width when closed and expands when open', async () => {
    const { connectionsOpen } = useConnectionsPanel()
    connectionsOpen.value = false
    const wrapper = await mountSuspended(ConnectionsPanel, { global: { stubs } })
    // Width is driven by an inline style (resizable panels) rather than a fixed
    // Tailwind class: closed collapses to 0, open expands to the default width.
    expect(wrapper.find('aside').attributes('style')).toContain('width: 0px')

    connectionsOpen.value = true
    await nextTick()
    expect(wrapper.find('aside').attributes('style')).toContain('width: 384px')
  })

  it('renders Markets → Wallets → Services → Socials → Databases with Markets active by default', async () => {
    const { connectionsOpen, connectionsTab } = useConnectionsPanel()
    connectionsOpen.value = true
    connectionsTab.value = 'finance'

    const wrapper = await mountSuspended(ConnectionsPanel, { global: { stubs } })
    const labels = ['Markets', 'Wallets', 'Services', 'Socials', 'Databases']
    for (const label of labels) {
      expect(tabButton(wrapper, label).exists()).toBe(true)
    }
    const tabLabels = wrapper.findAll('button[aria-label]').map((b) => b.attributes('aria-label'))
      .filter((l): l is string => !!l && labels.includes(l))
    expect(tabLabels).toEqual(labels)
    expect(wrapper.find('[data-testid="catalog"]').attributes('data-tab')).toBe('finance')
  })

  it('switches tab bodies when a different tab is selected', async () => {
    const { connectionsOpen, connectionsTab } = useConnectionsPanel()
    connectionsOpen.value = true
    connectionsTab.value = 'finance'

    const wrapper = await mountSuspended(ConnectionsPanel, { global: { stubs } })
    await tabButton(wrapper, 'Databases').trigger('click')
    await nextTick()
    expect(connectionsTab.value).toBe('data')
    expect(wrapper.find('[data-testid="catalog"]').attributes('data-tab')).toBe('data')

    await tabButton(wrapper, 'Socials').trigger('click')
    await nextTick()
    expect(connectionsTab.value).toBe('socials')
    expect(wrapper.find('[data-testid="catalog"]').attributes('data-tab')).toBe('socials')
  })

  it('the close button collapses the panel', async () => {
    const { connectionsOpen } = useConnectionsPanel()
    connectionsOpen.value = true
    const wrapper = await mountSuspended(ConnectionsPanel, { global: { stubs } })
    await wrapper.find('button[aria-label="Close connectors"]').trigger('click')
    expect(connectionsOpen.value).toBe(false)
  })

  // The APIs tab is the one tab whose body is NOT a venue catalog: it browses the
  // keyless public-API directory, so it swaps in a different component entirely.
  it('routes the APIs tab to the directory instead of the catalog', async () => {
    const { connectionsOpen, connectionsTab } = useConnectionsPanel()
    connectionsOpen.value = true
    connectionsTab.value = 'finance'

    const wrapper = await mountSuspended(ConnectionsPanel, {
      global: { stubs: { ...stubs, ConnectionsApiDirectory: { template: '<div data-testid="apis" />' } } }
    })
    expect(wrapper.find('[data-testid="catalog"]').exists()).toBe(true)

    await tabButton(wrapper, 'APIs').trigger('click')
    await nextTick()
    expect(connectionsTab.value).toBe('apis')
    expect(wrapper.find('[data-testid="apis"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="catalog"]').exists()).toBe(false)
  })
})
