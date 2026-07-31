// useProfileFollow: the Follow / Message / Block controls on a public profile.
//
// Two things here are easy to get wrong and hard to notice. First, the optimistic
// follow toggle also moves the SSR follower count — a failed write has to put BOTH
// back, or the hero shows a number nobody can explain until a reload. Second,
// `canDm` is a server rule (can_dm), not a local one: the Message button unlocks
// only when the OTHER side follows the viewer, so the composable subscribes to
// both directions of the edge and re-asks the server rather than inferring. The
// self / signed-out gates matter too — those paths must write nothing at all.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { nextTick, ref, type Ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useProfileFollow } from '~/composables/account/useProfileFollow'

type Payload = Record<string, unknown>
type WriteError = { message: string, code?: string }

const authState = {
  userId: ref<string | null>('viewer-1'),
  isAuthenticated: ref(true),
  profile: ref<Record<string, unknown> | null>(null)
}

const state = {
  follows: [] as Array<{ follower_id: string, following_id: string }>,
  canDm: false as boolean | null,
  writeError: null as WriteError | null,
  writes: [] as Array<{ table: string, op: 'insert' | 'delete', values?: unknown }>,
  rpcCalls: [] as Array<{ fn: string, args: Record<string, unknown> }>,
  channels: [] as string[],
  bindings: [] as Array<{ opts: Record<string, unknown>, cb: (payload: Payload) => void }>,
  subscribeCb: null as ((status: string) => void) | null,
  removals: 0
}

/**
 * The app's own plugins (bots, agent deployments, …) boot in this environment,
 * see the mocked signed-in `useAuth`, and open THEIR channels through the SAME
 * mocked client. Recording unconditionally put "bots:viewer-1" in these
 * assertions, so every recorder is scoped to this surface.
 */
const OUR_TABLES = ['profile_follows', 'profile_blocks']
const isOurChannel = (topic: string) => topic.startsWith('profile-follow:')

function reset() {
  authState.userId.value = 'viewer-1'
  authState.isAuthenticated.value = true
  state.follows = []
  state.canDm = false
  state.writeError = null
  state.writes = []
  state.rpcCalls = []
  state.channels = []
  state.bindings = []
  state.subscribeCb = null
  state.removals = 0
}

/** Chainable no-op for any table this file does not model. */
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

function selectChain() {
  const eqs: Array<[string, unknown]> = []
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { eqs.push([column, value]); return links },
    maybeSingle: async () => ({
      data: state.follows.find((row) =>
        eqs.every(([column, value]) => (row as Record<string, unknown>)[column] === value)
      ) ?? null,
      error: null
    })
  }
  return links
}

function insertChain(table: string, values: Record<string, unknown>) {
  state.writes.push({ table, op: 'insert', values })
  const err = state.writeError
  if (!err && table === 'profile_follows') {
    state.follows.push({
      follower_id: values.follower_id as string,
      following_id: values.following_id as string
    })
  }
  return Promise.resolve({ error: err })
}

function deleteChain(table: string) {
  state.writes.push({ table, op: 'delete' })
  const eqs: Array<[string, unknown]> = []
  const err = state.writeError
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { eqs.push([column, value]); return links },
    then: (...args: Parameters<Promise<unknown>['then']>) => {
      if (!err) {
        state.follows = state.follows.filter((row) =>
          !eqs.every(([column, value]) => (row as Record<string, unknown>)[column] === value)
        )
      }
      return Promise.resolve({ error: err }).then(...args)
    }
  }
  return links
}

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

