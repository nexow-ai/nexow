// @vitest-environment nuxt
//
// The feed's live behaviour beyond the counter patch (useCommunityFeedCounters):
//  - new posts from others WAIT behind the pill (`pending`) instead of jumping in;
//    the viewer's own post never lands there (the composer refreshes the feed),
//    nor does a post by someone the viewer blocked (the feed RPC leaves it out);
//  - revealing them merges the newest page — or reloads from the top when more
//    than a page piled up — and marks them fresh so they glow in;
//  - counters are ordered by revision across both live paths: a stale patch can't
//    roll back what a newer broadcast already showed;
//  - a post's media and edits patch in place from the live stream.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { nextTick, ref } from 'vue'
import { useCommunityFeed } from '~/composables/community/useCommunityFeed'
import { __injectLivePayloadForTests, __resetCommunityLiveForTests } from '~/composables/community/useCommunityLive'
import { __resetBlockedProfilesForTests, markProfileBlocked } from '~/composables/community/useBlockedProfiles'

type Handler = (payload: { eventType: string, old?: unknown, new?: unknown }) => void
interface Filter { event?: string, table?: string, filter?: string, select?: string[] }

const channels: Array<{ topic: string, handlers: Array<{ filter: Filter, handler: Handler }> }> = []
const state = { rows: [] as Record<string, unknown>[], rpcCalls: [] as Array<Record<string, unknown>> }

