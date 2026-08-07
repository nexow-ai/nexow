// @vitest-environment node
//
// useCommunityPeople: people discovery behind the Community search popover.
//
// Three behaviours make this feel instant and stay correct, and all three are
// easy to break silently:
//   * the query is SANITIZED before it reaches PostgREST — a stray `%` or `(`
//     in a handle search would otherwise change the ILIKE's meaning;
//   * already-loaded graph lists are searched LOCALLY and rendered while the RPC
//     is still in flight, then merged (remote wins on id, capped at the limit);
//   * ranking is self → friend → follower → following → public, then
//     exact-before-prefix-before-substring, then alphabetical.
// Plus the sequence guard: a slow first search must never overwrite a newer
// one's results. The real useCommunityFriends store backs the local half, so
// these tests seed IT rather than mocking the graph away.
//
// NOTE: the sequence guard has a hole that is NOT pinned here because pinning it
// would cement it — `search()` returns early for a sub-minimum query without
// bumping `searchSeq` or clearing `loading`, so an RPC already in flight still
// lands and repopulates `results` for a query the user has abandoned (and the
// spinner stays up until it does). Reported as a source defect.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref, type Ref } from 'vue'
import type { RelationPerson } from '~/composables/community/useCommunityFriends'
import type { CommunityPerson } from '~/composables/community/useCommunityPeople'

type Row = Record<string, unknown>
type RpcResult = { data: Row[] | null, error: { message: string } | null }

const state = {
  rpcCalls: [] as Array<{ fn: string, args: Record<string, unknown> | undefined }>,
  rows: [] as Row[],
  error: null as { message: string } | null,
  manual: false,
  pending: [] as Array<(result: RpcResult) => void>,
  writes: [] as Array<{ op: 'insert' | 'delete', payload: Row }>,
  writeError: null as { message: string } | null
}

const client = {
  rpc: vi.fn((fn: string, args?: Record<string, unknown>): Promise<RpcResult> => {
    state.rpcCalls.push({ fn, args })
    if (state.manual) return new Promise<RpcResult>((resolve) => { state.pending.push(resolve) })
    return Promise.resolve({ data: state.rows, error: state.error })
  }),
  from: vi.fn((_table: string) => ({
    // Only the graph prefetch reads through here; it is short-circuited in these
    // tests by seeding the friends store, so empty rows are enough.
    select: (_columns?: string) => {
      const chain: Record<string, unknown> = {
        eq: () => chain,
        in: () => chain,
        is: () => chain,
        or: () => chain,
        order: () => chain,
        then: (...args: Parameters<Promise<unknown>['then']>) =>
          Promise.resolve({ data: [], error: null }).then(...args)
      }
      return chain
    },
    insert: (row: Row) => {
      if (!state.writeError) state.writes.push({ op: 'insert', payload: row })
      return Promise.resolve({ error: state.writeError })
    },
    delete: () => {
      const filters: Row = {}
      const chain: Record<string, unknown> = {
        eq: (column: string, value: unknown) => { filters[column] = value; return chain },
        then: (...args: Parameters<Promise<unknown>['then']>) => {
          if (!state.writeError) state.writes.push({ op: 'delete', payload: filters })
          return Promise.resolve({ error: state.writeError }).then(...args)
        }
      }
      return chain
    }
  }))
}

vi.mock(
  '../../../node_modules/@nuxtjs/supabase/dist/runtime/composables/useSupabaseClient',
  () => ({ useSupabaseClient: () => client })
)

const userId: Ref<string | null> = ref('viewer-1')
const authProfile = ref<{ username: string | null, display_name: string | null, avatar_url: string | null } | null>(null)
const loadProfile = vi.fn(async () => { authProfile.value = { username: 'adrian', display_name: null, avatar_url: null } })
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ userId, profile: authProfile, loadProfile })
}))

function relation(id: string, username: string, over: Partial<RelationPerson> = {}): RelationPerson {
  return {
    id,
    username,
    display_name: null,
    avatar_url: null,
    followedByViewer: false,
    followsViewer: false,
    ...over
  }
}

function remoteRow(id: string, username: string, over: Row = {}): Row {
  return {
    id,
    username,
    display_name: null,
    avatar_url: null,
    following: false,
    relation: null,
    ...over
  }
}

async function people() {
  const { useCommunityPeople } = await import('~/composables/community/useCommunityPeople')
  return useCommunityPeople()
}

async function graph() {
  const { useCommunityFriends } = await import('~/composables/community/useCommunityFriends')
  return useCommunityFriends()
}

function lastRpcArgs(): Record<string, unknown> {
  return state.rpcCalls.at(-1)!.args as Record<string, unknown>
}

