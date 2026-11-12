// @vitest-environment nuxt
//
// useCommunityLive — the one shared subscription to the private `community:live`
// broadcast topic. What is pinned here:
//  - it is ONE channel however many surfaces acquire it, on the stable topic the
//    database sends to, configured private (SELECT-only policies: clients can't
//    forge events);
//  - it never joins when the migration is missing or switched off (legacy mode),
//    and gives up after repeated failures rather than retrying forever;
//  - events reach the listeners of their post and the '*' listeners, malformed
//    ones never do, and only narrated types enter the `recent` buffer;
//  - an actor the viewer blocked still moves the counts (the event is dispatched,
//    marked `muted`) but is never narrated.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { nextTick, ref } from 'vue'
import { useCommunityLive, __resetCommunityLiveForTests } from '~/composables/community/useCommunityLive'
import {
  __resetBlockedProfilesForTests,
  isBlockedProfile,
  markProfileBlocked
} from '~/composables/community/useBlockedProfiles'

type StatusCb = (status: string) => void
type BroadcastCb = (msg: { event: string, payload: unknown }) => void

interface FakeChannel {
  topic: string
  config: unknown
  broadcast: BroadcastCb | null
  status: StatusCb | null
}

const channels: FakeChannel[] = []
const state = {
  config: { data: { enabled: true, v: 1 } as unknown, error: null as unknown },
  blocks: [] as { blocked_id: string }[]
}
const viewer = ref<string | null>('33333333-3333-4333-8333-333333333333')

const client = {
  rpc: vi.fn(async (fn: string) => (fn === 'community_live_config' ? state.config : { data: null, error: null })),
  channel: vi.fn((topic: string, opts?: { config?: unknown }) => {
    const entry: FakeChannel = { topic, config: opts?.config, broadcast: null, status: null }
    channels.push(entry)
    const ch: Record<string, unknown> = {
      on(type: string, _filter: unknown, cb: BroadcastCb) {
        if (type === 'broadcast') entry.broadcast = cb
        return ch
      },
      subscribe(cb: StatusCb) {
        entry.status = cb
        return ch
      }
    }
    return ch
  }),
  removeChannel: vi.fn(async () => 'ok'),
  from: vi.fn((table: string) => {
    const query: Record<string, unknown> = {
      select: () => query,
      eq: () => query,
      limit: async () => (table === 'profile_blocks' ? { data: state.blocks, error: null } : { data: [], error: null })
    }
    return query
  })
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => ({ userId: viewer, isAuthenticated: ref(true) }))

const P = '11111111-1111-4111-8111-111111111111'
const A = '22222222-2222-4222-8222-222222222222'

