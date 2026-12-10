// ONE LISTING, AS A PHONE-SHAPED CARD (the Discover mosaic's 9:16 card).
//
// Every card is the same shape and is filled by a picture (the widget's captured
// thumbnail, an author's cover shot, a layout wireframe, a theme's swatch) before
// falling back to generated art and the kind's glyph.
// What is asserted here is CONTENT, not a size ladder: what a listing with a
// description shows versus one without, what a bot/agent's spec line stands in for
// when there is no picture to draw, and the paywall's hard rule that a priced,
// unowned listing offers Buy and never a disabled (or working) Add.

import { describe, it, expect, vi } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AssetCard from '~/components/marketplace/AssetCard.vue'
import type { CatalogueAsset } from '~/composables/marketplace/useMarketplaceAssets'
import type { WidgetArtifact } from '~/types/profileFeed'

const stubs = {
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

function mount(over: Partial<CatalogueAsset> = {}, preview: WidgetArtifact | null = null) {
  return mountSuspended(AssetCard, {
    props: {
      row: row(over),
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

describe('MarketplaceAssetCard media', () => {
  it('shows the widget’s captured thumbnail as its picture when there is one', async () => {
    const wrapper = await mount({}, { ...widget, thumbnail: 'data:image/jpeg;base64,AAAA' })
    const img = wrapper.find('img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe('data:image/jpeg;base64,AAAA')
  })

  it('falls back to a placeholder glyph for a widget with no captured thumbnail yet', async () => {
    const wrapper = await mount({}, widget)
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Open this listing"]').exists()).toBe(true)
  })

  it('falls back to generated art and the kind glyph when there is nothing to draw a picture from', async () => {
    const wrapper = await mount({ kind: 'bot' }, null)
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.find('[data-testid="asset-card-art"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('BTC desk')
  })

  // A capture is not ours to crop: it sits whole over a blurred copy of itself, so a
  // landscape widget fills the phone-shaped card without losing its edges.
  it('fits the widget’s picture over a blurred copy of itself', async () => {
    const wrapper = await mount({}, { ...widget, thumbnail: 'data:image/jpeg;base64,AAAA' })
    const pictures = wrapper.findAll('img')
    expect(pictures).toHaveLength(2)
    expect(pictures[0]!.classes()).toContain('phone-backdrop')
    expect(pictures[1]!.classes()).toContain('object-contain')
  })

  it('is phone-shaped, with its details on the glass', async () => {
    const wrapper = await mount({}, widget)
    expect(wrapper.find('[data-testid="asset-card"]').classes()).toContain('aspect-[9/16]')
    expect(wrapper.find('[data-testid="asset-card-glass"]').text()).toContain('BTC desk')
  })

  it('shows the author’s cover shot ahead of the widget’s own thumbnail', async () => {
    const wrapper = await mount(
      { cover: { type: 'image', url: 'https://example.com/x.png' } },
      { ...widget, thumbnail: 'data:image/jpeg;base64,AAAA' }
    )
    expect(wrapper.find('img').attributes('src')).toBe('https://example.com/x.png')
  })
})

describe('MarketplaceAssetCard content', () => {
  it('shows the author’s description, category, subcategory and tags', async () => {
    const wrapper = await mount({}, widget)
    expect(wrapper.text()).toContain('Order book, funding')
    expect(wrapper.text()).toContain('derivatives')
    expect(wrapper.text()).toContain('#binance')
  })

  // On the widgets-only shelf the catalogue says what the widget connects to; the
  // kind word ("Widget") under every card would say nothing.
  it('wears the subtitle it is handed in place of the kind word', async () => {
    const plain = await mount({}, widget)
    expect(plain.text()).toContain('Widget')

    const wrapper = await mountSuspended(AssetCard, {
      props: { row: row(), busy: null, widgetPreview: widget, subtitle: 'Binance · OANDA' },
      global: { stubs }
    })
    expect(wrapper.text()).toContain('Binance · OANDA')
  })

  it('carries the creator and the version', async () => {
    const wrapper = await mount({}, widget)
    expect(wrapper.find('button[aria-label="Open Ada Lovelace\'s profile"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('v2')
    expect(wrapper.text()).toContain('/3')
  })
})

describe('MarketplaceAssetCard signals', () => {
  it('shows nothing rather than a row of noughts on a listing nobody has touched', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).not.toContain('0')
  })

  it('draws the counters it has, compacted', async () => {
    const wrapper = await mount({ installCount: 1400, forkCount: 2 })
    expect(wrapper.text()).toContain('1.4k')
    expect(wrapper.text()).toContain('2')
  })
})

describe('MarketplaceAssetCard paywall', () => {
  const priced = { priceUsdc: 12, owned: false }

  it('keeps Save / Fork on an unpaid card — they open the purchase gate, not install', async () => {
    const wrapper = await mount(priced, null)

    expect(wrapper.find('button[aria-label="Save"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Fork"]').exists()).toBe(true)
    expect(wrapper.findAll('button').some((b) => b.text().includes('Buy'))).toBe(false)

    await wrapper.find('button[aria-label="Fork"]').trigger('click')
    expect(wrapper.emitted('buy')).toEqual([['canvas']])
    expect(wrapper.emitted('install')).toBeUndefined()

    await wrapper.find('button[aria-label="Save"]').trigger('click')
    expect(wrapper.emitted('buy')).toEqual([['canvas'], ['library']])
  })

  it('states the price without a click, on a badge outside the hover glass', async () => {
    const wrapper = await mount(priced)
    expect(wrapper.find('[data-testid="asset-card-price"]').text()).toContain('12')
  })

  // `owned` is the server's answer, which is also why an author browsing their own
  // paid listing gets Save / Fork rather than a purchase gate.
  it('installs directly once the viewer owns it', async () => {
    const wrapper = await mount({ priceUsdc: 12, owned: true })

    expect(wrapper.text()).toContain('Owned')
    expect(wrapper.find('button[aria-label="Fork"]').exists()).toBe(true)
    await wrapper.find('button[aria-label="Fork"]').trigger('click')
    expect(wrapper.emitted('install')).toEqual([['canvas']])
    expect(wrapper.emitted('buy')).toBeUndefined()
  })

  it('says Free on a free listing, quietly — no corner badge, with the details', async () => {
    const wrapper = await mount()
    expect(wrapper.find('[data-testid="asset-card-free"]').text()).toBe('Free')
    expect(wrapper.find('[data-testid="asset-card-price"]').exists()).toBe(false)
  })

  it('never runs a widget without a picture until the pointer rests on it', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = await mount({}, widget)
      expect(wrapper.find('[data-testid="asset-card-still"]').exists()).toBe(true)
      expect(wrapper.findComponent({ name: 'CommunityWidgetPreview' }).exists()).toBe(false)
      await wrapper.find('[data-testid="asset-card"]').trigger('pointerenter')
      vi.advanceTimersByTime(300)
      await nextTick()
      expect(wrapper.findComponent({ name: 'CommunityWidgetPreview' }).exists()).toBe(true)
      await wrapper.find('[data-testid="asset-card"]').trigger('pointerleave')
      await nextTick()
      expect(wrapper.findComponent({ name: 'CommunityWidgetPreview' }).exists()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('MarketplaceAssetCard actions', () => {
  it('routes both the title and the picture to the listing page — no in-place overlay', async () => {
    const wrapper = await mount({}, widget)

    await wrapper.findAll('button').find((b) => b.text().trim() === 'BTC desk')!.trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)

    await wrapper.find('button[aria-label="Open this listing"]').trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(2)
    expect(wrapper.emitted('expand')).toBeUndefined()
  })

  it('opens the lineage from the version chip', async () => {
    const wrapper = await mount()
    await wrapper.find('button[aria-label="History"]').trigger('click')
    expect(wrapper.emitted('history')).toHaveLength(1)
  })

  it('saves to the library or forks to the canvas from the two action buttons', async () => {
    const wrapper = await mount()

    await wrapper.find('button[aria-label="Save"]').trigger('click')
    await wrapper.find('button[aria-label="Fork"]').trigger('click')

    expect(wrapper.emitted('install')).toEqual([['library'], ['canvas']])
  })

  // A theme has nowhere but the theme store to go, so a second button would be a lie.
  it('gives a single-target kind exactly one Save button', async () => {
    const wrapper = await mountSuspended(AssetCard, {
      props: {
        row: row({ kind: 'theme', title: 'Midnight' }),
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

    expect(wrapper.find('button[aria-label="Save"]').exists()).toBe(false)
    await wrapper.find('button[aria-label="Save theme"]').trigger('click')
    expect(wrapper.emitted('install')).toEqual([['library']])
  })
})