describe('useCommunityPeople', () => {
  beforeEach(async () => {
    state.rpcCalls = []
    state.rows = []
    state.error = null
    state.manual = false
    state.pending = []
    state.writes = []
    state.writeError = null
    vi.clearAllMocks()
    userId.value = 'viewer-1'
    authProfile.value = { username: 'adrian', display_name: null, avatar_url: null }

    const store = await graph()
    // One non-matching seed keeps prefetchGraph from firing a background loadAll
    // whose late resolution would clobber a later test's seeded lists.
    store.friends.value = [relation('seed', 'qqqseed')]
    store.followers.value = []
    store.following.value = []
  })

  it('does not search below the minimum, and clears any previous results', async () => {
    const api = await people()
    api.results.value = [{ id: 'x', username: 'x', display_name: null, avatar_url: null, following: false, relation: null }]

    api.query.value = ' a '
    await api.search()

    expect(api.results.value).toEqual([])
    expect(api.searched.value).toBe(false)
    expect(state.rpcCalls).toHaveLength(0)
  })

  it('strips PostgREST-hostile characters before the query reaches the RPC', async () => {
    const api = await people()

    api.query.value = '  ada%_  '
    await api.search()

    expect(state.rpcCalls[0]!.fn).toBe('search_profiles')
    expect(lastRpcArgs()).toEqual({ p_query: 'ada', p_limit: 20 })

    // A query made of nothing BUT those characters is below the minimum.
    state.rpcCalls = []
    api.query.value = '%%(_)'
    await api.search()
    expect(state.rpcCalls).toHaveLength(0)
    expect(api.searched.value).toBe(false)
  })

  it('renders local graph matches before the RPC answers, ranked self → friend → follower → following', async () => {
    const store = await graph()
    store.friends.value = [relation('u1', 'ada')]
    store.followers.value = [relation('u2', 'adam')]
    store.following.value = [relation('u3', 'adele')]
    state.manual = true

    const api = await people()
    api.query.value = 'ad'
    const pending = api.search()

    // Nothing has come back from the server yet.
    expect(state.pending).toHaveLength(1)
    expect(api.results.value.map((p) => p.username)).toEqual(['adrian', 'ada', 'adam', 'adele'])
    expect(api.results.value.map((p) => p.relation))
      .toEqual(['self', 'friend', 'follower', 'following'])
    expect(api.loading.value).toBe(true)

    state.pending[0]!({ data: [], error: null })
    await pending
    expect(api.loading.value).toBe(false)
  })

  it('ranks exact match before prefix before substring, then alphabetically', async () => {
    const store = await graph()
    store.friends.value = []
    store.following.value = [
      relation('u4', 'zzadaz'),
      relation('u1', 'adax'),
      relation('u3', 'ada'),
      relation('u2', 'adam')
    ]
    authProfile.value = null
    userId.value = 'viewer-1'
    // No self row (profile is loaded lazily) — keep the tier list clean.
    loadProfile.mockImplementationOnce(async () => { authProfile.value = { username: 'nomatch', display_name: null, avatar_url: null } })

    const api = await people()
    api.query.value = 'ada'
    await api.search()

    expect(api.results.value.map((p) => p.username)).toEqual(['ada', 'adam', 'adax', 'zzadaz'])
  })

  it('loads the viewer profile lazily so "you" can appear in your own search', async () => {
    authProfile.value = null
    const api = await people()

    api.query.value = 'adrian'
    await api.search()

    expect(loadProfile).toHaveBeenCalled()
    expect(api.results.value[0]).toMatchObject({ id: 'viewer-1', relation: 'self', following: false })
  })

  it('merges the RPC answer over the local rows, keyed by id, capped at the RPC limit', async () => {
    const store = await graph()
    store.friends.value = [relation('u1', 'ada')]
    state.rows = [
      // The server knows this person's relation and follow state; the merged row
      // must be the SERVER's, not the stale local one.
      remoteRow('u1', 'ada', { relation: 'friend', following: true }),
      ...Array.from({ length: 24 }, (_, i) => remoteRow(`r${i}`, `ada${String(i).padStart(2, '0')}`))
    ]

    const api = await people()
    api.query.value = 'ada'
    await api.search()

    expect(api.results.value).toHaveLength(20)
    const ada = api.results.value.find((p) => p.id === 'u1')!
    expect(ada.following).toBe(true)
    expect(ada.relation).toBe('friend')
    // Friends outrank plain public rows.
    expect(api.results.value[0]!.id).toBe('u1')
  })

  it('keeps an unknown server relation out of the typed union', async () => {
    const store = await graph()
    store.friends.value = []
    authProfile.value = { username: 'nomatch', display_name: null, avatar_url: null }
    state.rows = [remoteRow('r1', 'ada', { relation: 'archenemy' })]

    const api = await people()
    api.query.value = 'ada'
    await api.search()

    expect(api.results.value[0]!.relation).toBeNull()
  })

  it('an RPC failure leaves the local rows standing, and empties only when there were none', async () => {
    const store = await graph()
    store.friends.value = [relation('u1', 'ada')]
    state.error = { message: 'timeout' }

    const api = await people()
    api.query.value = 'ada'
    await api.search()
    expect(api.results.value.map((p) => p.id)).toEqual(['u1'])

    store.friends.value = []
    authProfile.value = { username: 'nomatch', display_name: null, avatar_url: null }
    await api.search()
    expect(api.results.value).toEqual([])
  })

  it('a slow earlier search never overwrites a newer one', async () => {
    const store = await graph()
    store.friends.value = []
    authProfile.value = { username: 'nomatch', display_name: null, avatar_url: null }
    state.manual = true

    const api = await people()
    api.query.value = 'ada'
    const first = api.search()
    api.query.value = 'bob'
    const second = api.search()

    state.pending[1]!({ data: [remoteRow('r2', 'bob')], error: null })
    await second
    expect(api.results.value.map((p) => p.username)).toEqual(['bob'])

    // The stale answer lands last and must be dropped.
    state.pending[0]!({ data: [remoteRow('r1', 'ada')], error: null })
    await first
    expect(api.results.value.map((p) => p.username)).toEqual(['bob'])
  })

  it('toggleFollow flips optimistically, writes the matching row, and reverts on failure', async () => {
    const api = await people()
    const person: CommunityPerson = {
      id: 'u1', username: 'ada', display_name: null, avatar_url: null, following: false, relation: null
    }

    expect(await api.toggleFollow(person)).toEqual({})
    expect(person.following).toBe(true)
    expect(state.writes).toEqual([
      { op: 'insert', payload: { follower_id: 'viewer-1', following_id: 'u1' } }
    ])

    expect(await api.toggleFollow(person)).toEqual({})
    expect(person.following).toBe(false)
    expect(state.writes[1]).toEqual({ op: 'delete', payload: { follower_id: 'viewer-1', following_id: 'u1' } })

    state.writeError = { message: 'denied' }
    expect(await api.toggleFollow(person)).toEqual({ error: 'failed' })
    expect(person.following).toBe(false)
  })

  it('refuses to follow yourself, and refuses to follow anyone while signed out', async () => {
    const api = await people()
    const self: CommunityPerson = {
      id: 'viewer-1', username: 'adrian', display_name: null, avatar_url: null, following: false, relation: 'self'
    }

    expect(await api.toggleFollow(self)).toEqual({})
    expect(state.writes).toEqual([])

    // Same guard by id, even if the server never labelled the row 'self'.
    expect(await api.toggleFollow({ ...self, relation: null })).toEqual({})
    expect(state.writes).toEqual([])

    userId.value = null
    const other: CommunityPerson = {
      id: 'u1', username: 'ada', display_name: null, avatar_url: null, following: false, relation: null
    }
    expect(await api.toggleFollow(other)).toEqual({ error: 'notSignedIn' })
    expect(other.following).toBe(false)
    expect(state.writes).toEqual([])
  })

  it('a signed-out search skips the local graph entirely and shows only public rows', async () => {
    const store = await graph()
    store.friends.value = [relation('u1', 'ada')]
    userId.value = null
    state.rows = [remoteRow('r1', 'adamant')]

    const api = await people()
    api.query.value = 'ada'
    await api.search()

    expect(api.results.value.map((p) => p.id)).toEqual(['r1'])
  })

  it('matches display names as well as handles', async () => {
    const store = await graph()
    store.friends.value = [relation('u1', 'xyz', { display_name: 'Ada Lovelace' })]
    authProfile.value = { username: 'nomatch', display_name: null, avatar_url: null }

    const api = await people()
    api.query.value = 'ada lov'
    await api.search()

    expect(api.results.value.map((p) => p.id)).toEqual(['u1'])
  })

  it('loads suggested profiles once for the empty-state recommendations', async () => {
    state.rows = [
      remoteRow('s1', 'satoshi', { display_name: 'Satoshi', relation: 'follower' }),
      remoteRow('s2', 'grace', { display_name: 'Grace Hopper' })
    ]

    const api = await people()
    await api.loadSuggestions()

    expect(state.rpcCalls[0]!.fn).toBe('suggested_profiles')
    expect(lastRpcArgs()).toEqual({ p_limit: 8 })
    expect(api.suggestions.value.map((p) => p.username)).toEqual(['satoshi', 'grace'])
    expect(api.suggestions.value[0]!.relation).toBe('follower')

    // Second call is a no-op until forced.
    state.rpcCalls = []
    state.rows = [remoteRow('s3', 'new')]
    await api.loadSuggestions()
    expect(state.rpcCalls).toHaveLength(0)
    expect(api.suggestions.value.map((p) => p.username)).toEqual(['satoshi', 'grace'])

    await api.loadSuggestions(true)
    expect(state.rpcCalls[0]!.fn).toBe('suggested_profiles')
    expect(api.suggestions.value.map((p) => p.username)).toEqual(['new'])
  })

  it('following a suggested person removes them from the recommendations list', async () => {
    const api = await people()
    const person: CommunityPerson = {
      id: 'u1', username: 'ada', display_name: null, avatar_url: null, following: false, relation: null
    }
    api.suggestions.value = [person, {
      id: 'u2', username: 'grace', display_name: null, avatar_url: null, following: false, relation: null
    }]

    expect(await api.toggleFollow(person)).toEqual({})
    expect(api.suggestions.value.map((p) => p.id)).toEqual(['u2'])
  })
})
