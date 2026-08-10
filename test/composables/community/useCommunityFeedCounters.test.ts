// @vitest-environment nuxt
//
// The feed's live counter patch.
//
// Counts move without a refetch: a filtered UPDATE subscription on the loaded
// window writes the new absolute values straight onto the rows on screen. That is
// what makes an optimistic like converge, and it is now also how a view count
// climbs while a post sits in the feed.
//
// The invariant worth pinning is that the handler copies only what ARRIVED. A
// postgres UPDATE payload is one row, but not every column is meaningful to the
// feed, and treating a missing key as 0 would blank a counter on every unrelated
// edit — editing a post's body would zero its likes.
//
// This is a Nuxt-environment file on purpose: startRealtime() is client-guarded,
// so the node-environment sibling (useCommunityFeed.test.ts, which covers the RPC
// arguments) can never reach this code path at all.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useCommunityFeed } from '~/composables/community/useCommunityFeed'

type Handler = (payload: { eventType: string, old?: unknown, new?: unknown }) => void

interface Filter { event?: string, table?: string, filter?: string }

const channels: Array<{ topic: string, handlers: Array<{ filter: Filter, handler: Handler }> }> = []

const state = { rows: [] as Record<string, unknown>[] }

const client = {
  rpc: vi.fn(async () => ({ data: state.rows, error: null })),
  from: vi.fn(() => {
    const api: Record<string, unknown> = {}
    const self = () => api
    api.select = self
    api.eq = self
    api.in = self
    api.order = self
    api.limit = self
    api.maybeSingle = async () => ({ data: null, error: null })
    api.then = (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: [], error: null }).then(...args)
    return api
  }),
  channel: vi.fn((topic: string) => {
    const entry = { topic, handlers: [] as Array<{ filter: Filter, handler: Handler }> }
    channels.push(entry)
    const ch: Record<string, unknown> = {
      on(_type: string, filter: Filter, handler: Handler) {
        entry.handlers.push({ filter, handler })
        return ch
      },
      subscribe: () => ch
    }
    return ch
  }),
  removeChannel: vi.fn(async () => 'ok'),
  auth: {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
  }
}

mockNuxtImport('useSupabaseClient', () => () => client)

/** A feed row with every column the RPC returns, so toItem has nothing to guess. */
function row(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, profile_id: 'u1', body: 'hi', kind: 'text', artifact: null,
    visibility: 'public', created_at: '2026-08-01T00:00:00Z', updated_at: '2026-08-01T00:00:00Z',
    like_count: 1, comment_count: 2, install_count: 3, view_count: 4,
    author_username: 'ada', author_display_name: 'Ada', author_avatar_url: null,
    author_country_code: null, author_accent_color: null, author_profile_theme: null,
    liked_by_viewer: false, following_author: false, media: [],
    ...over
  }
}

/** The UPDATE handler on the window-filtered patch channel. */
function patchHandler(): Handler {
  const patch = channels.filter((c) => c.topic.startsWith('community-feed-patch-')).at(-1)
  const entry = patch?.handlers.find((h) => h.filter.event === 'UPDATE')
  if (!entry) throw new Error('no patch channel UPDATE handler was registered')
  return entry.handler
}

async function liveFeed(rows: Record<string, unknown>[]) {
  state.rows = rows
  const feed = useCommunityFeed()
  await feed.loadInitial('discover')
  feed.startRealtime()
  return feed
}

describe('useCommunityFeed — live counters', () => {
  beforeEach(() => {
    channels.length = 0
    state.rows = []
    vi.clearAllMocks()
  })

  it('writes an arriving view count onto the row on screen', async () => {
    const feed = await liveFeed([row('p1')])
    expect(feed.items.value[0]!.view_count).toBe(4)

    patchHandler()({ eventType: 'UPDATE', new: { id: 'p1', view_count: 9 } })

    expect(feed.items.value[0]!.view_count).toBe(9)
    feed.stopRealtime()
  })

  it('carries every counter in one payload', async () => {
    const feed = await liveFeed([row('p1')])

    patchHandler()({
      eventType: 'UPDATE',
      new: { id: 'p1', like_count: 10, comment_count: 20, install_count: 30, view_count: 40 }
    })

    const item = feed.items.value[0]!
    expect([item.like_count, item.comment_count, item.install_count, item.view_count])
      .toEqual([10, 20, 30, 40])
    feed.stopRealtime()
  })

  it('leaves counters alone when the update does not mention them', async () => {
    // A body edit is an UPDATE too. Treating the absent keys as 0 here would wipe
    // every count on the post the moment its author fixed a typo.
    const feed = await liveFeed([row('p1')])

    patchHandler()({ eventType: 'UPDATE', new: { id: 'p1', body: 'edited' } })

    const item = feed.items.value[0]!
    expect(item.body).toBe('edited')
    expect([item.like_count, item.comment_count, item.install_count, item.view_count])
      .toEqual([1, 2, 3, 4])
    feed.stopRealtime()
  })

  it('patches only the post the update names', async () => {
    const feed = await liveFeed([row('p1'), row('p2', { created_at: '2026-07-01T00:00:00Z' })])

    patchHandler()({ eventType: 'UPDATE', new: { id: 'p2', view_count: 99 } })

    expect(feed.items.value.find((it) => it.id === 'p1')!.view_count).toBe(4)
    expect(feed.items.value.find((it) => it.id === 'p2')!.view_count).toBe(99)
    feed.stopRealtime()
  })

  it('scopes the subscription to the loaded window', async () => {
    const feed = await liveFeed([row('p1'), row('p2', { created_at: '2026-07-01T00:00:00Z' })])

    const patch = channels.filter((c) => c.topic.startsWith('community-feed-patch-')).at(-1)!
    const update = patch.handlers.find((h) => h.filter.event === 'UPDATE')!
    expect(update.filter.table).toBe('profile_posts')
    expect(update.filter.filter).toBe('id=in.(p1,p2)')
    feed.stopRealtime()
  })
})
