// @vitest-environment nuxt
//
// useProfilePostInteractions — likes + emoji reactions for the posts a surface shows.
//
// Pinned here:
//  - reaction totals seed from the post's counter column (one row per post), and
//    fall back to counting raw reaction rows on a database without it;
//  - live snapshots are ABSOLUTE and ordered by revision: newer wins, older is
//    ignored, whatever order they land in;
//  - the viewer's own actions from another tab update their flags;
//  - growing the window never clears flags it already knows (they used to flicker);
//  - a failed reaction write reverts its optimistic bump.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick, ref } from 'vue'
import {
  useProfilePostInteractions,
  __resetInteractionsSchemaProbeForTests,
  type ProfilePostInteractions
} from '~/composables/account/useProfilePostInteractions'
import { __injectLivePayloadForTests, __resetCommunityLiveForTests } from '~/composables/community/useCommunityLive'

const P1 = '11111111-1111-4111-8111-111111111111'
const P2 = '22222222-2222-4222-8222-222222222222'
const ME = '33333333-3333-4333-8333-333333333333'
const OTHER = '44444444-4444-4444-8444-444444444444'

interface Select { table: string, columns: string }

const state = {
  selects: [] as Select[],
  counters: [] as Array<Record<string, unknown>>,
  countersError: null as unknown,
  reactionRows: [] as Array<{ post_id: string, emoji: string }>,
  likes: [] as Array<{ post_id: string }>,
  mine: [] as Array<{ post_id: string, emoji: string }>,
  writeError: null as unknown
}

function query(table: string, columns: string) {
  state.selects.push({ table, columns })
  let filteredByProfile = false
  const api: Record<string, unknown> = {}
  api.eq = (col: string) => {
    if (col === 'profile_id') filteredByProfile = true
    return api
  }
  api.in = () => api
  api.then = (...args: Parameters<Promise<unknown>['then']>) => {
    let result: { data: unknown, error: unknown }
    if (table === 'profile_posts') result = { data: state.countersError ? null : state.counters, error: state.countersError }
    else if (table === 'profile_post_likes') result = { data: state.likes, error: null }
    else if (table === 'profile_post_reactions') result = { data: filteredByProfile ? state.mine : state.reactionRows, error: null }
    else result = { data: [], error: null }
    return Promise.resolve(result).then(...args)
  }
  return api
}

const client = {
  from: vi.fn((table: string) => ({
    select: (columns: string) => query(table, columns),
    insert: async () => ({ error: state.writeError }),
    delete: () => {
      const chain: Record<string, unknown> = {}
      chain.eq = () => chain
      chain.then = (...args: Parameters<Promise<unknown>['then']>) => Promise.resolve({ error: state.writeError }).then(...args)
      return chain
    }
  })),
  rpc: vi.fn(async () => ({ data: null, error: { code: 'PGRST202' } })),
  channel: vi.fn(() => {
    const ch: Record<string, unknown> = { on: () => ch, subscribe: () => ch }
    return ch
  }),
  removeChannel: vi.fn(async () => 'ok')
}

mockNuxtImport('useSupabaseClient', () => () => client)

const viewer = ref<string | null>(ME)
mockNuxtImport('useAuth', () => () => ({ userId: viewer, isAuthenticated: ref(true) }))
mockNuxtImport('useAuthModal', () => () => ({ openAuth: vi.fn() }))

async function flush() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

async function mountStore(ids: string[]) {
  const postIds = ref(ids)
  let store!: ProfilePostInteractions
  await mountSuspended(defineComponent({
    setup() {
      store = useProfilePostInteractions(postIds)
      return () => h('div')
    }
  }))
  await flush()
  return { store, postIds }
}

function live(over: Record<string, unknown>) {
  return {
    v: 1, t: 'react', p: P1, a: OTHER, at: 1, e: '🔥',
    n: { rev: 5, like: 0, comment: 0, view: 0, install: 0, rt: 3, rc: { '🔥': 3 } },
    ...over
  }
}