function wire(over: Record<string, unknown> = {}) {
  return {
    v: 1, t: 'like', p: P, a: A, at: 1,
    n: { rev: 1, like: 1, comment: 0, view: 0, install: 0, rt: 0, rc: {} },
    ...over
  }
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

describe('useCommunityLive', () => {
  beforeEach(() => {
    __resetCommunityLiveForTests()
    __resetBlockedProfilesForTests()
    channels.length = 0
    state.config = { data: { enabled: true, v: 1 }, error: null }
    state.blocks = []
    viewer.value = '33333333-3333-4333-8333-333333333333'
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
    __resetCommunityLiveForTests()
  })

  it('joins ONE private channel on the stable topic, however many surfaces acquire it', async () => {
    const live = useCommunityLive()
    const releaseA = live.acquire()
    const releaseB = live.acquire()
    await flush()

    expect(channels).toHaveLength(1)
    expect(channels[0]!.topic).toBe('community:live')
    expect(channels[0]!.config).toMatchObject({ private: true })
    expect(live.mode.value).toBe('connecting')

    channels[0]!.status!('SUBSCRIBED')
    expect(live.mode.value).toBe('live')
    releaseA()
    releaseB()
  })

  it('stays in legacy mode — and never joins — when the migration is missing', async () => {
    state.config = { data: null, error: { code: 'PGRST202', message: 'not found' } }
    const live = useCommunityLive()
    const release = live.acquire()
    await flush()

    expect(live.mode.value).toBe('legacy')
    expect(live.schemaReady.value).toBe(false)
    expect(channels).toHaveLength(0)
    release()
  })

  it('stays in legacy mode when the off-switch is on', async () => {
    state.config = { data: { enabled: false, v: 1 }, error: null }
    const live = useCommunityLive()
    const release = live.acquire()
    await flush()

    expect(live.mode.value).toBe('legacy')
    expect(live.schemaReady.value).toBe(true)
    expect(channels).toHaveLength(0)
    release()
  })

  it('routes events to their post and to "*" listeners, and drops malformed ones', async () => {
    const live = useCommunityLive()
    const release = live.acquire()
    await flush()
    const forPost = vi.fn()
    const forAll = vi.fn()
    const forOther = vi.fn()
    live.onActivity(P, forPost)
    live.onActivity('*', forAll)
    live.onActivity('99999999-9999-4999-8999-999999999999', forOther)

    channels[0]!.broadcast!({ event: 'activity', payload: wire() })
    channels[0]!.broadcast!({ event: 'activity', payload: wire({ t: 'react', e: 'not an emoji' }) })

    expect(forPost).toHaveBeenCalledTimes(1)
    expect(forAll).toHaveBeenCalledTimes(1)
    expect(forOther).not.toHaveBeenCalled()
    expect(forPost.mock.calls[0]![0]).toMatchObject({ type: 'like', postId: P, actorId: A })
    release()
  })

  it('narrates likes, reactions, comments and posts — not unlikes or media', async () => {
    const live = useCommunityLive()
    const release = live.acquire()
    await flush()
    channels[0]!.broadcast!({ event: 'activity', payload: wire({ t: 'unlike' }) })
    channels[0]!.broadcast!({ event: 'activity', payload: wire({ t: 'react', e: '🔥' }) })
    expect(live.recent.value.map((e) => e.type)).toEqual(['react'])
    release()
  })

  it('mutes an actor the viewer blocked: counts still dispatch, nothing is narrated', async () => {
    state.blocks = [{ blocked_id: A }]
    const live = useCommunityLive()
    const release = live.acquire()
    await flush()
    expect(isBlockedProfile(A)).toBe(true)
    const forPost = vi.fn()
    live.onActivity(P, forPost)

    channels[0]!.broadcast!({ event: 'activity', payload: wire({ t: 'react', e: '🔥', n: { rev: 2, like: 0, comment: 0, view: 0, install: 0, rt: 1, rc: { '🔥': 1 } } }) })

    expect(forPost).toHaveBeenCalledTimes(1)
    expect(forPost.mock.calls[0]![0]).toMatchObject({ type: 'react', muted: true, counts: { rev: 2, rt: 1 } })
    expect(live.recent.value).toEqual([])

    // Unblocking lets the next event through as usual.
    markProfileBlocked(A, false)
    channels[0]!.broadcast!({ event: 'activity', payload: wire({ t: 'like', n: { rev: 3, like: 1, comment: 0, view: 0, install: 0, rt: 1, rc: { '🔥': 1 } } }) })
    expect(forPost.mock.calls[1]![0].muted).toBeUndefined()
    expect(live.recent.value.map((e) => e.type)).toEqual(['like'])
    release()
  })

  it('never carries one account\'s blocks over to the next', async () => {
    state.blocks = [{ blocked_id: A }]
    const live = useCommunityLive()
    let release = live.acquire()
    await flush()
    expect(isBlockedProfile(A)).toBe(true)
    release()

    viewer.value = '44444444-4444-4444-8444-444444444444'
    state.blocks = []
    release = live.acquire()
    expect(isBlockedProfile(A)).toBe(false)
    await flush()
    expect(isBlockedProfile(A)).toBe(false)
    release()
  })

  it('keeps one listener failing from silencing the others', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const live = useCommunityLive()
    const release = live.acquire()
    await flush()
    const ok = vi.fn()
    live.onActivity(P, () => { throw new Error('boom') })
    live.onActivity(P, ok)
    channels[0]!.broadcast!({ event: 'activity', payload: wire() })
    expect(ok).toHaveBeenCalledTimes(1)
    errors.mockRestore()
    release()
  })

  it('tears the channel down only after a grace period with no surface left', async () => {
    vi.useFakeTimers()
    const live = useCommunityLive()
    const release = live.acquire()
    await flush()
    release()
    expect(client.removeChannel).not.toHaveBeenCalled()
    // Re-acquiring within the grace keeps the same channel.
    const again = live.acquire()
    vi.advanceTimersByTime(120_000)
    expect(client.removeChannel).not.toHaveBeenCalled()
    again()
    vi.advanceTimersByTime(61_000)
    expect(client.removeChannel).toHaveBeenCalledTimes(1)
    expect(live.mode.value).toBe('off')
  })

  it('gives up after three failed joins in a row and falls back to legacy', async () => {
    vi.useFakeTimers()
    const live = useCommunityLive()
    const release = live.acquire()
    await flush()

    channels.at(-1)!.status!('CHANNEL_ERROR')
    vi.advanceTimersByTime(2_000)
    channels.at(-1)!.status!('TIMED_OUT')
    vi.advanceTimersByTime(5_000)
    expect(live.mode.value).toBe('connecting')
    channels.at(-1)!.status!('CHANNEL_ERROR')

    expect(live.mode.value).toBe('legacy')
    const joins = channels.length
    vi.advanceTimersByTime(120_000)
    expect(channels.length).toBe(joins)
    release()
  })

  it('ignores a late CLOSED from a channel it already replaced', async () => {
    vi.useFakeTimers()
    const live = useCommunityLive()
    const release = live.acquire()
    await flush()
    const first = channels[0]!
    first.status!('CHANNEL_ERROR')
    vi.advanceTimersByTime(2_000)
    const second = channels.at(-1)!
    expect(second).not.toBe(first)
    second.status!('SUBSCRIBED')
    first.status!('CLOSED')
    expect(live.mode.value).toBe('live')
    release()
  })

  it('fans a local burst out to every surface showing the post', () => {
    const live = useCommunityLive()
    const a = vi.fn()
    const b = vi.fn()
    live.onBurst(P, a)
    live.onBurst(P, b)
    live.burst(P, 'react', '🔥', 'center')
    expect(a).toHaveBeenCalledWith({ postId: P, kind: 'react', emoji: '🔥', at: 'center' })
    expect(b).toHaveBeenCalledTimes(1)
  })
})
