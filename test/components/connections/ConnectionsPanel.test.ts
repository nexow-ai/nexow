import { describe, it, expect } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ConnectionsPanel from '~/components/connections/ConnectionsPanel.vue'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'

// The catalog/detail bodies are exercised elsewhere; stub them so this suite
// isolates the panel's open/close chrome.
const stubs = { ConnectionsCatalog: true, ConnectionsVenueDetail: true }

describe('ConnectionsPanel', () => {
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

  it('the close button collapses the panel', async () => {
    const { connectionsOpen } = useConnectionsPanel()
    connectionsOpen.value = true
    const wrapper = await mountSuspended(ConnectionsPanel, { global: { stubs } })
    await wrapper.find('button[aria-label="Close connectors"]').trigger('click')
    expect(connectionsOpen.value).toBe(false)
  })
})
