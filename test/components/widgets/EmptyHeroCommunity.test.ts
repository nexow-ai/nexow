// @vitest-environment nuxt
//
// "Browse community" sits beside "Load my Library" and opens a gallery of
// marketplace widgets. Picking a free one writes that widget onto the empty box.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import EmptyHero from '~/components/widgets/EmptyHero.vue'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { getWidgetRecord, type LibraryEntry } from '~/widgets/db'
import type { CatalogueAsset } from '~/composables/marketplace/useMarketplaceAssets'
import type { DOMWrapper } from '@vue/test-utils'

const store = vi.hoisted(() => ({
  library: [] as LibraryEntry[],
  loadLibrary: vi.fn(async () => {})
}))

const assets = vi.hoisted(() => ({
  browse: vi.fn(async (_options: { category?: string | null; price?: string | null; query?: string | null; sort?: string; kind?: string }) => [] as CatalogueAsset[]),
  fetchForInstallOrPrice: vi.fn(async () => ({} as { result?: unknown; payment?: unknown }))
}))

mockNuxtImport('useWidgetLibrary', () => () => ({
  library: ref(store.library),
  libraryOpen: ref(false),
  loadLibrary: store.loadLibrary,
  archiveWidget: vi.fn(async () => {})
}))
mockNuxtImport('useWidgetThumbnails', () => () => ({
  thumbnailFor: () => undefined,
  pictureFor: () => undefined,
  loadThumbnails: vi.fn(async () => {})
}))
mockNuxtImport('useMarketplaceAssets', () => () => assets)

function activeScreen() {
  const d = useDashboards().activeDashboard.value
  if (!d) throw new Error('no active screen')
  return d
}

function makeEmptyWidget(): string {
  const { addWidget } = useDashboards()
  const d = activeScreen()
  const id = addWidget(d.id)
  if (!id) throw new Error('addWidget refused')
  return id
}

function libraryEntry(): LibraryEntry {
  return {
    id: 'e1',
    title: 'BTC ticker',
    versions: [{ id: 'v1', prompt: 'BTC ticker', code: 'export function render(){}', createdAt: Date.now() }],
    activeVersionId: 'v1',
    createdAt: Date.now(),
    updatedAt: Date.now()
  }
}

function card(over: Partial<CatalogueAsset> = {}): CatalogueAsset {
  return {
    assetId: 'a1',
    kind: 'widget',
    rootId: 'root',
    parentId: null,
    version: 1,
    title: 'Order book',
    description: 'Live book',
    category: 'trading',
    subcategory: '',
    tags: [],
    connectors: [],
    installCount: 12,
    viewCount: 3,
    forkCount: 0,
    likeCount: 1,
    commentCount: 0,
    publishedAt: new Date().toISOString(),
    authorId: null,
    authorUsername: 'ada',
    authorDisplayName: 'Ada',
    authorAvatarUrl: null,
    originAuthorUsername: 'ada',
    isRemake: false,
    lineageSize: 1,
    lineageId: null,
    preview: null,
    postId: null,
    priceUsdc: 0,
    sellerWallet: '',
    owned: true,
    cover: null,
    ...over
  }
}

const FREE = card()
const PAID = card({
  assetId: 'a2',
  title: 'Signals',
  description: 'Paid signals',
  category: 'markets',
  priceUsdc: 8,
  owned: false
})

function clickBody(label: string) {
  const btn = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  if (!btn) throw new Error(`no "${label}" button`)
  btn.click()
}

let wrapper: Awaited<ReturnType<typeof mountSuspended>> | null = null

describe('EmptyHero — Browse community', () => {
  beforeEach(() => {
    const { clearWidgets, setCanvasSize } = useDashboards()
    const d = activeScreen()
    d.locked = false
    clearWidgets(d.id)
    setCanvasSize(1200, 800)
    store.library = []
    assets.browse.mockReset()
    assets.browse.mockImplementation(async (options) => {
      const query = options.query?.trim().toLowerCase() ?? ''
      return [FREE, PAID].filter((row) => {
        if (options.category && row.category !== options.category) return false
        if (options.price === 'free' && row.priceUsdc > 0) return false
        if (options.price === 'paid' && row.priceUsdc === 0) return false
        if (query && !`${row.title} ${row.description}`.toLowerCase().includes(query)) return false
        return true
      })
    })
    assets.fetchForInstallOrPrice.mockReset()
    assets.fetchForInstallOrPrice.mockResolvedValue({})
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    document.body.innerHTML = ''
  })

  it('shows Browse community even when the library is empty', async () => {
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId }, attachTo: document.body })
    expect(wrapper.text()).toContain('Browse community')
    expect(wrapper.text()).not.toContain('Load my Library')
  })

  it('places Browse community to the right of Load my Library', async () => {
    store.library = [libraryEntry()]
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId }, attachTo: document.body })

    const library = wrapper.findAll('button').find((b: DOMWrapper<Element>) => b.text().includes('Load my Library'))
    const community = wrapper.findAll('button').find((b: DOMWrapper<Element>) => b.text().includes('Browse community'))
    expect(library).toBeTruthy()
    expect(community).toBeTruthy()
    expect(library!.element.parentElement).toBe(community!.element.parentElement)
    expect(library!.element.parentElement?.className).toContain('grid-cols-2')
    expect(library!.element.compareDocumentPosition(community!.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('opens a gallery with search, categories, and free and paid cards', async () => {
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId }, attachTo: document.body })

    await wrapper.findAll('button').find((b: DOMWrapper<Element>) => b.text().includes('Browse community'))!.trigger('click')

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('Order book')
      expect(document.body.textContent).toContain('Signals')
    })
    expect(document.body.textContent).toContain('The latest free and paid widgets')
    expect(document.body.querySelector('input')).toBeTruthy()
    expect(document.body.textContent).toContain('Trading')
    expect(document.body.textContent).toContain('Free')
    expect(document.body.textContent).toContain('8 USDC')
    expect(assets.browse).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'widget',
      sort: 'recent',
      price: null,
      category: null
    }))

    clickBody('Trading')
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('Order book')
      expect(document.body.textContent).not.toContain('Signals')
    })
  })

  it('uses a free community widget on this empty box', async () => {
    const widgetId = makeEmptyWidget()
    assets.fetchForInstallOrPrice.mockResolvedValue({
      result: {
        assetId: 'a1',
        kind: 'widget',
        rootId: 'root',
        parentId: null,
        version: 1,
        authorId: null,
        authorUsername: 'ada',
        originAuthorUsername: 'ada',
        title: 'Order book',
        description: 'Live book',
        category: 'trading',
        tags: [],
        connectors: [],
        publishedAt: new Date().toISOString(),
        payload: {
          kind: 'widget',
          title: 'Order book',
          versions: [{
            id: 'v1',
            prompt: 'Order book',
            code: 'export function render(ctx){ ctx.mount.textContent = "book" }',
            createdAt: Date.now()
          }],
          activeVersionId: 'v1'
        }
      }
    })
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId }, attachTo: document.body })
    await wrapper.findAll('button').find((b: DOMWrapper<Element>) => b.text().includes('Browse community'))!.trigger('click')
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('Order book')
    })

    const cardBtn = [...document.body.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Order book')
    if (!cardBtn) throw new Error('no order book card')
    cardBtn.click()

    const record = await vi.waitFor(async () => {
      const r = await getWidgetRecord(widgetId)
      if (!r?.versions.length) throw new Error('not written yet')
      return r
    })
    expect(record.versions[0]?.code).toContain('book')
    expect(activeScreen().widgets.find((w) => w.id === widgetId)?.title).toBe('Order book')
  })
})
