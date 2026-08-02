// ONE LISTING AT FIVE SIZES, AND THE ONE SIZE THAT IS NOT A SIZE.
//
// The card's whole premise is that space is earned: the reader drags a listing bigger
// because they want to judge it, and the card has to answer with something worth the
// room rather than the same strip of text stretched. So what is asserted here is the
// LADDER — what appears at 2×1 that was absent at 1×1, what appears at 2×2 that was
// absent at 2×1 — because a card that showed everything at every size would pass a
// "does it render" test and still make the mosaic pointless.
//
// The locked card is the exception that is not about size at all. A priced listing you
// have not bought must offer Buy and must NOT offer Add — not a disabled Add, not an
// Add that fails on click. An action you cannot take should not be drawn, and the
// paywall is only as good as the weakest button on the card.
//
// The sandbox is stubbed: whether a widget actually boots is CommunityWidgetPreview's
// suite. What matters here is whether the card decided to give it a band.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AssetCard from '~/components/marketplace/AssetCard.vue'
import type { CatalogueAsset } from '~/composables/marketplace/useMarketplaceAssets'
import type { TileSpan } from '~/utils/community/tileSpan'
import type { WidgetArtifact } from '~/types/profileFeed'

const stubs = {
  CommunityWidgetPreview: true,
  MarketplaceLayoutPreview: true
}

function row(over: Partial<CatalogueAsset> = {}): CatalogueAsset {
  return {
    assetId: 'asset-1',
    kind: 'widget',
    rootId: 'root-1',
    parentId: null,
    version: 2,
    title: 'BTC desk',
    description: 'Order book, funding and open interest on one pane.',
    category: 'trading',
    subcategory: 'derivatives',
    tags: ['binance', 'perps'],
    connectors: [],
    installCount: 0,
    viewCount: 0,
    forkCount: 0,
    likeCount: 0,
    commentCount: 0,
    publishedAt: '2026-07-01T00:00:00Z',
    authorId: 'author-1',
    authorUsername: 'ada',
    authorDisplayName: 'Ada Lovelace',
    authorAvatarUrl: null,
    originAuthorUsername: 'ada',
    isRemake: false,
    lineageSize: 3,
    lineageId: 'lineage-a',
    preview: null,
    postId: null,
    priceUsdc: 0,
    sellerWallet: '',
    owned: false,
    cover: null,
    ...over
  }
}

const widget: WidgetArtifact = {
  kind: 'widget',
  title: 'BTC desk',
  versions: [{ id: 'v1', prompt: 'desk', code: 'export function render(){}', createdAt: 1 }],
  activeVersionId: 'v1'
}

function mount(span: TileSpan, over: Partial<CatalogueAsset> = {}, preview: WidgetArtifact | null = null) {
  return mountSuspended(AssetCard, {
    props: {
      row: row(over),
      span,
      busy: null,
      widgetPreview: preview,
      screenPreview: null,
      workspacePreview: null,
      botPreview: null,
      agentPreview: null,
      themePreview: null
    },
    global: { stubs }
  })
}

describe('MarketplaceAssetCard density ladder', () => {
  // A 40px-tall widget is decoration, not information — so the smallest card spends
  // its whole surface on identity and one action.
  it('gives a 1×1 card no media band, however runnable the listing is', async () => {
    const wrapper = await mount({ x: 1, y: 1 }, {}, widget)

    expect(wrapper.find('community-widget-preview-stub').exists()).toBe(false)
    expect(wrapper.text()).toContain('BTC desk')
  })

  it('withholds the author’s words until there is height for them', async () => {
    const short = await mount({ x: 2, y: 1 }, {}, widget)
    expect(short.text()).not.toContain('Order book, funding')

    const tall = await mount({ x: 2, y: 2 }, {}, widget)
    expect(tall.text()).toContain('Order book, funding')
  })

  // Two tracks on both axes is the size at which a widget is worth actually running.
  it('runs the widget once the card is tall, not merely wide', async () => {
    const wide = await mount({ x: 3, y: 1 }, {}, widget)
    expect(wide.find('community-widget-preview-stub').exists()).toBe(false)

    const showcase = await mount({ x: 2, y: 2 }, {}, widget)
    expect(showcase.find('community-widget-preview-stub').exists()).toBe(true)
  })

  it('shelves the listing — category, subcategory, tags — only at showcase size', async () => {
    const wide = await mount({ x: 2, y: 1 }, {}, widget)
    expect(wide.text()).not.toContain('#binance')

    const showcase = await mount({ x: 2, y: 2 }, {}, widget)
    expect(showcase.text()).toContain('#binance')
    expect(showcase.text()).toContain('derivatives')
  })

  it('carries the creator and the version at every size — attribution is not a luxury', async () => {
    for (const span of [{ x: 1, y: 1 }, { x: 3, y: 2 }] as TileSpan[]) {
      const wrapper = await mount(span, {}, widget)
      expect(wrapper.find('button[aria-label="Open Ada Lovelace\'s profile"]').exists()).toBe(true)
      expect(wrapper.text()).toContain('v2')
      expect(wrapper.text()).toContain('/3')
    }
  })
})

