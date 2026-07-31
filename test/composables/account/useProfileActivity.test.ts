// useProfileActivity: the keyset-paginated activity stream on the public
// /<username> page.
//
// The parts that break silently are the paging arithmetic (a page shorter than
// PAGE_SIZE means "no more", and the cursor is the OLDEST loaded activity_at),
// the merge-by-activity_id that keeps a realtime refresh from duplicating rows,
// and the four realtime bindings — count bumps have to patch EVERY item that
// points at the post (a post can appear as both "posted" and "liked"), a DELETE
// has to drop them, and a `profiles` UPDATE has to rewrite author identity on
// items that are not the profile's own. The re-entrancy guard on refreshNewest
// is what keeps a burst of likes from stampeding the RPC.

import { describe, it, expect, beforeEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useProfileActivity } from '~/composables/account/useProfileActivity'

type Payload = Record<string, unknown>
type ActivityRow = Record<string, unknown>

const PAGE_SIZE = 24

const state = {
  activity: [] as ActivityRow[],
  rpcError: null as { message: string } | null,
  rpcCalls: [] as Array<Record<string, unknown>>,
  channels: [] as string[],
  bindings: [] as Array<{ opts: Record<string, unknown>, cb: (payload: Payload) => void }>,
  subscribeCb: null as ((status: string) => void) | null,
  removals: 0,
  /** Milliseconds each successive RPC waits before resolving. */
  delays: [] as number[]
}

/**
 * The app's own plugins (bots, agent deployments, …) boot in this environment and
 * reach for the SAME mocked client. Recording unconditionally would mix their
 * channels into these assertions, so every recorder is scoped to this surface.
 */
const isOurChannel = (topic: string) => topic.startsWith('profile-activity-')

function reset() {
  state.activity = []
  state.rpcError = null
  state.rpcCalls = []
  state.channels = []
  state.bindings = []
  state.subscribeCb = null
  state.removals = 0
  state.delays = []
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const ourChannels = new WeakSet<object>()

function makeChannel(mine: boolean) {
  const ch: Record<string, unknown> = {
    on: (_event: string, opts: Record<string, unknown>, cb: (payload: Payload) => void) => {
      if (mine) state.bindings.push({ opts, cb })
      return ch
    },
    subscribe: (cb?: (status: string) => void) => {
      if (mine && cb) state.subscribeCb = cb
      return ch
    },
    send: async () => 'ok',
    track: async () => 'ok',
    presenceState: () => ({}),
    unsubscribe: async () => 'ok'
  }
  if (mine) ourChannels.add(ch)
  return ch
}

/** Chainable no-op for the tables the app's plugins read. */
function stubChain() {
  const links: Record<string, unknown> = {
    eq: () => links,
    in: () => links,
    order: () => links,
    limit: () => links,
    maybeSingle: async () => ({ data: null, error: null }),
    single: async () => ({ data: null, error: null }),
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: [], error: null }).then(...args)
  }
  return links
}

const client = {
  from: () => ({ select: () => stubChain() }),
  // Params are declared, not `...args`, so `state.rpcCalls` entries stay typed
  // and indexable in the assertions below.
  rpc: async (fn: string, args: Record<string, unknown>) => {
    if (fn !== 'profile_activity') return { data: [], error: null }
    state.rpcCalls.push(args)
    const wait = state.delays.shift() ?? 0
    if (wait) await sleep(wait)
    if (state.rpcError) return { data: null, error: state.rpcError }
    const before = args.p_before as string | null
    const type = args.p_type as string | null
    const rows = state.activity
      .filter((row) => !type || row.activity_type === type)
      .filter((row) => !before || Date.parse(row.activity_at as string) < Date.parse(before))
      .sort((a, b) => Date.parse(b.activity_at as string) - Date.parse(a.activity_at as string))
      .slice(0, (args.p_limit as number) ?? PAGE_SIZE)
    return { data: rows, error: null }
  },
  channel: (topic: string) => {
    const mine = isOurChannel(topic)
    if (mine) state.channels.push(topic)
    return makeChannel(mine)
  },
  removeChannel: (channel: unknown) => {
    if (ourChannels.has(channel as object)) state.removals++
    return Promise.resolve('ok')
  }
}

