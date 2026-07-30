import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MarketplacePanel from '~/components/marketplace/MarketplacePanel.vue'
import { useMarketplacePanel } from '~/composables/ui-chrome/useMarketplacePanel'

// The catalogue graduated out of the widgets panel's Marketplace tab into this
// top-level panel, and now carries every shareable kind — widgets, screens,
// workspaces, bots, agents and themes — plus the seller's own listings. Its body
// mounts only while the panel is open, so browsing costs its RPCs on open instead
// of on every app boot.
describe('MarketplacePanel', () => {
  beforeEach(() => {
    useMarketplacePanel().marketplaceOpen.value = false
  })

  it('collapses to zero width and mounts no catalogue while closed', async () => {
    const wrapper = await mountSuspended(MarketplacePanel)
    expect(wrapper.find('aside').attributes('style')).toContain('width: 0px')
    expect(wrapper.find('input').exists()).toBe(false)
  })

  it('renders the catalogue when open', async () => {
    const { marketplaceOpen } = useMarketplacePanel()
    marketplaceOpen.value = true
    const wrapper = await mountSuspended(MarketplacePanel)
    // Width is an inline style (resizable panels), not a fixed Tailwind class.
    expect(wrapper.find('aside').attributes('style')).toContain('width: 360px')
    expect(wrapper.text()).toContain('Marketplace')
    expect(wrapper.find('input').attributes('placeholder')).toBe('Search the marketplace, tags, creators…')
  })

  it('the close button collapses the panel', async () => {
    const { marketplaceOpen } = useMarketplacePanel()
    marketplaceOpen.value = true
    const wrapper = await mountSuspended(MarketplacePanel)
    await wrapper.find('button[aria-label="Close marketplace"]').trigger('click')
    expect(marketplaceOpen.value).toBe(false)
  })
})