const client = {
  from: (table: string) => OUR_TABLES.includes(table)
    ? {
        select: () => selectChain(),
        insert: (values: Record<string, unknown>) => insertChain(table, values),
        delete: () => deleteChain(table)
      }
    : {
        select: () => stubChain(),
        insert: () => stubChain(),
        delete: () => stubChain()
      },
  rpc: async (fn: string, args: Record<string, unknown>) => {
    if (fn !== 'can_dm') return { data: null, error: null }
    state.rpcCalls.push({ fn, args })
    return { data: state.canDm, error: null }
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
mockNuxtImport('useAuth', () => () => authState)

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function bindingFor(filter: string) {
  const found = state.bindings.find((b) => b.opts.filter === filter)
  if (!found) throw new Error(`no binding filtered on ${filter}`)
  return found
}

/**
 * Every instance keeps a watcher on the SHARED auth ref for the life of the
 * module (there is no component to unmount it). Left alive, a previous test's
 * instance re-subscribes the moment the next test's setup touches userId — and
 * its channel lands in the assertions of a test that never created it. Nulling
 * the profile id is the composable's own teardown path, so track every id ref
 * handed out and retire it after each case.
 */
const targets: Array<Ref<string | null>> = []
function target(id: string | null): Ref<string | null> {
  const r = ref<string | null>(id)
  targets.push(r)
  return r
}

describe('useProfileFollow', () => {
  beforeEach(() => {
    reset()
  })

  afterEach(async () => {
    for (const r of targets) r.value = null
    targets.length = 0
    await nextTick()
    await flush()
  })

  it('loads the follow edge and the server can_dm answer', async () => {
    state.follows = [{ follower_id: 'viewer-1', following_id: 'target-1' }]
    state.canDm = true

    const follow = useProfileFollow(target('target-1'), ref(10))
    await flush()

    expect(follow.following.value).toBe(true)
    expect(follow.canDm.value).toBe(true)
    expect(follow.isSelf.value).toBe(false)
    expect(state.rpcCalls[0]).toEqual({
      fn: 'can_dm', args: { p_sender: 'viewer-1', p_recipient: 'target-1' }
    })
  })

  it('canDm stays false when the RPC answers anything but true', async () => {
    // A null from the RPC (no rule satisfied / RLS declined) must not read as
    // "allowed" — the Message button is a permission, not a default.
    state.canDm = null
    const follow = useProfileFollow(target('target-1'), ref(0))
    await flush()
    expect(follow.canDm.value).toBe(false)
  })

  it('a signed-out viewer reads nothing, subscribes to nothing and can write nothing', async () => {
    authState.userId.value = null
    authState.isAuthenticated.value = false
    const count = ref(5)
    const follow = useProfileFollow(target('target-1'), count)
    await flush()

    expect(follow.following.value).toBe(false)
    expect(follow.canDm.value).toBe(false)
    expect(state.channels).toEqual([])
    expect(state.rpcCalls).toEqual([])
    expect((await follow.toggleFollow()).error).toBe('notSignedIn')
    expect((await follow.blockProfile()).error).toBe('notSignedIn')
    expect(state.writes).toEqual([])
    expect(count.value).toBe(5)
  })

  it('viewing your own profile is inert: isSelf, no channel, no writes', async () => {
    const count = ref(3)
    const follow = useProfileFollow(target('viewer-1'), count)
    await flush()

    expect(follow.isSelf.value).toBe(true)
    expect(state.channels).toEqual([])
    expect(await follow.toggleFollow()).toEqual({})
    expect(await follow.blockProfile()).toEqual({})
    expect(state.writes).toEqual([])
    expect(count.value).toBe(3)
  })

  it('toggleFollow moves the count with the flip and re-checks can_dm afterwards', async () => {
    const count = ref(10)
    const follow = useProfileFollow(target('target-1'), count)
    await flush()

    state.canDm = true
    expect(await follow.toggleFollow()).toEqual({})
    expect(follow.following.value).toBe(true)
    expect(count.value).toBe(11)
    expect(state.writes).toEqual([
      { table: 'profile_follows', op: 'insert', values: { follower_id: 'viewer-1', following_id: 'target-1' } }
    ])
    // A mutual follow may have just unlocked Message.
    await flush()
    expect(follow.canDm.value).toBe(true)
    expect(follow.pending.value).toBe(false)

    expect(await follow.toggleFollow()).toEqual({})
    expect(follow.following.value).toBe(false)
    expect(count.value).toBe(10)
    expect(state.writes[1]).toMatchObject({ table: 'profile_follows', op: 'delete' })
    expect(state.follows).toEqual([])
  })

  it('a failed write puts both the flag and the count back', async () => {
    const count = ref(4)
    const follow = useProfileFollow(target('target-1'), count)
    await flush()

    state.writeError = { message: 'rls' }
    expect((await follow.toggleFollow()).error).toBe('failed')
    expect(follow.following.value).toBe(false)
    expect(count.value).toBe(4)
    expect(follow.pending.value).toBe(false)
  })

  it('unfollowing never drives the count below zero', async () => {
    state.follows = [{ follower_id: 'viewer-1', following_id: 'target-1' }]
    const count = ref(0)
    const follow = useProfileFollow(target('target-1'), count)
    await flush()
    expect(follow.following.value).toBe(true)

    await follow.toggleFollow()
    expect(follow.following.value).toBe(false)
    expect(count.value).toBe(0)
  })

  it('a second toggle while one is in flight is dropped', async () => {
    const count = ref(2)
    const follow = useProfileFollow(target('target-1'), count)
    await flush()

    // Double-clicking Follow must not double the count or write twice.
    const [first, second] = await Promise.all([follow.toggleFollow(), follow.toggleFollow()])
    expect(first).toEqual({})
    expect(second).toEqual({})
    expect(count.value).toBe(3)
    expect(state.writes.filter((w) => w.table === 'profile_follows')).toHaveLength(1)
  })

  it('watches both directions of the edge and ignores rows about other people', async () => {
    const follow = useProfileFollow(target('target-1'), ref(0))
    await flush()

    expect(state.channels[0]).toMatch(/^profile-follow:viewer-1:target-1:\d+$/)
    expect(state.bindings.map((b) => b.opts.table)).toEqual(['profile_follows', 'profile_follows'])
    const theirs = bindingFor('follower_id=eq.target-1')
    const mine = bindingFor('follower_id=eq.viewer-1')

    // Someone else's edge — must not cost a re-read.
    state.rpcCalls = []
    theirs.cb({ eventType: 'INSERT', new: { following_id: 'someone-else' } })
    mine.cb({ eventType: 'INSERT', new: { following_id: 'someone-else' } })
    await flush()
    expect(state.rpcCalls).toEqual([])

    // They followed the viewer → Message unlocks without a reload.
    state.canDm = true
    theirs.cb({ eventType: 'INSERT', new: { following_id: 'viewer-1' } })
    await flush()
    expect(follow.canDm.value).toBe(true)

    // The viewer's own edge changed in another tab.
    state.follows = [{ follower_id: 'viewer-1', following_id: 'target-1' }]
    mine.cb({ eventType: 'INSERT', new: null, old: { following_id: 'target-1' } })
    await flush()
    expect(follow.following.value).toBe(true)
  })

  it('re-reads on every (re)subscribe, because realtime replays nothing', async () => {
    const follow = useProfileFollow(target('target-1'), ref(0))
    await flush()
    state.rpcCalls = []

    state.canDm = true
    state.subscribeCb!('SUBSCRIBED')
    await flush()
    expect(state.rpcCalls).toHaveLength(1)
    expect(follow.canDm.value).toBe(true)
  })

  it('rebinds when the viewed profile changes and drops the channel when it clears', async () => {
    const viewed = target('target-1')
    useProfileFollow(viewed, ref(0))
    await flush()
    expect(state.channels).toHaveLength(1)

    viewed.value = 'target-2'
    await nextTick()
    await flush()
    expect(state.removals).toBe(1)
    expect(state.channels[1]).toMatch(/^profile-follow:viewer-1:target-2:\d+$/)
    expect(bindingFor('follower_id=eq.target-2')).toBeTruthy()

    viewed.value = null
    await nextTick()
    await flush()
    expect(state.removals).toBe(2)
    expect(state.channels).toHaveLength(2)
  })

  it('blockProfile clears both flags, tolerates a duplicate and reports anything else', async () => {
    state.follows = [{ follower_id: 'viewer-1', following_id: 'target-1' }]
    state.canDm = true
    const follow = useProfileFollow(target('target-1'), ref(1))
    await flush()
    expect(follow.following.value).toBe(true)

    expect(await follow.blockProfile()).toEqual({})
    expect(state.writes.at(-1)).toEqual({
      table: 'profile_blocks', op: 'insert', values: { blocker_id: 'viewer-1', blocked_id: 'target-1' }
    })
    expect(follow.following.value).toBe(false)
    expect(follow.canDm.value).toBe(false)

    // Blocking twice is not an error the UI should ever show.
    state.writeError = { message: 'duplicate key', code: '23505' }
    expect(await follow.blockProfile()).toEqual({})

    state.writeError = { message: 'boom', code: '42501' }
    expect((await follow.blockProfile()).error).toBe('failed')
  })
})