describe('MarketplaceAssetCard signals', () => {
  it('shows nothing rather than a row of noughts on a listing nobody has touched', async () => {
    const wrapper = await mount({ x: 2, y: 2 })
    expect(wrapper.text()).not.toContain('0')
  })

  it('draws the counters it has, compacted', async () => {
    const wrapper = await mount({ x: 3, y: 2 }, { installCount: 1400, forkCount: 2 })
    expect(wrapper.text()).toContain('1.4k')
    expect(wrapper.text()).toContain('2')
  })
})

describe('MarketplaceAssetCard paywall', () => {
  const priced = { priceUsdc: 12, owned: false }

  it('offers Buy and NOT Add — never a disabled Add — while it is unpaid', async () => {
    const wrapper = await mount({ x: 2, y: 2 }, priced, null)

    const buy = wrapper.findAll('button').find((b) => b.text().includes('Buy'))
    expect(buy).toBeTruthy()
    expect(wrapper.find('button[aria-label="Add to canvas"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Add"]').exists()).toBe(false)

    await buy!.trigger('click')
    expect(wrapper.emitted('buy')).toHaveLength(1)
    expect(wrapper.emitted('install')).toBeUndefined()
  })

  it('states the price without a click, on the card itself', async () => {
    const wrapper = await mount({ x: 2, y: 2 }, priced)
    expect(wrapper.text()).toContain('12')
  })

  // `owned` is the server's answer, which is also why an author browsing their own
  // paid listing gets Add rather than an invitation to buy their own work.
  it('hands the buyer their Add buttons back once they own it', async () => {
    const wrapper = await mount({ x: 2, y: 2 }, { priceUsdc: 12, owned: true })

    expect(wrapper.findAll('button').some((b) => b.text().includes('Buy'))).toBe(false)
    expect(wrapper.text()).toContain('Owned')
    expect(wrapper.find('button[aria-label="Add to canvas"]').exists()).toBe(true)
  })

  it('says Free on a free listing so silence never has to mean anything', async () => {
    const wrapper = await mount({ x: 2, y: 2 })
    expect(wrapper.text()).toContain('Free')
  })
})

describe('MarketplaceAssetCard actions', () => {
  it('routes the title to the listing page and the picture to the big preview', async () => {
    const wrapper = await mount({ x: 2, y: 2 }, {}, widget)

    await wrapper.findAll('button').find((b) => b.text().trim() === 'BTC desk')!.trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)

    await wrapper.find('button[aria-label="Expand preview"]').trigger('click')
    expect(wrapper.emitted('expand')).toHaveLength(1)
  })

  it('opens the lineage from the version chip', async () => {
    const wrapper = await mount({ x: 2, y: 2 })
    await wrapper.find('button[aria-label="History"]').trigger('click')
    expect(wrapper.emitted('history')).toHaveLength(1)
  })

  it('installs to the library or the canvas from the two add buttons', async () => {
    const wrapper = await mount({ x: 2, y: 2 })

    await wrapper.find('button[aria-label="Add"]').trigger('click')
    await wrapper.find('button[aria-label="Add to canvas"]').trigger('click')

    expect(wrapper.emitted('install')).toEqual([['library'], ['canvas']])
  })

  // A theme has nowhere but the theme store to go, so a second button would be a lie.
  it('gives a single-target kind exactly one add button', async () => {
    const wrapper = await mountSuspended(AssetCard, {
      props: {
        row: row({ kind: 'theme', title: 'Midnight' }),
        span: { x: 2, y: 2 },
        busy: null,
        widgetPreview: null,
        screenPreview: null,
        workspacePreview: null,
        botPreview: null,
        agentPreview: null,
        themePreview: { swatch: ['#000', '#111', '#222', '#333'] } as never
      },
      global: { stubs }
    })

    expect(wrapper.find('button[aria-label="Add"]').exists()).toBe(false)
    await wrapper.find('button[aria-label="Add theme"]').trigger('click')
    expect(wrapper.emitted('install')).toEqual([['library']])
  })
})
