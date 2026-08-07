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

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useMarketplaceLive } from '~/composables/marketplace/useMarketplaceLive'
import type { CatalogueAsset } from '~/composables/marketplace/useMarketplaceAssets'

type Handler = (payload: { new: Record<string, unknown> }) => void

/** The handlers the composable registered, keyed by `<event>:<table>`. */
const handlers = new Map<string, Handler>()
const removed: string[] = []

interface ChannelStub {
  name: string
  on: (
    type: string,
    filter: { event: string, table: string, filter?: string },
    handler: Handler
  ) => ChannelStub
  subscribe: () => ChannelStub
}

/** Channels opened, in order. A fresh object per call — the social channel is a
 *  SECOND subscription, and a shared stub could not tell the two apart. */
const opened: string[] = []
/** Every server-side filter string subscribed with, newest last. */
const filters: string[] = []

function makeChannel(name: string): ChannelStub {
  const stub: ChannelStub = {
    name,
    on(_type, filter, handler) {
      handlers.set(`${filter.event}:${filter.table}`, handler)
      if (filter.filter) filters.push(filter.filter)
      return stub
    },
    subscribe: () => stub
  }
  opened.push(name)
  return stub
}

mockNuxtImport('useSupabaseClient', () => () => ({
  channel: (name: string) => makeChannel(name),
  removeChannel: (channel: { name?: string }) => {
    removed.push(channel.name ?? '')
    return Promise.resolve('ok')
  }
}))

function emitAssetUpdate(row: Record<string, unknown>) {
  handlers.get('UPDATE:marketplace_assets')?.({ new: row })
}

function emitPostUpdate(row: Record<string, unknown>) {
  handlers.get('UPDATE:profile_posts')?.({ new: row })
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
  opened.length = 0
  filters.length = 0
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

// THE SOCIAL HALF — likes and comments, which do NOT live on the asset.
//
// Every listing has a backing post (0103), and that is where its likes and comments
// are counted. Without this the shelf and the community panel disagree about the same
// listing on the same screen, which is the specific thing that makes live counters
// worth having at all.
//
// Two things separate this from the counters above. `profile_posts` carries every like
// in the app, so it is the one table here that genuinely needs a SERVER-side filter —
// and these counters can go DOWN, so the monotonic rule must not apply to them.
describe('useMarketplaceLive — likes and comments', () => {
  // The resubscribe is debounced (typing in the search box rewrites the shelf on every
  // keystroke). Faking the clock makes that deterministic and stops a pending timer
  // from one test firing inside the next one.
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const listed = (over: Partial<CatalogueAsset> = {}) =>
    asset({ postId: 'post-1', likeCount: 2, commentCount: 1, ...over })

  /** Start, and let the debounced social subscription land. */
  function live(rows: () => CatalogueAsset[]) {
    const l = useMarketplaceLive(rows)
    l.start()
    l.reconcile()
    vi.advanceTimersByTime(1600)
    return l
  }

  it('moves a card’s likes and comments when its post is interacted with', () => {
    const rows = ref<CatalogueAsset[]>([listed()])
    live(() => rows.value)

    emitPostUpdate({ id: 'post-1', like_count: 9, comment_count: 4 })

    expect(rows.value[0]!.likeCount).toBe(9)
    expect(rows.value[0]!.commentCount).toBe(4)
  })

  // Somebody unliking is not an out-of-order delivery — it is the news.
  it('lets a like count FALL, unlike installs and views', () => {
    const rows = ref<CatalogueAsset[]>([listed({ likeCount: 9 })])
    live(() => rows.value)

    emitPostUpdate({ id: 'post-1', like_count: 8 })

    expect(rows.value[0]!.likeCount).toBe(8)
  })

  // The post counts every install the widget ever had, including pre-marketplace feed
  // imports; the card is showing this LISTING's installs. Crossing them would make the
  // card disagree with its own listing page.
  it('never takes install counts from the post', () => {
    const rows = ref<CatalogueAsset[]>([listed({ installCount: 4 })])
    live(() => rows.value)

    emitPostUpdate({ id: 'post-1', like_count: 3, install_count: 900 })

    expect(rows.value[0]!.installCount).toBe(4)
  })

  it('leaves a card whose post is not the one that changed alone', () => {
    const rows = ref<CatalogueAsset[]>([listed(), listed({ assetId: 'asset-2', postId: 'post-2' })])
    live(() => rows.value)

    emitPostUpdate({ id: 'post-2', like_count: 40 })

    expect(rows.value[0]!.likeCount).toBe(2)
    expect(rows.value[1]!.likeCount).toBe(40)
  })

  // profile_posts carries every like in the app — this is the one subscription here
  // that has to be narrowed at the server rather than in the handler.
  it('narrows the subscription to the posts actually on the shelf', () => {
    const rows = ref<CatalogueAsset[]>([listed(), listed({ assetId: 'asset-2', postId: 'post-2' })])
    live(() => rows.value)

    expect(filters.at(-1)).toBe('id=in.(post-1,post-2)')
  })

  it('does not churn the socket when the same shelf reconciles again', () => {
    const rows = ref<CatalogueAsset[]>([listed()])
    const l = live(() => rows.value)

    l.reconcile()
    vi.advanceTimersByTime(1600)

    expect(opened).toEqual(['marketplace-shelf', opened[1]])
    expect(opened).toHaveLength(2)
  })

  it('resubscribes when the shelf pages to different listings', () => {
    const rows = ref<CatalogueAsset[]>([listed()])
    const l = live(() => rows.value)

    rows.value = [listed({ assetId: 'asset-3', postId: 'post-3' })]
    l.reconcile()
    vi.advanceTimersByTime(1600)

    expect(filters.at(-1)).toBe('id=in.(post-3)')
  })

  it('opens no social channel for a shelf whose listings have no posts', () => {
    const rows = ref<CatalogueAsset[]>([asset({ postId: null })])
    live(() => rows.value)

    expect(opened).toEqual(['marketplace-shelf'])
  })

  it('takes both channels down together', () => {
    const rows = ref<CatalogueAsset[]>([listed()])
    live(() => rows.value).stop()

    expect(removed).toHaveLength(2)
    expect(removed).toContain('marketplace-shelf')
  })
})
