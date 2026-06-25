import { describe, it, expect } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ConnectorsPanel from '~/components/sidebar/ConnectorsPanel.vue'
import { useConnectorsPanel } from '~/composables/useConnectorsPanel'

// The list body is exercised in its own suite; stub it so this suite isolates the
// panel's open/close chrome.
const stubs = { SidebarConnectorsList: true }

describe('ConnectorsPanel', () => {
  it('collapses to zero width when closed and expands when open', async () => {
    const { connectorsOpen } = useConnectorsPanel()
    connectorsOpen.value = false
    const wrapper = await mountSuspended(ConnectorsPanel, { global: { stubs } })
    expect(wrapper.find('aside').classes()).toContain('w-0')

    connectorsOpen.value = true
    await nextTick()
    expect(wrapper.find('aside').classes()).toContain('w-80')
  })

  it('the close button collapses the panel', async () => {
    const { connectorsOpen } = useConnectorsPanel()
    connectorsOpen.value = true
    const wrapper = await mountSuspended(ConnectorsPanel, { global: { stubs } })
    await wrapper.find('button[aria-label="Close connectors"]').trigger('click')
    expect(connectorsOpen.value).toBe(false)
  })
})
