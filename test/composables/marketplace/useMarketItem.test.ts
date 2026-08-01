// One listing as its own page (`/?market=<asset-id>`), and the three things that
// make that page trustworthy:
//
//   * THE URL IS THE SOURCE OF TRUTH. `marketItemId` drives the load, including on
//     arrival (immediate), and a null id clears the page rather than stranding the
//     previous listing on screen.
//   * ONLY THE NEWEST LOAD MAY WIN. Opening a second listing while the first is
//     still in flight must not end with the first one rendered — the `seq` ticket is
//     what stops a slow response overwriting a newer one.
//   * ENTITLEMENT ARRIVES LIVE. A settlement in another tab or on a phone reaches
//     this page through the shared entitlement stream, and only a settlement that
//     covers THIS lineage (per root, not per version) is worth an extra RPC.
//
// Signed out is the normal case here, so nothing may gate the load on an account.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref, nextTick } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useMarketItem } from '~/composables/marketplace/useMarketItem'
import type { AssetDetail } from '~/composables/marketplace/useMarketplaceAssets'

function asset(over: Partial<AssetDetail> = {}): AssetDetail {
  return {
    assetId: 'asset-1',
    kind: 'widget',
    rootId: 'root-1',
    parentId: null,
    version: 1,
    title: 'BTC desk',
    description: 'a desk',
    category: 'trading',
    subcategory: 'options flow',
    tags: [],
    connectors: [],
    installCount: 4,
    viewCount: 12,
    forkCount: 0,
    likeCount: 0,
    commentCount: 0,
    publishedAt: '2026-07-01T00:00:00Z',
    authorId: 'author-1',
    authorUsername: 'alice',
    authorDisplayName: null,
    authorAvatarUrl: null,
    originAuthorUsername: 'alice',
    isRemake: false,
    lineageSize: 1,
    preview: null,
    postId: null,
    priceUsdc: 10,
    sellerWallet: 'So1anaAddr',
    owned: false,
    cover: null,
    media: [],
    authorAbout: '',
    unlisted: false,
    lineageId: null,
    forkedFromLineageId: null,
    ...over
  }
}

/**
 * Fresh refs per test.
 *
 * useMarketItem installs watchers that live as long as the refs they watch, and
 * these tests instantiate it repeatedly — reusing one ref would let a previous
 * test's instance keep loading, and the call counts below would count its work too.
 */
const h = {
  marketItemId: ref<string | null>(null),
  userId: ref<string | null>('viewer-1'),
  rev: ref(0),
  detail: vi.fn(async (_assetId: string): Promise<AssetDetail | null> => null),
  owns: vi.fn((_rootId: string | null | undefined) => false),
  bind: vi.fn(),
  closeMarketItem: vi.fn(() => {
    h.marketItemId.value = null
  })
}

mockNuxtImport('useAuth', () => () => ({
  userId: h.userId,
  // Part of the real shape, read by app-wide watchers on boot: a mock without it
  // throws inside them and buries this file's output.
  isAuthenticated: ref(true),
  profile: ref(null)
}))
mockNuxtImport('useMarketplaceAssets', () => () => ({ detail: h.detail }))
mockNuxtImport('useMarketplacePanel', () => () => ({
  marketItemId: h.marketItemId,
  closeMarketItem: h.closeMarketItem
}))
mockNuxtImport('useEntitlements', () => () => ({
  rev: h.rev,
  owns: h.owns,
  bind: h.bind
}))

/** Let the immediate watchers run and their promises settle. */
async function flush() {
  await nextTick()
  await Promise.resolve()
  await nextTick()
}