mockNuxtImport('useSupabaseClient', () => () => client)

let rowSeq = 0

function activityRow(over: ActivityRow = {}): ActivityRow {
  const n = ++rowSeq
  return {
    activity_id: `act-${n}`,
    activity_type: 'post',
    activity_at: `2026-07-${String(n).padStart(2, '0')}T00:00:00.000Z`,
    comment_body: null,
    post_id: `post-${n}`,
    post_body: `body ${n}`,
    post_kind: 'text',
    post_artifact: null,
    post_visibility: 'public',
    post_created_at: '2026-07-01T00:00:00.000Z',
    like_count: 0,
    comment_count: 0,
    is_own_post: true,
    author_id: 'p1',
    author_username: 'ada',
    author_display_name: 'Ada',
    author_avatar_url: null,
    author_country_code: null,
    author_accent_color: null,
    author_profile_theme: null,
    media: [],
    ...over
  }
}

/** `n` rows, newest last in the array but with strictly decreasing timestamps. */
function page(n: number, over: (i: number) => ActivityRow = () => ({})): ActivityRow[] {
  return Array.from({ length: n }, (_, i) => activityRow({
    activity_id: `a${i}`,
    post_id: `post-${i}`,
    // i=0 newest.
    activity_at: new Date(Date.UTC(2026, 6, 30, 0, 0, 0) - i * 60_000).toISOString(),
    ...over(i)
  }))
}