describe('useProfilePostInteractions', () => {
  beforeEach(() => {
    __resetCommunityLiveForTests()
    __resetInteractionsSchemaProbeForTests()
    viewer.value = ME
    state.selects = []
    state.counters = [{ id: P1, reaction_counts: { '🔥': 2, '👍': 1 }, counts_rev: 4 }]
    state.countersError = null
    state.reactionRows = []
    state.likes = []
    state.mine = []
    state.writeError = null
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('seeds reaction totals from the counter column, one row per post', async () => {
    // Raw rows that disagree with the counter: if the store counted these (the old
    // download-every-row path, which capped out at 1000 rows) the totals would show it.
    state.reactionRows = [{ post_id: P1, emoji: '😢' }]
    const { store } = await mountStore([P1])
    expect(state.selects).toContainEqual({ table: 'profile_posts', columns: 'id, reaction_counts, counts_rev' })
    expect(store.reactionCountFor(P1, '😢')).toBe(0)
    expect(store.reactionCountFor(P1, '🔥')).toBe(2)
    expect(store.topReactions(P1).map((r) => r.emoji)).toEqual(['🔥', '👍'])
    expect(store.reactionTotal(P1)).toBe(3)
  })

  it('falls back to counting reaction rows on a database without the column', async () => {
    state.countersError = { code: '42703', message: 'column does not exist' }
    state.reactionRows = [
      { post_id: P1, emoji: '🎉' },
      { post_id: P1, emoji: '🎉' },
      { post_id: P1, emoji: '😮' }
    ]
    const { store } = await mountStore([P1])
    expect(store.reactionCountFor(P1, '🎉')).toBe(2)
    expect(store.reactionCountFor(P1, '😮')).toBe(1)
  })

  it('applies a newer live snapshot and ignores an older one', async () => {
    const { store } = await mountStore([P1])
    __injectLivePayloadForTests(live({ n: { rev: 6, like: 0, comment: 0, view: 0, install: 0, rt: 4, rc: { '🔥': 4 } } }))
    expect(store.reactionCountFor(P1, '🔥')).toBe(4)
    expect(store.reactionCountFor(P1, '👍')).toBe(0)

    // Arrives late, describes an earlier state: must not roll the count back.
    __injectLivePayloadForTests(live({ n: { rev: 5, like: 0, comment: 0, view: 0, install: 0, rt: 1, rc: { '🔥': 1 } } }))
    expect(store.reactionCountFor(P1, '🔥')).toBe(4)
  })

  it('ignores events for posts it is not showing', async () => {
    const { store } = await mountStore([P1])
    __injectLivePayloadForTests(live({ p: P2, n: { rev: 99, like: 0, comment: 0, view: 0, install: 0, rt: 9, rc: { '🔥': 9 } } }))
    expect(store.reactionCountFor(P2, '🔥')).toBe(0)
  })

  it("follows the viewer's own actions from another tab", async () => {
    const { store } = await mountStore([P1])
    __injectLivePayloadForTests(live({ a: ME, t: 'like', e: undefined, n: { rev: 6, like: 1, comment: 0, view: 0, install: 0, rt: 3, rc: { '🔥': 2, '👍': 1 } } }))
    expect(store.isLiked(P1)).toBe(true)
    __injectLivePayloadForTests(live({ a: ME, t: 'react', e: '🎉', n: { rev: 7, like: 1, comment: 0, view: 0, install: 0, rt: 4, rc: { '🔥': 2, '👍': 1, '🎉': 1 } } }))
    expect(store.hasViewerReaction(P1, '🎉')).toBe(true)
    __injectLivePayloadForTests(live({ a: ME, t: 'unlike', e: undefined, n: { rev: 8, like: 0, comment: 0, view: 0, install: 0, rt: 4, rc: { '🔥': 2, '👍': 1, '🎉': 1 } } }))
    expect(store.isLiked(P1)).toBe(false)
  })

  it('keeps known flags while the window grows (no flicker), fetching only the new ids', async () => {
    state.likes = [{ post_id: P1 }]
    const { store, postIds } = await mountStore([P1])
    expect(store.isLiked(P1)).toBe(true)

    vi.useFakeTimers()
    state.likes = []
    state.selects = []
    postIds.value = [P1, P2]
    await nextTick()
    // Debounced, and in the meantime nothing was wiped.
    expect(store.isLiked(P1)).toBe(true)
    vi.advanceTimersByTime(400)
    vi.useRealTimers()
    await flush()
    expect(store.isLiked(P1)).toBe(true)
    expect(state.selects.length).toBeGreaterThan(0)
  })

  it('mounts on an empty window while live updates are already in fallback mode', async () => {
    const legacyChannels = () => client.channel.mock.calls
      .filter((call) => String((call as unknown[])[0]).startsWith('profile-post-interactions-')).length
    // Another surface already put the shared live stream into fallback: there is no
    // community_live_config here, so the first mount ends up subscribing the old way.
    // (Counts are deltas: stores from earlier tests are still mounted and follow the
    // shared mode too.)
    await mountStore([P1])
    await vi.waitFor(() => expect(legacyChannels()).toBeGreaterThan(0))

    // An empty window syncs synchronously inside the immediate watcher and goes
    // straight to startLegacy. When that watcher sat above the legacy state, this
    // threw "Cannot access 'legacyKey' before initialization".
    const rejections: unknown[] = []
    const collect = (reason: unknown) => { rejections.push(reason) }
    process.on('unhandledRejection', collect)
    try {
      const { postIds } = await mountStore([])
      const before = legacyChannels()
      postIds.value = [P2]
      await vi.waitFor(() => expect(legacyChannels()).toBe(before + 1))
      await new Promise((resolve) => setTimeout(resolve, 0))
    } finally {
      process.off('unhandledRejection', collect)
    }
    expect(rejections).toEqual([])
  })

  it('bumps a reaction optimistically and reverts it when the write fails', async () => {
    const { store } = await mountStore([P1])
    state.writeError = { message: 'rate limited' }
    const pending = store.toggleReaction(P1, '🎉')
    expect(store.hasViewerReaction(P1, '🎉')).toBe(true)
    expect(store.reactionCountFor(P1, '🎉')).toBe(1)
    const result = await pending
    expect(result.error).toBe('rate limited')
    expect(store.hasViewerReaction(P1, '🎉')).toBe(false)
    expect(store.reactionCountFor(P1, '🎉')).toBe(0)
  })
})
