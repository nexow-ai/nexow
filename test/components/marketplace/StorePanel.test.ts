// The Store panel shell — the column Account → Store graduated into. The ledger
// itself is MarketplaceMyListings (its own suite, and a stack of Supabase calls),
// so it is stubbed here: what this file protects is the shell contract plus the
// one thing the shell owns, the shelf `?store=purchases` addresses.

import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import StorePanel from '~/components/marketplace/StorePanel.vue'
import { isStoreTab, useStorePanel } from '~/composables/ui-chrome/useStorePanel'

const stubs = { MarketplaceMyListings: true }

const mount = () => mountSuspended(StorePanel, { global: { stubs } })

describe('MarketplaceStorePanel', () => {
  beforeEach(() => {
    const store = useStorePanel()
    store.storeOpen.value = false
    store.storeTab.value = 'listings'
  })

  it('collapses to zero width while closed', async () => {
    const wrapper = await mount()
    expect(wrapper.find('aside').attributes('style')).toContain('width: 0px')
  })

  it('renders the ledger when open', async () => {
    const { storeOpen } = useStorePanel()
    storeOpen.value = true
    const wrapper = await mount()
    // Width is an inline style (resizable panels), not a fixed Tailwind class.
    expect(wrapper.find('aside').attributes('style')).toContain('width: 380px')
    expect(wrapper.text()).toContain('Store')
    expect(wrapper.find('marketplace-my-listings-stub').exists()).toBe(true)
  })

  it('carries refresh and browse in the title bar, not in the ledger', async () => {
    const { storeOpen } = useStorePanel()
    storeOpen.value = true
    const wrapper = await mount()
    // Both used to be buttons inside a heading card the ledger drew under this
    // very title bar. They are chrome: they belong to the bar, on every shelf.
    expect(wrapper.find('header button[aria-label="Refresh"]').exists()).toBe(true)
    expect(wrapper.find('header button[aria-label="Browse marketplace"]').exists()).toBe(true)
  })

  it('the close button collapses the panel', async () => {
    const { storeOpen } = useStorePanel()
    storeOpen.value = true
    const wrapper = await mount()
    await wrapper.find('button[aria-label="Close store"]').trigger('click')
    expect(storeOpen.value).toBe(false)
  })

  it('openStore lands on a named shelf and leaves the shelf alone without one', () => {
    const { storeOpen, storeTab, openStore } = useStorePanel()
    openStore('royalties')
    expect(storeOpen.value).toBe(true)
    expect(storeTab.value).toBe('royalties')

    // No shelf named = "just open it", not "reset it" — which is what keeps the
    // header button from throwing away where someone already was.
    openStore()
    expect(storeTab.value).toBe('royalties')
  })

  it('only knows its own shelves', () => {
    expect(isStoreTab('purchases')).toBe(true)
    expect(isStoreTab('listings')).toBe(true)
    expect(isStoreTab('mine')).toBe(false)
  })
})
