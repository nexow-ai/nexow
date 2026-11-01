// Marketplace → Store: the seller/buyer ledger. Asserts the surfaces that used to be
// missing — earnings hero, royalty receipts, click-through to a listing, and
// the load-error retry — so a bare spinner-and-rows regression can't land again.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import MyListings from '~/components/marketplace/MyListings.vue'
import type { MyListing, MyPurchase, RoyaltyReceipt } from '~/composables/marketplace/useMarketplaceAssets'

const { api, panel } = vi.hoisted(() => ({
  api: {
    myListings: vi.fn(),
    myPurchases: vi.fn(),
    myRoyalties: vi.fn(),
    updateListing: vi.fn()
  },
  panel: {
    openMarketplace: vi.fn(),
    openMarketItem: vi.fn()
  }
}))

mockNuxtImport('useMarketplaceAssets', () => () => api)
mockNuxtImport('useMarketplacePanel', () => () => panel)
mockNuxtImport('useSolanaWallet', () => () => ({
  address: ref(''),
  chain: ref({ cluster: 'mainnet-beta' }),
  loadChain: vi.fn()
}))

function listing(over: Partial<MyListing> = {}): MyListing {
  return {
    assetId: 'a1',
    kind: 'widget',
    rootId: 'r1',
    version: 1,
    title: 'BTC desk',
    category: 'charts',
    priceUsdc: 5,
    sellerWallet: 'So11111111111111111111111111111111111111112',
    installCount: 12,
    unlisted: false,
    publishedAt: '2026-07-01T00:00:00.000Z',
    salesCount: 3,
    earnedUsdc: 12,
    royaltyBps: 500,
    ...over
  }
}

function purchase(over: Partial<MyPurchase> = {}): MyPurchase {
  return {
    orderId: 'o1',
    assetId: 'a2',
    rootId: 'r2',
    kind: 'screen',
    title: 'Macro board',
    amountUsdc: 9,
    status: 'paid',
    txSignature: 'sig111',
    sellerName: 'alice',
    createdAt: '2026-07-02T00:00:00.000Z',
    paidAt: '2026-07-02T00:00:00.000Z',
    ...over
  }
}

function royalty(over: Partial<RoyaltyReceipt> = {}): RoyaltyReceipt {
  return {
    orderId: 'roy1',
    assetId: 'a3',
    title: 'Fork of BTC desk',
    kind: 'widget',
    amountUsdc: 1.25,
    bps: 500,
    depth: 1,
    sellerUsername: 'bob',
    paidAt: '2026-07-03T00:00:00.000Z',
    txSignature: 'sig222',
    ...over
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  api.myListings.mockResolvedValue([listing()])
  api.myPurchases.mockResolvedValue([purchase()])
  api.myRoyalties.mockResolvedValue({ rows: [royalty()], total: 1.25 })
  api.updateListing.mockResolvedValue(true)
})

async function mount() {
  const wrapper = await mountSuspended(MyListings, {
    global: { stubs: { MarketplacePendingPayments: true, MarketplaceWalletRow: true } }
  })
  await vi.waitFor(() => expect(api.myListings).toHaveBeenCalled())
  await wrapper.vm.$nextTick()
  return wrapper
}

describe('MarketplaceMyListings', () => {
  it('shows lifetime earnings and the listing rows on the listings shelf', async () => {
    const wrapper = await mount()
    // The heading card is gone — the Marketplace's Store tab already says Store, and the
    // shelves hang straight off it. What the shelf must still show is the money.
    expect(wrapper.text()).toContain('Lifetime earned')
    expect(wrapper.text()).toContain('BTC desk')
    expect(wrapper.text()).toContain('Listed')
  })

  it('opens a listing when its row is activated', async () => {
    const wrapper = await mount()
    const row = wrapper.find('article[aria-label="Open listing"]')
    expect(row.exists()).toBe(true)
    await row.trigger('click')
    expect(panel.openMarketItem).toHaveBeenCalledWith('a1')
  })

  it('lists royalty receipts on the Royalties tab', async () => {
    const wrapper = await mount()
    await wrapper.find('button[aria-label="Royalties"]').trigger('click')
    expect(wrapper.text()).toContain('Fork of BTC desk')
    expect(wrapper.text()).toContain('Sold by @bob')
  })

  it('shows purchase totals and opens a bought asset', async () => {
    const wrapper = await mount()
    await wrapper.find('button[aria-label="Purchases"]').trigger('click')
    expect(wrapper.text()).toContain('Spent')
    expect(wrapper.text()).toContain('Macro board')
    await wrapper.find('article[aria-label="Open listing"]').trigger('click')
    expect(panel.openMarketItem).toHaveBeenCalledWith('a2')
  })

  it('offers retry when the store fails to load', async () => {
    api.myListings.mockRejectedValue(new Error('boom'))
    api.myPurchases.mockResolvedValue([])
    api.myRoyalties.mockResolvedValue({ rows: [], total: 0 })
    const wrapper = await mountSuspended(MyListings, {
      global: { stubs: { MarketplacePendingPayments: true, MarketplaceWalletRow: true } }
    })
    await vi.waitFor(() => expect(wrapper.text()).toContain('Couldn’t load your store'))
    api.myListings.mockResolvedValue([])
    await wrapper.findAll('button').find((b) => b.text().includes('Try again'))!.trigger('click')
    await vi.waitFor(() => expect(api.myListings).toHaveBeenCalledTimes(2))
  })
})
