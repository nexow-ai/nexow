import { describe, it, expect, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LibraryMarketplaceTab from '~/components/library/LibraryMarketplaceTab.vue'
import { useMarketplacePanel } from '~/composables/ui-chrome/useMarketplacePanel'
import { isStoreTab, useStorePanel } from '~/composables/ui-chrome/useStorePanel'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'

// The tab's own chrome is under test — catalogue RPCs and the live activity channel
// are other suites. Stub them so mounting the tab does not subscribe realtime. The
// widgets panel mounts this tab only while it is open on it (LibraryPanel.test.ts).
const stubs = {
  MarketplaceCatalogue: true,
  MarketplaceActivityFeed: true,
  MarketplaceMyListings: true,
  MarketplaceTemplatesShelf: true
}

const mount = () => mountSuspended(LibraryMarketplaceTab, { global: { stubs } })

describe('LibraryMarketplaceTab', () => {
  beforeEach(() => {
    const marketplace = useMarketplacePanel()
    marketplace.marketplaceOpen.value = false
    useWidgetLibrary().libraryTab.value = 'on-canvas'
    marketplace.marketplaceView.value = 'browse'
    useStorePanel().storeTab.value = 'listings'
    usePersistedBooleanState('nexow-marketplace-live-open', true).value = true
  })

  it('renders the catalogue', async () => {
    const wrapper = await mount()
    expect(wrapper.find('marketplace-catalogue-stub').exists()).toBe(true)
  })

  // The Marketplace was a top-level panel until 2026-12-06. Its open flag is a facade
  // over the widgets panel now, so every caller and shortcut keeps working.
  it('opens as the widgets panel on its Marketplace tab', () => {
    const { marketplaceOpen } = useMarketplacePanel()
    const { libraryOpen, libraryTab } = useWidgetLibrary()
    marketplaceOpen.value = true
    expect(libraryOpen.value).toBe(true)
    expect(libraryTab.value).toBe('marketplace')

    // Another tab of the same panel is not the Marketplace, and closing the
    // Marketplace then leaves it alone.
    libraryTab.value = 'library'
    expect(marketplaceOpen.value).toBe(false)
    marketplaceOpen.value = false
    expect(libraryOpen.value).toBe(true)

    libraryTab.value = 'marketplace'
    marketplaceOpen.value = false
    expect(libraryOpen.value).toBe(false)
  })

  it('wears the same disclosure as the Account and Connectors panels', async () => {
    const wrapper = await mount()
    // A panel subheader row (its tab-strip glow dropped in CSS), not a bare button.
    const row = wrapper.find('.marketplace-live-subheader')
    expect(row.exists()).toBe(true)
    const toggle = row.find('button[aria-expanded]')
    // The small uppercase title, and a chevron that turns rather than swapping icons.
    expect(toggle.find('.uppercase').text()).toBe('Live')
    const chevron = toggle.find('[name="i-lucide-chevron-down"]')
    expect(chevron.exists()).toBe(true)
    expect(chevron.classes()).toContain('rotate-0')

    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(toggle.find('[name="i-lucide-chevron-down"]').classes()).toContain('-rotate-90')
  })

  it('folds the live strip when the catalogue scrolls', async () => {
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
    const wrapper = await mount()

    await wrapper.getComponent({ name: 'MarketplaceCatalogue' }).vm.$emit(
      'scroll',
      { target: { scrollTop: 0 } } as unknown as Event
    )
    await nextTick()

    expect(wrapper.find('button[aria-expanded]').attributes('aria-expanded')).toBe('true')
  })

  // Templates — the official ready-made widgets — is the phone app's marketplace tab.
  // The shelf itself is its own suite; this protects how the panel hosts it.
  describe('Templates tab', () => {
    const tab = (wrapper: Awaited<ReturnType<typeof mount>>, label: string) =>
      wrapper.find(`[data-testid="marketplace-tabs"] button[aria-label="${label}"]`)

    it('switches between the catalogue and the templates', async () => {
      const { marketplaceView } = useMarketplacePanel()
      const wrapper = await mount()
      expect(wrapper.find('marketplace-templates-shelf-stub').exists()).toBe(false)

      await tab(wrapper, 'Templates').trigger('click')
      expect(marketplaceView.value).toBe('templates')
      expect(wrapper.find('marketplace-templates-shelf-stub').exists()).toBe(true)
      expect(wrapper.find('marketplace-catalogue-stub').exists()).toBe(false)
      // The live strip is about the community's shelf.
      expect(wrapper.find('.marketplace-live-slot').exists()).toBe(false)
      // The Store is still a press away.
      expect(wrapper.find('[data-testid="marketplace-tabs"] button[aria-label="Store"]').exists()).toBe(true)

      await tab(wrapper, 'Browse').trigger('click')
      expect(marketplaceView.value).toBe('browse')
      expect(wrapper.find('marketplace-catalogue-stub').exists()).toBe(true)
    })

    it('gives way to the Store, which has shelf tabs of its own', async () => {
      useMarketplacePanel().marketplaceView.value = 'store'
      const wrapper = await mount()
      expect(wrapper.find('[data-testid="marketplace-tabs"]').exists()).toBe(false)
    })

    it('openMarketplaceTemplates opens the tab on Templates', () => {
      const { marketplaceOpen, marketplaceView, openMarketplaceTemplates } = useMarketplacePanel()
      openMarketplaceTemplates()
      expect(marketplaceOpen.value).toBe(true)
      expect(marketplaceView.value).toBe('templates')
    })
  })

  // Store — YOUR side of the marketplace — was a panel of its own until 2026-11-01.
  // The ledger is MarketplaceMyListings (its own suite, and a stack of Supabase
  // calls), so it is stubbed: this protects how the Marketplace HOSTS it.
  describe('Store view', () => {
    // No tab of its own: browsing is the job, so the Store is a bag button at the end
    // of the Browse / Templates row, and that row gives way to an arrow back.
    it('opens the Store from the tab row and comes back to the shelf', async () => {
      const { marketplaceView } = useMarketplacePanel()
      const wrapper = await mount()
      const tabs = () => wrapper.find('[data-testid="marketplace-tabs"]')
      expect(wrapper.find('button[aria-label="Refresh"]').exists()).toBe(false)

      await tabs().find('button[aria-label="Store"]').trigger('click')
      expect(marketplaceView.value).toBe('store')
      expect(wrapper.find('marketplace-my-listings-stub').exists()).toBe(true)
      expect(wrapper.find('marketplace-catalogue-stub').exists()).toBe(false)
      // The live strip is about the shop, not your ledger.
      expect(wrapper.find('.marketplace-live-slot').exists()).toBe(false)
      // Refresh belongs to the Store's row, on every shelf.
      expect(wrapper.find('button[aria-label="Refresh"]').exists()).toBe(true)
      // The tab row (and its Store button) gives way to the arrow back.
      expect(tabs().exists()).toBe(false)

      await wrapper.find('button[aria-label="Browse"]').trigger('click')
      expect(marketplaceView.value).toBe('browse')
      expect(wrapper.find('marketplace-catalogue-stub').exists()).toBe(true)
    })

    it('openStore lands on a named shelf and leaves the shelf alone without one', () => {
      const { marketplaceOpen, marketplaceView } = useMarketplacePanel()
      const { storeOpen, storeTab, openStore } = useStorePanel()
      openStore('royalties')
      expect(marketplaceOpen.value).toBe(true)
      expect(marketplaceView.value).toBe('store')
      expect(storeOpen.value).toBe(true)
      expect(storeTab.value).toBe('royalties')

      // No shelf named = "just open it", not "reset it".
      openStore()
      expect(storeTab.value).toBe('royalties')
    })

    it('openMarketplace always means browse — it never lands on the ledger', () => {
      const { marketplaceView, openMarketplace } = useMarketplacePanel()
      useStorePanel().openStore()
      openMarketplace('theme')
      expect(marketplaceView.value).toBe('browse')
    })

    it('closing the Store closes the panel only while it is showing the Store', () => {
      const { marketplaceOpen, marketplaceView } = useMarketplacePanel()
      const { storeOpen } = useStorePanel()
      marketplaceOpen.value = true
      storeOpen.value = false
      expect(marketplaceOpen.value).toBe(true)

      marketplaceView.value = 'store'
      storeOpen.value = false
      expect(marketplaceOpen.value).toBe(false)
    })

    it('only knows its own shelves', () => {
      expect(isStoreTab('purchases')).toBe(true)
      expect(isStoreTab('listings')).toBe(true)
      expect(isStoreTab('mine')).toBe(false)
    })
  })
})
