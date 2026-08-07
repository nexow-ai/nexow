import { describe, it, expect, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MarketplacePanel from '~/components/marketplace/MarketplacePanel.vue'
import { useMarketplacePanel } from '~/composables/ui-chrome/useMarketplacePanel'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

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
    usePersistedBooleanState('nexow-marketplace-live-open', true).value = true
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

  it('folds the live strip when the catalogue scrolls', async () => {
    const { marketplaceOpen } = useMarketplacePanel()
    marketplaceOpen.value = true
    const wrapper = await mount()
    const toggle = wrapper.find('button[aria-expanded]')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('.marketplace-live-slot--open').exists()).toBe(true)

    await wrapper.getComponent({ name: 'MarketplaceCatalogue' }).vm.$emit(
      'scroll',
      { target: { scrollTop: 24 } } as unknown as Event
    )
    await nextTick()

    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('.marketplace-live-slot--open').exists()).toBe(false)
    expect(usePersistedBooleanState('nexow-marketplace-live-open', true).value).toBe(false)
  })

  it('ignores catalogue scroll while still pinned at the top', async () => {
    const { marketplaceOpen } = useMarketplacePanel()
    marketplaceOpen.value = true
    const wrapper = await mount()

    await wrapper.getComponent({ name: 'MarketplaceCatalogue' }).vm.$emit(
      'scroll',
      { target: { scrollTop: 0 } } as unknown as Event
    )
    await nextTick()

    expect(wrapper.find('button[aria-expanded]').attributes('aria-expanded')).toBe('true')
  })
})