describe('useMarketItem', () => {
  beforeEach(() => {
    h.marketItemId = ref<string | null>(null)
    h.userId = ref<string | null>('viewer-1')
    h.rev = ref(0)
    h.detail.mockReset()
    h.detail.mockResolvedValue(asset())
    h.owns.mockReset()
    h.owns.mockReturnValue(false)
    h.bind.mockClear()
    h.closeMarketItem.mockClear()
  })

  it('loads the listing the URL points at, on arrival', async () => {
    h.marketItemId.value = 'asset-1'
    const page = useMarketItem()
    await flush()

    expect(h.detail).toHaveBeenCalledWith('asset-1')
    expect(page.item.value?.title).toBe('BTC desk')
    expect(page.missing.value).toBe(false)
    expect(page.loading.value).toBe(false)
  })

  it('follows the URL to another listing', async () => {
    const page = useMarketItem()
    await flush()
    expect(page.item.value).toBeNull()

    h.detail.mockResolvedValue(asset({ assetId: 'asset-2', title: 'Depth' }))
    h.marketItemId.value = 'asset-2'
    await flush()
    expect(page.item.value?.title).toBe('Depth')
  })

  it('says so when the id resolves to nothing — a deleted asset or a mangled link', async () => {
    h.detail.mockResolvedValue(null)
    h.marketItemId.value = 'gone'
    const page = useMarketItem()
    await flush()

    expect(page.item.value).toBeNull()
    expect(page.missing.value).toBe(true)
    expect(page.loading.value).toBe(false)
  })

  it('clearing the id empties the page without another round trip', async () => {
    h.marketItemId.value = 'asset-1'
    const page = useMarketItem()
    await flush()
    h.detail.mockClear()

    h.marketItemId.value = null
    await flush()
    expect(page.item.value).toBeNull()
    expect(page.missing.value).toBe(false)
    expect(page.loading.value).toBe(false)
    expect(h.detail).not.toHaveBeenCalled()
  })

  // The one that would otherwise fail silently: a slow first response landing after
  // a newer one and putting the wrong listing on screen.
  it('a slow first load never overwrites the listing opened after it', async () => {
    let resolveFirst: (value: AssetDetail | null) => void = () => {}
    h.detail.mockImplementationOnce(
      () => new Promise<AssetDetail | null>((resolve) => { resolveFirst = resolve })
    )
    h.detail.mockResolvedValueOnce(asset({ assetId: 'asset-2', title: 'Second' }))

    const page = useMarketItem()
    h.marketItemId.value = 'asset-1'
    await nextTick()
    h.marketItemId.value = 'asset-2'
    await flush()
    expect(page.item.value?.title).toBe('Second')

    resolveFirst(asset({ assetId: 'asset-1', title: 'First' }))
    await flush()
    expect(page.item.value?.title).toBe('Second')
    expect(page.missing.value).toBe(false)
  })

  it('refresh re-reads the open listing, and does nothing when none is open', async () => {
    const page = useMarketItem()
    await flush()
    h.detail.mockClear()

    await page.refresh()
    expect(h.detail).not.toHaveBeenCalled()

    h.marketItemId.value = 'asset-1'
    await flush()
    h.detail.mockClear()
    h.detail.mockResolvedValue(asset({ owned: true }))

    await page.refresh()
    expect(h.detail).toHaveBeenCalledWith('asset-1')
    expect(page.item.value?.owned).toBe(true)
  })

  // Signing in mid-visit changes what the viewer owns, and the shared entitlement
  // stream has to be re-bound under the new identity.
  it('re-binds the entitlement stream and re-reads when the viewer signs in', async () => {
    h.marketItemId.value = 'asset-1'
    const page = useMarketItem()
    await flush()
    expect(h.bind).toHaveBeenCalledTimes(1)
    h.detail.mockClear()
    h.detail.mockResolvedValue(asset({ owned: true }))

    h.userId.value = 'viewer-2'
    await flush()

    expect(h.bind).toHaveBeenCalledTimes(2)
    expect(h.detail).toHaveBeenCalledWith('asset-1')
    expect(page.item.value?.owned).toBe(true)
  })

  it('a settlement covering this lineage flips the page from Buy to Install', async () => {
    h.marketItemId.value = 'asset-1'
    const page = useMarketItem()
    await flush()
    expect(page.item.value?.owned).toBe(false)

    h.detail.mockClear()
    h.detail.mockResolvedValue(asset({ owned: true }))
    h.owns.mockImplementation((rootId) => rootId === 'root-1')
    h.rev.value++
    await flush()

    expect(h.owns).toHaveBeenCalledWith('root-1')
    expect(h.detail).toHaveBeenCalledTimes(1)
    expect(page.item.value?.owned).toBe(true)
  })

  it('a settlement for someone else’s lineage costs nothing', async () => {
    h.marketItemId.value = 'asset-1'
    useMarketItem()
    await flush()

    h.detail.mockClear()
    h.owns.mockReturnValue(false)
    h.rev.value++
    await flush()

    expect(h.detail).not.toHaveBeenCalled()
  })

  it('an already-owned listing does not re-read on every settlement', async () => {
    h.detail.mockResolvedValue(asset({ owned: true }))
    h.marketItemId.value = 'asset-1'
    useMarketItem()
    await flush()

    h.detail.mockClear()
    h.owns.mockReturnValue(true)
    h.rev.value++
    await flush()

    expect(h.detail).not.toHaveBeenCalled()
  })

  it('close hands back to the panel, which clears the URL key', async () => {
    h.marketItemId.value = 'asset-1'
    const page = useMarketItem()
    await flush()

    page.close()
    expect(h.closeMarketItem).toHaveBeenCalledTimes(1)
    await flush()
    expect(page.item.value).toBeNull()
  })
})
