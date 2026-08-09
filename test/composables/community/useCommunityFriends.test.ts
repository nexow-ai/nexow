// @vitest-environment node
//
// useCommunityFriends: the social graph behind Community → Friends.
//
// The invariant the source spells out is that friends are DERIVED — a mutual
// follow, maintained by DB triggers — so the client must express every mutation
// as a profile_follows / profile_blocks write and then reconcile its own lists to
// match what the trigger will have done. Get that wrong and the UI shows a
// friend that no longer exists (or drops one that does). These cases pin each
// mutation's write AND its local reconciliation, the "who may I DM" rule that
// mirrors public.can_dm, the signed-out guards, and the realtime bindings that
// keep the lists live.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref, type Ref } from 'vue'
import { canDm, type RelationPerson } from '~/composables/community/useCommunityFriends'

type Row = Record<string, unknown>

interface Write {
  table: string
  op: 'insert' | 'delete'
  payload: Row
}

interface Binding {
  event: string
  config: { event?: string, table?: string, filter?: string }
  handler: (payload: { new: Row }) => void
}

const tables: Record<string, Row[]> = {}
const state = {
  writes: [] as Write[],
  writeError: null as { message: string } | null,
  selects: {} as Record<string, number>,
  bindings: [] as Binding[],
  channels: [] as string[],
  removed: [] as unknown[]
}

function matches(row: Row, filters: Record<string, unknown>): boolean {
  for (const [column, value] of Object.entries(filters)) {
    if (column === '__or') {
      // PostgREST `or=(a.eq.x,b.eq.y)` as the composable spells it.
      const ok = String(value).split(',').some((clause) => {
        const [col, op, val] = clause.split('.')
        return op === 'eq' && row[col!] === val
      })
      if (!ok) return false
      continue
    }
    if (Array.isArray(value)) {
      if (!value.includes(row[column])) return false
    } else if (row[column] !== value) return false
  }
  return true
}

function selectChain(table: string) {
  state.selects[table] = (state.selects[table] ?? 0) + 1
  const filters: Record<string, unknown> = {}
  let sort: { column: string, ascending: boolean } | null = null
  const chain: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { filters[column] = value; return chain },
    in: (column: string, value: unknown) => { filters[column] = value; return chain },
    is: (column: string, value: unknown) => { filters[column] = value; return chain },
    or: (expr: string) => { filters.__or = expr; return chain },
    order: (column: string, opts?: { ascending?: boolean }) => {
      sort = { column, ascending: opts?.ascending ?? true }
      return chain
    },
    then: (...args: Parameters<Promise<unknown>['then']>) => {
      let rows = (tables[table] ?? []).filter((row) => matches(row, filters))
      if (sort) {
        const { column, ascending } = sort
        rows = [...rows].sort((a, b) =>
          (ascending ? 1 : -1) * String(a[column]).localeCompare(String(b[column])))
      }
      return Promise.resolve({ data: rows, error: null }).then(...args)
    }
  }
  return chain
}

function deleteChain(table: string) {
  const filters: Record<string, unknown> = {}
  const chain: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { filters[column] = value; return chain },
    then: (...args: Parameters<Promise<unknown>['then']>) => {
      if (!state.writeError) {
        state.writes.push({ table, op: 'delete', payload: { ...filters } })
        tables[table] = (tables[table] ?? []).filter((row) => !matches(row, filters))
      }
      return Promise.resolve({ error: state.writeError }).then(...args)
    }
  }
  return chain
}

const client = {
  from: vi.fn((table: string) => ({
    select: (_columns?: string) => selectChain(table),
    insert: (row: Row) => {
      if (!state.writeError) {
        state.writes.push({ table, op: 'insert', payload: row })
        ;(tables[table] ??= []).push({ created_at: '2026-07-31T00:00:00Z', ...row })
      }
      return Promise.resolve({ error: state.writeError })
    },
    delete: () => deleteChain(table)
  })),
  channel: vi.fn((name: string) => {
    state.channels.push(name)
    const ch: Record<string, unknown> = {
      name,
      on: (event: string, config: Binding['config'], handler: Binding['handler']) => {
        state.bindings.push({ event, config, handler })
        return ch
      },
      subscribe: () => ch
    }
    return ch
  }),
  removeChannel: vi.fn((ch: unknown) => { state.removed.push(ch) })
}

