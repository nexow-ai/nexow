import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MarketplacePanel from '~/components/marketplace/MarketplacePanel.vue'
import { useMarketplacePanel } from '~/composables/ui-chrome/useMarketplacePanel'

// The panel shell is under test — catalogue RPCs and the live activity channel
// are other suites. Stub them so opening the panel does not subscribe realtime.
const stubs = {
  MarketplaceCatalogue: true,
  MarketplaceActivityFeed: true
}

const mount = () => mountSuspended(MarketplacePanel, { global: { stubs } })

describe('MarketplacePanel', () => {
  beforeEach(() => {
    useMarketplacePanel().marketplaceOpen.value = false
  })

  it('collapses to zero width and mounts no catalogue while closed', async () => {
    const wrapper = await mount()
    expect(wrapper.find('aside').attributes('style')).toContain('width: 0px')
    expect(wrapper.find('marketplace-catalogue-stub').exists()).toBe(false)
  })

  it('renders the catalogue when open', async () => {
    const { marketplaceOpen } = useMarketplacePanel()
    marketplaceOpen.value = true
    const wrapper = await mount()
    // Width is an inline style (resizable panels), not a fixed Tailwind class. The
    // default is two card columns wide — the shelf is a mosaic, and a panel that
    // opens one column wide is a list until somebody drags it.
    expect(wrapper.find('aside').attributes('style')).toContain('width: 420px')
    expect(wrapper.text()).toContain('Marketplace')
    expect(wrapper.find('marketplace-catalogue-stub').exists()).toBe(true)
  })

  it('the close button collapses the panel', async () => {
    const { marketplaceOpen } = useMarketplacePanel()
    marketplaceOpen.value = true
    const wrapper = await mount()
    await wrapper.find('button[aria-label="Close marketplace"]').trigger('click')
    expect(marketplaceOpen.value).toBe(false)
  })
})
