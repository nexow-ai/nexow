import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ConnectorsList from '~/components/sidebar/ConnectorsList.vue'

// No real connector DB in tests — stub the idb-backed layer so ensureLoaded()
// resolves to "nothing connected" deterministically.
vi.mock('~/utils/connectorDb', () => ({
  getAllConnections: vi.fn(async () => []),
  saveConnection: vi.fn(async () => {}),
  deleteConnection: vi.fn(async () => {})
}))

describe('ConnectorsList', () => {
  it('lists every market provider under a data-providers header', async () => {
    const wrapper = await mountSuspended(ConnectorsList)
    expect(wrapper.text()).toContain('Data providers')
    // PROVIDER_LIST = [OANDA (key-based), Binance (keyless)].
    expect(wrapper.text()).toContain('OANDA')
    expect(wrapper.text()).toContain('Binance')
  })

  it('renders a key form only for key-based providers and marks keyless ones Public', async () => {
    const wrapper = await mountSuspended(ConnectorsList)
    // Binance needs no key → "Public" badge, no password field. Only OANDA has one.
    expect(wrapper.text()).toContain('Public')
    expect(wrapper.findAll('input[type="password"]')).toHaveLength(1)
  })

  it('blocks connecting a key-based provider until an API key is entered', async () => {
    const wrapper = await mountSuspended(ConnectorsList)
    const connect = wrapper.findAll('button').find((b) => b.text() === 'Connect')!
    expect(connect).toBeTruthy()
    await connect.trigger('click')
    expect(wrapper.text()).toContain('API key required')
  })
})