vi.mock(
  '../../../node_modules/@nuxtjs/supabase/dist/runtime/composables/useSupabaseClient',
  () => ({ useSupabaseClient: () => client })
)

const userId: Ref<string | null> = ref('viewer-1')
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ userId })
}))

async function friendsStore() {
  const { useCommunityFriends } = await import('~/composables/community/useCommunityFriends')
  return useCommunityFriends()
}

function profile(id: string, username: string): Row {
  return { id, username, display_name: username.toUpperCase(), avatar_url: null }
}

function person(over: Partial<RelationPerson> = {}): RelationPerson {
  return {
    id: 'u1',
    username: 'ada',
    display_name: 'ADA',
    avatar_url: null,
    followedByViewer: false,
    followsViewer: false,
    ...over
  }
}

describe('useCommunityFriends', () => {
  beforeEach(async () => {
    for (const key of Object.keys(tables)) delete tables[key]
    tables.profiles = [profile('u1', 'ada'), profile('u2', 'bob'), profile('u3', 'cy')]
    tables.profile_follows = []
    tables.profile_friends = []
    tables.profile_blocks = []
    tables.dm_messages = []
    state.writes = []
    state.writeError = null
    state.selects = {}
    state.bindings = []
    state.channels = []
    state.removed = []
    vi.clearAllMocks()
    userId.value = 'viewer-1'

    // Module singleton: start every case from empty lists.
    const store = await friendsStore()
    store.friends.value = []
    store.followers.value = []
    store.following.value = []
    store.blocked.value = []
    store.unreadByPeer.value = {}
    store.friendsLoaded.value = false
    store.stopRealtime()
    state.removed = []
  })

  it('canDm mirrors the server rule: you may DM whoever follows YOU', () => {
    expect(canDm(person({ followsViewer: true, followedByViewer: false }))).toBe(true)
    // Someone you follow one-way cannot be messaged until they follow back.
    expect(canDm(person({ followsViewer: false, followedByViewer: true }))).toBe(false)
  })

  it('loadFriends takes the OTHER side of each pair, newest first, with both follow flags', async () => {
    tables.profile_friends = [
      { profile_a: 'viewer-1', profile_b: 'u1', created_at: '2026-07-01T00:00:00Z' },
      { profile_a: 'u2', profile_b: 'viewer-1', created_at: '2026-07-05T00:00:00Z' }
    ]
    tables.profile_follows = [
      { follower_id: 'viewer-1', following_id: 'u1' },
      { follower_id: 'u1', following_id: 'viewer-1' },
      { follower_id: 'viewer-1', following_id: 'u2' },
      { follower_id: 'u2', following_id: 'viewer-1' }
    ]
    const store = await friendsStore()

    await store.loadFriends()

    expect(store.friends.value.map((p) => p.id)).toEqual(['u2', 'u1'])
    expect(store.friends.value.every((p) => p.followedByViewer && p.followsViewer)).toBe(true)
    expect(store.friends.value[0]!.username).toBe('bob')
  })

  it('drops ids with no readable profile rather than rendering a blank row', async () => {
    tables.profile_friends = [
      { profile_a: 'viewer-1', profile_b: 'ghost', created_at: '2026-07-01T00:00:00Z' },
      { profile_a: 'viewer-1', profile_b: 'u1', created_at: '2026-07-02T00:00:00Z' }
    ]
    const store = await friendsStore()

    await store.loadFriends()

    expect(store.friends.value.map((p) => p.id)).toEqual(['u1'])
  })

  it('ensureFriendsLoaded hydrates once and coalesces concurrent callers', async () => {
    tables.profile_friends = [
      { profile_a: 'viewer-1', profile_b: 'u1', created_at: '2026-07-01T00:00:00Z' }
    ]
    tables.profile_follows = [
      { follower_id: 'viewer-1', following_id: 'u1' },
      { follower_id: 'u1', following_id: 'viewer-1' }
    ]
    const store = await friendsStore()

    await Promise.all([store.ensureFriendsLoaded(), store.ensureFriendsLoaded()])
    expect(store.friends.value.map((p) => p.id)).toEqual(['u1'])
    expect(store.friendsLoaded.value).toBe(true)
    const selectsAfterFirst = state.selects.profile_friends ?? 0

    await store.ensureFriendsLoaded()
    expect(state.selects.profile_friends).toBe(selectsAfterFirst)
  })

  it('resolves the two follow directions independently for followers and following', async () => {
    tables.profile_follows = [
      { follower_id: 'u1', following_id: 'viewer-1', created_at: '2026-07-01T00:00:00Z' },
      { follower_id: 'viewer-1', following_id: 'u2', created_at: '2026-07-02T00:00:00Z' }
    ]
    const store = await friendsStore()

    await store.loadFollowers()
    await store.loadFollowing()

    expect(store.followers.value).toHaveLength(1)
    expect(store.followers.value[0]).toMatchObject({ id: 'u1', followsViewer: true, followedByViewer: false })
    expect(store.following.value).toHaveLength(1)
    expect(store.following.value[0]).toMatchObject({ id: 'u2', followedByViewer: true, followsViewer: false })
  })

  it('loadBlocked lists the people the viewer blocked', async () => {
    tables.profile_blocks = [{ blocker_id: 'viewer-1', blocked_id: 'u3', created_at: '2026-07-01T00:00:00Z' }]
    const store = await friendsStore()

    await store.loadBlocked()

    expect(store.blocked.value.map((p) => p.id)).toEqual(['u3'])
  })

  it('counts unread DMs per sender, sums them for the tab badge, and clears one peer locally', async () => {
    tables.dm_messages = [
      { sender_id: 'u1', recipient_id: 'viewer-1', read_at: null },
      { sender_id: 'u1', recipient_id: 'viewer-1', read_at: null },
      { sender_id: 'u2', recipient_id: 'viewer-1', read_at: null },
      // Already read, and a message the viewer sent — neither is a badge.
      { sender_id: 'u3', recipient_id: 'viewer-1', read_at: '2026-07-01T00:00:00Z' },
      { sender_id: 'viewer-1', recipient_id: 'u1', read_at: null }
    ]
    const store = await friendsStore()

    await store.loadUnread()

    expect(store.unreadByPeer.value).toEqual({ u1: 2, u2: 1 })
    expect(store.totalUnread.value).toBe(3)

    store.markPeerRead('u1')
    expect(store.unreadByPeer.value).toEqual({ u2: 1 })
    expect(store.totalUnread.value).toBe(1)

    // Clearing a peer with no badge is a no-op, not a spurious write.
    const before = store.unreadByPeer.value
    store.markPeerRead('u9')
    expect(store.unreadByPeer.value).toBe(before)
  })

  it('signed out, every load empties its list instead of querying', async () => {
    const store = await friendsStore()
    store.friends.value = [person()]
    store.followers.value = [person()]
    store.following.value = [person()]
    store.blocked.value = [person()]
    store.unreadByPeer.value = { u1: 3 }
    userId.value = null

    await store.loadFriends()
    await store.loadFollowers()
    await store.loadFollowing()
    await store.loadBlocked()
    await store.loadUnread()
    await store.loadAll()

    expect(store.friends.value).toEqual([])
    expect(store.followers.value).toEqual([])
    expect(store.following.value).toEqual([])
    expect(store.blocked.value).toEqual([])
    expect(store.unreadByPeer.value).toEqual({})
    expect(state.selects).toEqual({})
  })

  it('loadAll fans out across every list and toggles the loading flag', async () => {
    tables.profile_follows = [{ follower_id: 'u1', following_id: 'viewer-1', created_at: '2026-07-01T00:00:00Z' }]
    const store = await friendsStore()

    const pending = store.loadAll()
    expect(store.loading.value).toBe(true)
    await pending

    expect(store.loading.value).toBe(false)
    expect(store.followers.value.map((p) => p.id)).toEqual(['u1'])
    for (const table of ['profile_friends', 'profile_follows', 'profile_blocks', 'dm_messages']) {
      expect(state.selects[table]).toBeGreaterThan(0)
    }
  })

  it('followBack writes the follow and refreshes friends only when it completes a mutual pair', async () => {
    const store = await friendsStore()
    // The DB trigger would create this the moment the second follow lands.
    tables.profile_friends = [{ profile_a: 'viewer-1', profile_b: 'u1', created_at: '2026-07-01T00:00:00Z' }]
    const mutual = person({ id: 'u1', followsViewer: true })

    expect(await store.followBack(mutual)).toEqual({})
    expect(state.writes).toEqual([
      { table: 'profile_follows', op: 'insert', payload: { follower_id: 'viewer-1', following_id: 'u1' } }
    ])
    expect(mutual.followedByViewer).toBe(true)
    expect(store.friends.value.map((p) => p.id)).toEqual(['u1'])

    // A one-way follow cannot have created a friend, so no refetch.
    const selectsBefore = state.selects.profile_friends
    const oneWay = person({ id: 'u2', followsViewer: false })
    await store.followBack(oneWay)
    expect(oneWay.followedByViewer).toBe(true)
    expect(state.selects.profile_friends).toBe(selectsBefore)
  })

  it('unfollow (aka removeFriend) drops the person from friends AND following, but not followers', async () => {
    const store = await friendsStore()
    const ada = person({ id: 'u1', followedByViewer: true, followsViewer: true })
    store.friends.value = [ada, person({ id: 'u2', username: 'bob' })]
    store.following.value = [ada]
    store.followers.value = [ada]

    expect(await store.removeFriend(ada)).toEqual({})

    expect(state.writes).toEqual([
      { table: 'profile_follows', op: 'delete', payload: { follower_id: 'viewer-1', following_id: 'u1' } }
    ])
    expect(store.friends.value.map((p) => p.id)).toEqual(['u2'])
    expect(store.following.value).toEqual([])
    // They keep following the viewer until they unfollow too — the rule the
    // source calls out explicitly.
    expect(store.followers.value.map((p) => p.id)).toEqual(['u1'])
  })

  it('block clears every relation list and surfaces the person under Blocked with both flags reset', async () => {
    const store = await friendsStore()
    const ada = person({ id: 'u1', followedByViewer: true, followsViewer: true })
    store.friends.value = [ada]
    store.followers.value = [ada]
    store.following.value = [ada]
    store.blocked.value = [person({ id: 'u3', username: 'cy' })]

    expect(await store.block(ada)).toEqual({})

    expect(state.writes).toEqual([
      { table: 'profile_blocks', op: 'insert', payload: { blocker_id: 'viewer-1', blocked_id: 'u1' } }
    ])
    expect(store.friends.value).toEqual([])
    expect(store.followers.value).toEqual([])
    expect(store.following.value).toEqual([])
    expect(store.blocked.value.map((p) => p.id)).toEqual(['u1', 'u3'])
    expect(store.blocked.value[0]).toMatchObject({ followedByViewer: false, followsViewer: false })
  })

  it('blocking someone already blocked does not duplicate the row', async () => {
    const store = await friendsStore()
    const ada = person({ id: 'u1' })
    store.blocked.value = [ada]

    await store.block(ada)

    expect(store.blocked.value.map((p) => p.id)).toEqual(['u1'])
  })

  it('unblock removes the row and the local entry', async () => {
    const store = await friendsStore()
    const ada = person({ id: 'u1' })
    store.blocked.value = [ada, person({ id: 'u3' })]

    expect(await store.unblock(ada)).toEqual({})

    expect(state.writes).toEqual([
      { table: 'profile_blocks', op: 'delete', payload: { blocker_id: 'viewer-1', blocked_id: 'u1' } }
    ])
    expect(store.blocked.value.map((p) => p.id)).toEqual(['u3'])
  })

  it('every mutation refuses to run signed out, and reports a rejected write as failed', async () => {
    const store = await friendsStore()
    const ada = person({ id: 'u1' })
    userId.value = null

    expect(await store.followBack(ada)).toEqual({ error: 'notSignedIn' })
    expect(await store.unfollow(ada)).toEqual({ error: 'notSignedIn' })
    expect(await store.block(ada)).toEqual({ error: 'notSignedIn' })
    expect(await store.unblock(ada)).toEqual({ error: 'notSignedIn' })
    expect(state.writes).toEqual([])

    userId.value = 'viewer-1'
    state.writeError = { message: 'denied' }
    store.friends.value = [ada]
    store.blocked.value = [ada]

    expect(await store.followBack(ada)).toEqual({ error: 'failed' })
    expect(ada.followedByViewer).toBe(false)
    expect(await store.unfollow(ada)).toEqual({ error: 'failed' })
    expect(await store.block(ada)).toEqual({ error: 'failed' })
    expect(await store.unblock(ada)).toEqual({ error: 'failed' })
    // A failed mutation must not have optimistically reshaped the lists.
    expect(store.friends.value.map((p) => p.id)).toEqual(['u1'])
    expect(store.blocked.value.map((p) => p.id)).toEqual(['u1'])
  })

  it('startRealtime binds the four viewer-scoped filters', async () => {
    const store = await friendsStore()

    store.startRealtime()

    expect(state.bindings.map((b) => ({ table: b.config.table, filter: b.config.filter, event: b.config.event })))
      .toEqual([
        { table: 'profile_follows', filter: 'following_id=eq.viewer-1', event: '*' },
        { table: 'profile_follows', filter: 'follower_id=eq.viewer-1', event: '*' },
        { table: 'profile_blocks', filter: 'blocker_id=eq.viewer-1', event: '*' },
        { table: 'dm_messages', filter: 'recipient_id=eq.viewer-1', event: 'INSERT' }
      ])
    expect(state.bindings.every((b) => b.event === 'postgres_changes')).toBe(true)
  })

  it('an incoming DM bumps that sender\'s badge without a refetch', async () => {
    const store = await friendsStore()
    store.startRealtime()
    const dmBinding = state.bindings.at(-1)!

    dmBinding.handler({ new: { sender_id: 'u1' } })
    dmBinding.handler({ new: { sender_id: 'u1' } })
    dmBinding.handler({ new: { sender_id: 'u2' } })
    // A malformed payload must not create an `undefined` badge key.
    dmBinding.handler({ new: {} })

    expect(store.unreadByPeer.value).toEqual({ u1: 2, u2: 1 })
    expect(state.selects.dm_messages).toBeUndefined()
  })

  it('a follow change reloads the lists it can have shifted', async () => {
    const store = await friendsStore()
    store.startRealtime()
    tables.profile_follows = [{ follower_id: 'u1', following_id: 'viewer-1', created_at: '2026-07-01T00:00:00Z' }]
    tables.profile_friends = [{ profile_a: 'viewer-1', profile_b: 'u1', created_at: '2026-07-01T00:00:00Z' }]

    state.bindings[0]!.handler({ new: {} })
    await vi.waitFor(() => expect(store.followers.value.map((p) => p.id)).toEqual(['u1']))
    await vi.waitFor(() => expect(store.friends.value.map((p) => p.id)).toEqual(['u1']))

    // The viewer's own follows changed → following (and maybe friends) shift.
    store.following.value = []
    tables.profile_follows.push({ follower_id: 'viewer-1', following_id: 'u2', created_at: '2026-07-02T00:00:00Z' })
    state.bindings[1]!.handler({ new: {} })
    await vi.waitFor(() => expect(store.following.value.map((p) => p.id)).toEqual(['u2']))

    tables.profile_blocks = [{ blocker_id: 'viewer-1', blocked_id: 'u3', created_at: '2026-07-01T00:00:00Z' }]
    state.bindings[2]!.handler({ new: {} })
    await vi.waitFor(() => expect(store.blocked.value.map((p) => p.id)).toEqual(['u3']))
  })

  it('restarting drops the previous channel, and stopRealtime removes the live one', async () => {
    const store = await friendsStore()

    store.startRealtime()
    const first = state.channels[0]
    store.startRealtime()

    expect(state.removed).toHaveLength(1)
    expect((state.removed[0] as { name: string }).name).toBe(first)
    expect(state.channels).toHaveLength(2)

    store.stopRealtime()
    expect(state.removed).toHaveLength(2)
    // Already stopped: nothing more to remove.
    store.stopRealtime()
    expect(state.removed).toHaveLength(2)
  })

  it('startRealtime does nothing while signed out', async () => {
    const store = await friendsStore()
    userId.value = null

    store.startRealtime()

    expect(state.channels).toEqual([])
  })
})
