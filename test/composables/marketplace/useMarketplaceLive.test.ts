// THE SHELF, LIVE — one channel patching the cards actually on screen.
//
// Three things here are not obvious and all three are load-bearing:
//
//   * COUNTERS ONLY GO UP. Realtime can deliver out of order, and a card whose
//     install count flickers backwards reads as a bug even when the number it
//     settles on is right.
//   * A FORK MOVES A ROW NOTHING UPDATED. Forking publishes a NEW asset; the
//     listing that was forked is untouched, so no `marketplace_assets` UPDATE ever
//     arrives for it. The activity event's `origin_lineage_id` is the only thing
//     that can move that counter without a refetch.
//   * EVENTS FOR OFF-SCREEN CARDS ARE HELD, not dropped. Paging to a listing whose
//     count ticked ten minutes ago must not show the number the first fetch saw.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useMarketplaceLive } from '~/composables/marketplace/useMarketplaceLive'
import type { CatalogueAsset } from '~/composables/marketplace/useMarketplaceAssets'

type Handler = (payload: { new: Record<string, unknown> }) => void

/** The handlers the composable registered, keyed by `<event>:<table>`. */
const handlers = new Map<string, Handler>()
const removed: string[] = []

interface ChannelStub {
  name?: string
  on: (type: string, filter: { event: string, table: string }, handler: Handler) => ChannelStub
  subscribe: () => ChannelStub
}

const channelStub: ChannelStub = {
  on(_type, filter, handler) {
    handlers.set(`${filter.event}:${filter.table}`, handler)
    return channelStub
  },
  subscribe() {
    return channelStub
  }
}

mockNuxtImport('useSupabaseClient', () => () => ({
  channel: (name: string) => {
    channelStub.name = name
    return channelStub
  },
  removeChannel: (channel: { name?: string }) => {
    removed.push(channel.name ?? '')
    return Promise.resolve('ok')
  }
}))

function emitAssetUpdate(row: Record<string, unknown>) {
  handlers.get('UPDATE:marketplace_assets')?.({ new: row })
}

function emitActivity(row: Record<string, unknown>) {
  handlers.get('INSERT:marketplace_activity')?.({ new: row })
}

function asset(over: Partial<CatalogueAsset> = {}): CatalogueAsset {
  return {
    assetId: 'asset-1',
    kind: 'widget',
    rootId: 'root-1',
    parentId: null,
    version: 1,
    title: 'BTC desk',
    description: '',
    category: 'trading',
    subcategory: '',
    tags: [],
    connectors: [],
    installCount: 4,
    viewCount: 10,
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
    lineageId: 'lineage-a',
    preview: null,
    postId: null,
    priceUsdc: 0,
    sellerWallet: '',
    owned: true,
    cover: null,
    ...over
  }
}

beforeEach(() => {
  handlers.clear()
  removed.length = 0
})

describe('useMarketplaceLive', () => {
  it('patches the counters of the card the event belongs to', () => {
    const rows = ref<CatalogueAsset[]>([asset()])
    const live = useMarketplaceLive(() => rows.value)
    live.start()

    emitAssetUpdate({ id: 'asset-1', install_count: 9, view_count: 42 })

    expect(rows.value[0]!.installCount).toBe(9)
    expect(rows.value[0]!.viewCount).toBe(42)
  })

  it('never lets a counter go backwards on an out-of-order delivery', () => {
    const rows = ref<CatalogueAsset[]>([asset({ installCount: 9 })])
    const live = useMarketplaceLive(() => rows.value)
    live.start()

    emitAssetUpdate({ id: 'asset-1', install_count: 5 })

    expect(rows.value[0]!.installCount).toBe(9)
  })

  it('leaves other cards alone', () => {
    const rows = ref<CatalogueAsset[]>([asset(), asset({ assetId: 'asset-2', installCount: 1 })])
    const live = useMarketplaceLive(() => rows.value)
    live.start()

    emitAssetUpdate({ id: 'asset-1', install_count: 12 })

    expect(rows.value[1]!.installCount).toBe(1)
  })

  // The forked listing's own row never changes, so this event is the only signal.
  it('bumps the FORKED listing when somebody forks it', () => {
    const rows = ref<CatalogueAsset[]>([asset({ lineageId: 'lineage-a', forkCount: 2 })])
    const live = useMarketplaceLive(() => rows.value)
    live.start()

    emitActivity({
      id: 'ev-1',
      kind: 'forked',
      asset_id: 'asset-9',
      lineage_id: 'lineage-b',
      origin_lineage_id: 'lineage-a'
    })

    expect(rows.value[0]!.forkCount).toBe(3)
  })

  it('does not credit a fork to the lineage that DID the forking', () => {
    const rows = ref<CatalogueAsset[]>([asset({ lineageId: 'lineage-b', forkCount: 0 })])
    const live = useMarketplaceLive(() => rows.value)
    live.start()

    emitActivity({
      id: 'ev-1',
      kind: 'forked',
      asset_id: 'asset-9',
      lineage_id: 'lineage-b',
      origin_lineage_id: 'lineage-a'
    })

    expect(rows.value[0]!.forkCount).toBe(0)
  })

  it('holds counts for a card that is not on screen and applies them when it arrives', () => {
    const rows = ref<CatalogueAsset[]>([])
    const live = useMarketplaceLive(() => rows.value)
    live.start()

    emitAssetUpdate({ id: 'asset-1', install_count: 30 })
    rows.value = [asset({ installCount: 4 })]
    live.reconcile()

    expect(rows.value[0]!.installCount).toBe(30)
  })

  it('reports a publication so the shelf can offer to show it', () => {
    const rows = ref<CatalogueAsset[]>([asset()])
    const onEvent = vi.fn()
    const live = useMarketplaceLive(() => rows.value, { onEvent })
    live.start()

    emitActivity({ id: 'ev-1', kind: 'published', asset_id: 'asset-77', lineage_id: 'lineage-z' })

    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'published', assetId: 'asset-77' })
    )
  })

  it('opens exactly one channel however often it is started', () => {
    const rows = ref<CatalogueAsset[]>([asset()])
    const live = useMarketplaceLive(() => rows.value)
    live.start()
    live.start()
    live.stop()

    expect(removed).toEqual(['marketplace-shelf'])
  })
})