const client = {
  rpc: vi.fn(async (fn: string, args?: Record<string, unknown>) => {
    if (fn === 'community_live_config') return { data: { enabled: false, v: 1 }, error: null }
    state.rpcCalls.push(args ?? {})
    return { data: state.rows, error: null }
  }),
  from: vi.fn(() => {
    const api: Record<string, unknown> = {}
    const self = () => api
    api.select = self
    api.eq = self
    api.in = self
    api.then = (...args: Parameters<Promise<unknown>['then']>) => Promise.resolve({ data: [], error: null }).then(...args)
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
  removeChannel: vi.fn(async () => 'ok')
}

mockNuxtImport('useSupabaseClient', () => () => client)

const ME = '99999999-9999-4999-8999-999999999999'
mockNuxtImport('useAuth', () => () => ({ userId: ref(ME), isAuthenticated: ref(true) }))

const P1 = '11111111-1111-4111-8111-111111111111'
const P2 = '22222222-2222-4222-8222-222222222222'
const AUTHOR = '33333333-3333-4333-8333-333333333333'

function row(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, profile_id: AUTHOR, body: 'hi', kind: 'text', artifact: null,
    visibility: 'public', created_at: '2026-08-01T00:00:00Z', updated_at: '2026-08-01T00:00:00Z',
    like_count: 1, comment_count: 0, install_count: 0, view_count: 0,
    author_username: 'ada', author_display_name: 'Ada', author_avatar_url: null,
    author_country_code: null, author_accent_color: null, author_profile_theme: null,
    liked_by_viewer: false, following_author: false, media: [],
    ...over
  }
}

function insertHandler(): Handler {
  const ch = channels.filter((c) => /^community-feed-\d+$/.test(c.topic)).at(-1)!
  return ch.handlers.find((h) => h.filter.event === 'INSERT')!.handler
}

function patchEntry() {
  const ch = channels.filter((c) => c.topic.startsWith('community-feed-patch-')).at(-1)!
  return ch.handlers.find((h) => h.filter.event === 'UPDATE')!
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

async function liveFeed(rows: Record<string, unknown>[]) {
  state.rows = rows
  const feed = useCommunityFeed()
  await feed.loadInitial('discover')
  feed.startRealtime()
  await flush()
  return feed
}

describe('useCommunityFeed — live posts', () => {
  beforeEach(() => {
    __resetCommunityLiveForTests()
    __resetBlockedProfilesForTests()
    channels.length = 0
    state.rows = []
    state.rpcCalls = []
    vi.clearAllMocks()
  })

  it("holds someone else's new post behind the pill instead of refetching", async () => {
    const feed = await liveFeed([row(P1)])
    const before = state.rpcCalls.length

    insertHandler()({ eventType: 'INSERT', new: { id: P2, profile_id: AUTHOR, kind: 'text', body: 'new!' } })

    expect(feed.pending.value.map((p) => p.id)).toEqual([P2])
    expect(feed.items.value.map((it) => it.id)).toEqual([P1])
    expect(state.rpcCalls.length).toBe(before)
    feed.stopRealtime()
  })

  it("never puts the viewer's own post behind the pill", async () => {
    const feed = await liveFeed([row(P1)])
    insertHandler()({ eventType: 'INSERT', new: { id: P2, profile_id: ME, kind: 'text', body: 'mine' } })
    expect(feed.pending.value).toHaveLength(0)
    feed.stopRealtime()
  })

  it('never promises a post by someone the viewer blocked', async () => {
    const feed = await liveFeed([row(P1)])
    markProfileBlocked(AUTHOR, true)
    insertHandler()({ eventType: 'INSERT', new: { id: P2, profile_id: AUTHOR, kind: 'text', body: 'x' } })
    __injectLivePayloadForTests({
      v: 1, t: 'post', p: P2, a: AUTHOR, at: 1, k: 'text',
      n: { rev: 0, like: 0, comment: 0, view: 0, install: 0, rt: 0, rc: {} }
    })
    expect(feed.pending.value).toHaveLength(0)
    feed.stopRealtime()
  })

  it('dedupes the same post arriving over both live paths', async () => {
    const feed = await liveFeed([row(P1)])
    insertHandler()({ eventType: 'INSERT', new: { id: P2, profile_id: AUTHOR, kind: 'text', body: 'x' } })
    __injectLivePayloadForTests({
      v: 1, t: 'post', p: P2, a: AUTHOR, at: 1, k: 'text',
      n: { rev: 0, like: 0, comment: 0, view: 0, install: 0, rt: 0, rc: {} }
    })
    expect(feed.pending.value).toHaveLength(1)
    feed.stopRealtime()
  })

  it('reveals pending posts on flush and marks them fresh', async () => {
    const feed = await liveFeed([row(P1)])
    insertHandler()({ eventType: 'INSERT', new: { id: P2, profile_id: AUTHOR, kind: 'text', body: 'x' } })

    state.rows = [row(P2, { created_at: '2026-08-02T00:00:00Z' }), row(P1)]
    await feed.flushPending()

    expect(feed.items.value.map((it) => it.id)).toEqual([P2, P1])
    expect(feed.pending.value).toHaveLength(0)
    expect(feed.freshIds.value.has(P2)).toBe(true)
    expect(feed.freshIds.value.has(P1)).toBe(false)
    feed.stopRealtime()
  })

  it('ignores a stale counter patch once a newer broadcast was applied', async () => {
    const feed = await liveFeed([row(P1, { counts_rev: 3 })])
    __injectLivePayloadForTests({
      v: 1, t: 'like', p: P1, a: AUTHOR, at: 1,
      n: { rev: 5, like: 8, comment: 0, view: 0, install: 0, rt: 0, rc: {} }
    })
    expect(feed.items.value[0]!.like_count).toBe(8)

    patchEntry().handler({ eventType: 'UPDATE', new: { id: P1, like_count: 2, counts_rev: 4 } })
    expect(feed.items.value[0]!.like_count).toBe(8)

    patchEntry().handler({ eventType: 'UPDATE', new: { id: P1, like_count: 9, counts_rev: 6 } })
    expect(feed.items.value[0]!.like_count).toBe(9)
    feed.stopRealtime()
  })

  it('patches media and edits in place from the live stream', async () => {
    const feed = await liveFeed([row(P1)])
    const media = [{ id: P2, post_id: P1, profile_id: AUTHOR, url: 'https://cdn/x.jpg', storage_path: 'x', media_type: 'image', position: 0, created_at: 'now' }]
    __injectLivePayloadForTests({
      v: 1, t: 'media', p: P1, a: AUTHOR, at: 1, m: media,
      n: { rev: 0, like: 1, comment: 0, view: 0, install: 0, rt: 0, rc: {} }
    })
    expect(feed.items.value[0]!.media.map((m) => m.url)).toEqual(['https://cdn/x.jpg'])

    __injectLivePayloadForTests({
      v: 1, t: 'edit', p: P1, a: AUTHOR, at: 2, b: 'fixed typo',
      n: { rev: 0, like: 1, comment: 0, view: 0, install: 0, rt: 0, rc: {} }
    })
    expect(feed.items.value[0]!.body).toBe('fixed typo')
    feed.stopRealtime()
  })

  it('asks the patch channel for counters and edits only, never the artifact', async () => {
    const feed = await liveFeed([row(P1)])
    const select = patchEntry().filter.select ?? []
    expect(select).toContain('like_count')
    expect(select).toContain('body')
    expect(select).not.toContain('artifact')
    feed.stopRealtime()
  })
})