/** Index of the binding for a table (bindings are registered in source order). */
function bindingFor(table: string, event?: string) {
  const found = state.bindings.find((b) => b.opts.table === table && (!event || b.opts.event === event))
  if (!found) throw new Error(`no binding for ${table}`)
  return found
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('useProfileActivity', () => {
  beforeEach(() => {
    reset()
    rowSeq = 0
  })

  it('loadInitial sorts newest-first, forwards the RPC arguments and flags a short page done', async () => {
    state.activity = page(3)
    const activity = useProfileActivity()
    await activity.loadInitial('p1')

    expect(state.rpcCalls[0]).toEqual({ p_profile_id: 'p1', p_before: null, p_limit: PAGE_SIZE, p_type: null })
    expect(activity.items.value.map((it) => it.activity_id)).toEqual(['a0', 'a1', 'a2'])
    expect(activity.items.value[0]!.media).toEqual([])
    expect(activity.done.value).toBe(true)
    expect(activity.loading.value).toBe(false)
    expect(activity.error.value).toBeNull()
  })

  it('paginates on the oldest loaded activity_at and merges without duplicating', async () => {
    state.activity = page(PAGE_SIZE + 5)
    const activity = useProfileActivity()
    await activity.loadInitial('p1')
    expect(activity.items.value).toHaveLength(PAGE_SIZE)
    expect(activity.done.value).toBe(false)

    const cursor = activity.items.value[PAGE_SIZE - 1]!.activity_at
    await activity.loadMore()
    expect(state.rpcCalls[1]!.p_before).toBe(cursor)
    expect(activity.items.value).toHaveLength(PAGE_SIZE + 5)
    expect(new Set(activity.items.value.map((it) => it.activity_id)).size).toBe(PAGE_SIZE + 5)
    expect(activity.done.value).toBe(true)

    // Exhausted: further asks never reach the RPC.
    await activity.loadMore()
    expect(state.rpcCalls).toHaveLength(2)
  })

  it('loadMore is inert before anything is loaded', async () => {
    const activity = useProfileActivity()
    await activity.loadMore()
    expect(state.rpcCalls).toHaveLength(0)
  })

  it('setFilter reloads with the new type and ignores a repeat of the current one', async () => {
    state.activity = [
      ...page(2),
      activityRow({ activity_id: 'c1', activity_type: 'comment', activity_at: '2026-07-31T00:00:00.000Z' })
    ]
    const activity = useProfileActivity()
    await activity.loadInitial('p1')
    expect(activity.items.value).toHaveLength(3)

    await activity.setFilter('comment')
    expect(activity.filter.value).toBe('comment')
    expect(state.rpcCalls.at(-1)!.p_type).toBe('comment')
    expect(activity.items.value.map((it) => it.activity_id)).toEqual(['c1'])

    const seen = state.rpcCalls.length
    await activity.setFilter('comment')
    expect(state.rpcCalls).toHaveLength(seen)
  })

  it('setFilter before any profile is loaded does nothing', async () => {
    const activity = useProfileActivity()
    await activity.setFilter('like')
    expect(state.rpcCalls).toHaveLength(0)
    expect(activity.filter.value).toBeNull()
  })

  it('surfaces an RPC failure through error, with a fallback message', async () => {
    state.rpcError = { message: '  ' }
    const activity = useProfileActivity()
    await activity.loadInitial('p1')
    expect(activity.error.value).toBe('Could not load activity')
    expect(activity.items.value).toEqual([])
    expect(activity.loading.value).toBe(false)

    // A failure while paginating leaves the loaded window intact.
    state.rpcError = null
    state.activity = page(PAGE_SIZE)
    await activity.loadInitial('p1')
    state.rpcError = { message: 'gone' }
    await activity.loadMore()
    expect(activity.error.value).toBe('gone')
    expect(activity.items.value).toHaveLength(PAGE_SIZE)
    expect(activity.loadingMore.value).toBe(false)
  })

  it('subscribes the four tables it needs and tracks the socket state', async () => {
    state.activity = page(1)
    const activity = useProfileActivity()
    await activity.loadInitial('p1')

    expect(state.channels[0]).toMatch(/^profile-activity-\d+$/)
    expect(state.bindings.map((b) => b.opts.table)).toEqual([
      'profile_posts', 'profile_post_likes', 'profile_post_comments', 'profiles'
    ])
    expect(state.bindings[0]!.opts.filter).toBe('profile_id=eq.p1')

    expect(activity.live.value).toBe(false)
    state.subscribeCb!('SUBSCRIBED')
    expect(activity.live.value).toBe(true)
    state.subscribeCb!('TIMED_OUT')
    expect(activity.live.value).toBe(false)

    activity.stopRealtime()
    expect(state.removals).toBe(1)
  })

  it('a post UPDATE patches every item pointing at that post', async () => {
    // The same post appears twice: once as the post itself, once as a like.
    state.activity = [
      activityRow({ activity_id: 'a1', post_id: 'shared', activity_at: '2026-07-10T00:00:00.000Z' }),
      activityRow({ activity_id: 'a2', post_id: 'shared', activity_type: 'like', activity_at: '2026-07-09T00:00:00.000Z' }),
      activityRow({ activity_id: 'a3', post_id: 'other', activity_at: '2026-07-08T00:00:00.000Z' })
    ]
    const activity = useProfileActivity()
    await activity.loadInitial('p1')

    bindingFor('profile_posts').cb({
      eventType: 'UPDATE',
      new: { id: 'shared', like_count: 7, comment_count: 2, body: 'edited' }
    })

    const touched = activity.items.value.filter((it) => it.post_id === 'shared')
    expect(touched.map((it) => it.like_count)).toEqual([7, 7])
    expect(touched.map((it) => it.post_body)).toEqual(['edited', 'edited'])
    expect(activity.items.value.find((it) => it.post_id === 'other')!.like_count).toBe(0)
    // The count bump alone must not cost an RPC round-trip.
    expect(state.rpcCalls).toHaveLength(1)
  })

  it('a post DELETE drops every item for it; an INSERT for an unknown post refreshes', async () => {
    state.activity = page(2)
    const activity = useProfileActivity()
    await activity.loadInitial('p1')

    bindingFor('profile_posts').cb({ eventType: 'DELETE', old: { id: 'post-0' } })
    expect(activity.items.value.map((it) => it.post_id)).toEqual(['post-1'])

    // A DELETE with no id is ignored rather than clearing the window.
    bindingFor('profile_posts').cb({ eventType: 'DELETE', old: {} })
    expect(activity.items.value).toHaveLength(1)

    state.activity = page(3)
    bindingFor('profile_posts').cb({ eventType: 'INSERT', new: { id: 'brand-new' } })
    await flush()
    expect(state.rpcCalls).toHaveLength(2)
    expect(activity.items.value).toHaveLength(3)
  })

  it('a like or comment INSERT pulls the newest page and merges it in', async () => {
    state.activity = page(1)
    const activity = useProfileActivity()
    await activity.loadInitial('p1')

    state.activity = page(2)
    bindingFor('profile_post_likes').cb({ eventType: 'INSERT', new: {} })
    await flush()
    expect(activity.items.value).toHaveLength(2)

    state.activity = page(3)
    bindingFor('profile_post_comments').cb({ eventType: 'INSERT', new: {} })
    await flush()
    expect(activity.items.value).toHaveLength(3)
  })

  it('refreshNewest is re-entrancy guarded so a burst costs one round-trip', async () => {
    state.activity = page(1)
    const activity = useProfileActivity()
    await activity.loadInitial('p1')

    state.delays = [20]
    const all = Promise.all([activity.refreshNewest(), activity.refreshNewest(), activity.refreshNewest()])
    await all
    expect(state.rpcCalls).toHaveLength(2)
  })

  it('refreshNewest swallows a failed refresh and stays usable', async () => {
    state.activity = page(1)
    const activity = useProfileActivity()
    await activity.loadInitial('p1')

    state.rpcError = { message: 'offline' }
    await activity.refreshNewest()
    expect(activity.error.value).toBeNull()
    expect(activity.items.value).toHaveLength(1)

    // The guard was released, so the next refresh still fires.
    state.rpcError = null
    state.activity = page(2)
    await activity.refreshNewest()
    expect(activity.items.value).toHaveLength(2)
  })

  it('a profiles UPDATE rewrites author identity on that author only', async () => {
    state.activity = [
      activityRow({ activity_id: 'mine', author_id: 'p1', activity_at: '2026-07-10T00:00:00.000Z' }),
      activityRow({
        activity_id: 'theirs',
        author_id: 'other',
        author_username: 'bob',
        author_display_name: 'Bob',
        activity_at: '2026-07-09T00:00:00.000Z'
      })
    ]
    const activity = useProfileActivity()
    await activity.loadInitial('p1')

    bindingFor('profiles').cb({
      eventType: 'UPDATE',
      new: { id: 'other', display_name: 'Robert', avatar_url: 'https://cdn.test/b.png', accent_color: '#f00' }
    })

    const theirs = activity.items.value.find((it) => it.activity_id === 'theirs')!
    expect(theirs.author_display_name).toBe('Robert')
    expect(theirs.author_avatar_url).toBe('https://cdn.test/b.png')
    expect(theirs.author_accent_color).toBe('#f00')
    // Untouched keys keep their loaded value...
    expect(theirs.author_username).toBe('bob')
    // ...and the other author is not rewritten.
    expect(activity.items.value.find((it) => it.activity_id === 'mine')!.author_display_name).toBe('Ada')
  })

  it('restarting for another profile replaces the channel rather than stacking one', async () => {
    state.activity = page(1)
    const activity = useProfileActivity()
    await activity.loadInitial('p1')
    await activity.loadInitial('p2')
    expect(state.removals).toBe(1)
    expect(state.channels).toHaveLength(2)
    expect(state.bindings.filter((b) => b.opts.filter === 'profile_id=eq.p2')).toHaveLength(3)

    activity.stopRealtime()
    activity.stopRealtime()
    expect(state.removals).toBe(2)
  })
})
