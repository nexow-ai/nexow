import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ConnectorsMenu from '~/components/ConnectorsMenu.vue'

// No real connector DB in tests — stub the idb-backed layer.
vi.mock('~/utils/connectorDb', () => ({
  getAllConnections: vi.fn(async () => []),
  saveConnection: vi.fn(async () => {}),
  deleteConnection: vi.fn(async () => {})
}))

describe('ConnectorsMenu', () => {
  it('renders the trigger button labelled Connectors when nothing is connected', async () => {
    const wrapper = await mountSuspended(ConnectorsMenu)
    expect(wrapper.text()).toContain('Connectors')
    // No connection count suffix while empty.
    expect(wrapper.text()).not.toContain('·')
  })

  it('mounts without error and exposes the plug trigger', async () => {
    const wrapper = await mountSuspended(ConnectorsMenu)
    expect(wrapper.find('button').exists()).toBe(true)
  })
})
