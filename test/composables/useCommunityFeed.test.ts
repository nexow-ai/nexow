// useCommunityFeed: the optimistic like/follow paths (flip → write → revert on
// failure) and the load/merge pipeline. These are the spots that regress
// silently — the UI stays plausible while counts drift.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useCommunityFeed } from '~/composables/community/useCommunityFeed'
import type { CommunityFeedItem } from '~/types/profileFeed'

const state = {
  rpcRows: [] as unknown[],
  rpcError: null as { message: string } | null,
  writeError: null as { message: string } | null,
  writes: [] as Array<{ table: string, op: 'insert' | 'delete' }>
}

function reset() {
  state.rpcRows = []
  state.rpcError = null
  state.writeError = null
  state.writes = []
}

/** Awaitable filter chain: .delete().eq(...).eq(...) resolves like supabase-js. */
function writeChain(table: string, op: 'insert' | 'delete') {
  state.writes.push({ table, op })
  const result = Promise.resolve({ error: state.writeError })
  const chain: Record<string, unknown> = {
    eq: () => chain,
    then: result.then.bind(result),
    catch: result.catch.bind(result)
  }
  return chain
}

const client = {
  // The parameters are declared, though unused, so `rpc.mock.calls` is typed
  // `[string, Record<string, unknown>][]`. Without them the call tuple is `[]` and
  // the `calls.at(-1)![1]` reads below — which are how these tests assert the RPC
  // arguments — cannot be indexed.
  rpc: vi.fn(async (_fn: string, _args?: Record<string, unknown>) => ({ data: state.rpcRows, error: state.rpcError })),
  from: vi.fn((table: string) => ({
    insert: () => writeChain(table, 'insert'),
    delete: () => writeChain(table, 'delete')
  })),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)

function row(id: string, over: Partial<CommunityFeedItem> = {}) {
  return {
    id,
    profile_id: `author-${id}`,
    body: `post ${id}`,
    kind: 'text',
    artifact: null,
    created_at: over.created_at ?? '2026-07-01T00:00:00Z',
    updated_at: over.created_at ?? '2026-07-01T00:00:00Z',
    like_count: 0,
    comment_count: 0,
    install_count: 0,
    author_username: `user_${id}`,
    author_display_name: null,
    author_avatar_url: null,
    author_country_code: null,
    author_accent_color: null,
    author_profile_theme: null,
    liked_by_viewer: false,
    following_author: false,
    media: [],
    ...over
  }
}

describe('useCommunityFeed', () => {
  beforeEach(() => {
    reset()
    vi.clearAllMocks()
  })

  it('loadInitial maps rows newest-first and flags done on a short page', async () => {
    state.rpcRows = [
      row('a', { created_at: '2026-07-01T00:00:00Z' }),
      row('b', { created_at: '2026-07-03T00:00:00Z' })
    ]
    const feed = useCommunityFeed()
    await feed.loadInitial('discover')
    expect(feed.items.value.map((it) => it.id)).toEqual(['b', 'a'])
    expect(feed.done.value).toBe(true)
    expect(feed.error.value).toBeNull()
  })

  it('contacts mode reaches the RPC as p_mode and round-trips through loadInitial', async () => {
    state.rpcRows = [row('a')]
    const feed = useCommunityFeed()
    await feed.loadInitial('contacts')
    expect(feed.mode.value).toBe('contacts')
    const lastArgs = client.rpc.mock.calls.at(-1)![1] as Record<string, unknown>
    expect(lastArgs.p_mode).toBe('contacts')
  })

  it('surfaces a load failure through error', async () => {
    state.rpcError = { message: 'boom' }
    const feed = useCommunityFeed()
    await feed.loadInitial('discover')
    expect(feed.error.value).toBe('boom')
    expect(feed.items.value).toEqual([])
  })

  it('toggleLike is optimistic and writes the matching mutation', async () => {
    state.rpcRows = [row('a')]
    const feed = useCommunityFeed()
    await feed.loadInitial('discover')
    const post = feed.items.value[0]!

    const { error } = await feed.toggleLike(post, 'viewer-1')
    expect(error).toBeUndefined()
    expect(post.liked_by_viewer).toBe(true)
    expect(post.like_count).toBe(1)
    expect(state.writes).toEqual([{ table: 'profile_post_likes', op: 'insert' }])

    await feed.toggleLike(post, 'viewer-1')
    expect(post.liked_by_viewer).toBe(false)
    expect(post.like_count).toBe(0)
    expect(state.writes[1]).toEqual({ table: 'profile_post_likes', op: 'delete' })
  })

  it('toggleLike reverts the optimistic flip when the write fails', async () => {
    state.rpcRows = [row('a', { like_count: 3 })]
    const feed = useCommunityFeed()
    await feed.loadInitial('discover')
    const post = feed.items.value[0]!

    state.writeError = { message: 'rate_limited' }
    const { error } = await feed.toggleLike(post, 'viewer-1')
    expect(error).toBe('rate_limited')
    expect(post.liked_by_viewer).toBe(false)
    expect(post.like_count).toBe(3)
  })

  it('setTag reloads with p_tag and clears back to null', async () => {
    state.rpcRows = [row('a')]
    const feed = useCommunityFeed()
    await feed.loadInitial('discover')

    await feed.setTag('trading')
    expect(feed.tag.value).toBe('trading')
    let lastArgs = client.rpc.mock.calls.at(-1)![1] as Record<string, unknown>
    expect(lastArgs.p_tag).toBe('trading')

    await feed.setTag(null)
    lastArgs = client.rpc.mock.calls.at(-1)![1] as Record<string, unknown>
    expect(lastArgs.p_tag).toBeNull()
  })

  it('toggleFollow flips every post by the author and reverts on failure', async () => {
    state.rpcRows = [
      row('a', { profile_id: 'author-x', created_at: '2026-07-02T00:00:00Z' }),
      row('b', { profile_id: 'author-x', created_at: '2026-07-01T00:00:00Z' }),
      row('c', { profile_id: 'other' })
    ]
    const feed = useCommunityFeed()
    await feed.loadInitial('discover')

    await feed.toggleFollow('author-x', 'viewer-1')
    const byAuthor = feed.items.value.filter((it) => it.profile_id === 'author-x')
    expect(byAuthor.every((it) => it.following_author)).toBe(true)
    expect(feed.items.value.find((it) => it.profile_id === 'other')!.following_author).toBe(false)
    expect(state.writes).toEqual([{ table: 'profile_follows', op: 'insert' }])

    state.writeError = { message: 'nope' }
    const { error } = await feed.toggleFollow('author-x', 'viewer-1')
    expect(error).toBe('nope')
    expect(byAuthor.every((it) => it.following_author)).toBe(true)
  })
})
