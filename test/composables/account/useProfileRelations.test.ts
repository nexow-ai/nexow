// useProfileRelations: the followers / following lists behind the clickable
// counts in a profile hero.
//
// It reads a public edge table and then hydrates it in a SECOND query, which is
// where the interesting failures live: the edge order has to survive the join
// (the hydrate returns an unordered map), profiles that vanished between the two
// queries have to be dropped instead of rendering as holes, and the keyset page
// has to dedupe because an edge inserted between pages shifts the window. The
// loadSeq guard is the load-bearing one the source calls out — flipping the tab
// from Followers to Following twice quickly used to leave the slower answer on
// screen.

import { describe, it, expect, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useProfileRelations, type ProfileRelationKind } from '~/composables/account/useProfileRelations'

const PAGE_SIZE = 30

interface Edge { follower_id: string, following_id: string, created_at: string }
interface ProfileRow { id: string, username: string | null, display_name: string | null, avatar_url: string | null }

const authState = { userId: ref<string | null>('viewer-1') }

const state = {
  edges: [] as Edge[],
  profiles: [] as ProfileRow[],
  followsError: null as { message: string } | null,
  writeError: null as { message: string } | null,
  writes: [] as Array<{ op: 'insert' | 'delete', values?: unknown }>,
  /** Milliseconds each successive profile_follows SELECT waits, in call order. */
  delays: [] as number[],
  followsSelects: [] as Array<{ eqs: Array<[string, unknown]>, lt: string | null }>
}

function reset() {
  authState.userId.value = 'viewer-1'
  state.edges = []
  state.profiles = []
  state.followsError = null
  state.writeError = null
  state.writes = []
  state.delays = []
  state.followsSelects = []
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function followsSelect() {
  const eqs: Array<[string, unknown]> = []
  const ins: Array<[string, unknown[]]> = []
  let lt: string | null = null
  let limit = Infinity
  const record = { eqs, lt: null as string | null }
  state.followsSelects.push(record)
  const wait = state.delays.shift() ?? 0

  async function result() {
    if (wait) await sleep(wait)
    if (state.followsError) return { data: null, error: state.followsError }
    const rows = state.edges
      .filter((row) => eqs.every(([column, value]) => (row as unknown as Record<string, unknown>)[column] === value))
      .filter((row) => ins.every(([column, values]) => values.includes((row as unknown as Record<string, unknown>)[column])))
      .filter((row) => !lt || row.created_at < lt)
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
      .slice(0, limit)
    return { data: rows, error: null }
  }

  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { eqs.push([column, value]); return links },
    in: (column: string, values: unknown[]) => { ins.push([column, values]); return links },
    lt: (_column: string, value: string) => { lt = value; record.lt = value; return links },
    order: () => links,
    limit: (n: number) => { limit = n; return links },
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

function profilesSelect() {
  const ins: Array<[string, unknown[]]> = []
  const links: Record<string, unknown> = {
    in: (column: string, values: unknown[]) => { ins.push([column, values]); return links },
    then: (...args: Parameters<Promise<unknown>['then']>) => Promise.resolve({
      data: state.profiles.filter((row) =>
        ins.every(([column, values]) => values.includes((row as unknown as Record<string, unknown>)[column]))
      ),
      error: null
    }).then(...args)
  }
  return links
}

/** Chainable no-op for any table this file does not model. */
function stubChain() {
  const links: Record<string, unknown> = {
    eq: () => links,
    in: () => links,
    lt: () => links,
    order: () => links,
    limit: () => links,
    maybeSingle: async () => ({ data: null, error: null }),
    single: async () => ({ data: null, error: null }),
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: [], error: null }).then(...args)
  }
  return links
}

/**
 * The app's own plugins (bots, agent deployments, …) boot in this environment,
 * see the mocked signed-in `useAuth`, and reach for the SAME mocked client — one
 * of them opened a realtime channel and crashed the run when `channel` was
 * missing. So: everything the app might touch is stubbed, and only the two
 * tables under test are recorded.
 */
const client = {
  from: (table: string) => {
    if (table === 'profiles') return { select: () => profilesSelect(), insert: () => stubChain(), delete: () => stubChain() }
    if (table !== 'profile_follows') return { select: () => stubChain(), insert: () => stubChain(), delete: () => stubChain() }
    return {
      select: () => followsSelect(),
      insert: (values: Record<string, unknown>) => {
        state.writes.push({ op: 'insert', values })
        return Promise.resolve({ error: state.writeError })
      },
      delete: () => {
        state.writes.push({ op: 'delete' })
        const links: Record<string, unknown> = {
          eq: () => links,
          then: (...args: Parameters<Promise<unknown>['then']>) =>
            Promise.resolve({ error: state.writeError }).then(...args)
        }
        return links
      }
    }
  },
  rpc: async () => ({ data: null, error: null }),
  channel: () => {
    const ch: Record<string, unknown> = {
      on: () => ch,
      subscribe: () => ch,
      send: async () => 'ok',
      track: async () => 'ok',
      presenceState: () => ({}),
      unsubscribe: async () => 'ok'
    }
    return ch
  },
  removeChannel: async () => 'ok'
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authState)

function person(id: string): ProfileRow {
  return { id, username: id, display_name: id.toUpperCase(), avatar_url: null }
}

/** `n` edges INTO `target`, newest first. */
function followers(target: string, n: number, prefix = 'f'): Edge[] {
  return Array.from({ length: n }, (_, i) => ({
    follower_id: `${prefix}${i}`,
    following_id: target,
    created_at: new Date(Date.UTC(2026, 6, 30) - i * 60_000).toISOString()
  }))
}

describe('useProfileRelations', () => {
  beforeEach(() => {
    reset()
  })

  it('followers reads the incoming edges and hydrates them in edge order', async () => {
    state.edges = followers('p1', 3)
    state.profiles = [person('f2'), person('f0'), person('f1')]

    const rel = useProfileRelations(ref<string | null>('p1'), ref<ProfileRelationKind>('followers'))
    await rel.load()

    expect(state.followsSelects[0]!.eqs).toEqual([['following_id', 'p1']])
    // Newest edge first, and NOT the order the profiles query answered in.
    expect(rel.people.value.map((p) => p.id)).toEqual(['f0', 'f1', 'f2'])
    expect(rel.people.value[0]!.display_name).toBe('F0')
    expect(rel.people.value.every((p) => p.followedByViewer === false)).toBe(true)
    expect(rel.loading.value).toBe(false)
    expect(rel.hasMore.value).toBe(false)
    expect(rel.failed.value).toBe(false)
  })

  it('following flips the queried column and the hydrated side', async () => {
    state.edges = [
      { follower_id: 'p1', following_id: 'a', created_at: '2026-07-02T00:00:00.000Z' },
      { follower_id: 'p1', following_id: 'b', created_at: '2026-07-01T00:00:00.000Z' }
    ]
    state.profiles = [person('a'), person('b')]

    const rel = useProfileRelations(ref<string | null>('p1'), ref<ProfileRelationKind>('following'))
    await rel.load()

    expect(state.followsSelects[0]!.eqs).toEqual([['follower_id', 'p1']])
    expect(rel.people.value.map((p) => p.id)).toEqual(['a', 'b'])
  })

  it("marks the rows the viewer already follows, and asks nothing when signed out", async () => {
    state.edges = [
      ...followers('p1', 2),
      // The viewer's own edge towards f1.
      { follower_id: 'viewer-1', following_id: 'f1', created_at: '2026-07-01T00:00:00.000Z' }
    ]
    state.profiles = [person('f0'), person('f1')]

    const rel = useProfileRelations(ref<string | null>('p1'), ref<ProfileRelationKind>('followers'))
    await rel.load()
    expect(rel.people.value.find((p) => p.id === 'f1')!.followedByViewer).toBe(true)
    expect(rel.people.value.find((p) => p.id === 'f0')!.followedByViewer).toBe(false)

    // Signed out: one edge query, no viewer-state query.
    authState.userId.value = null
    state.followsSelects = []
    await rel.load()
    expect(state.followsSelects).toHaveLength(1)
    expect(rel.people.value.every((p) => p.followedByViewer === false)).toBe(true)
  })

  it('drops rows whose profile vanished between the two queries', async () => {
    state.edges = followers('p1', 3)
    state.profiles = [person('f0'), person('f2')] // f1 deleted mid-flight
    const rel = useProfileRelations(ref<string | null>('p1'), ref<ProfileRelationKind>('followers'))
    await rel.load()
    expect(rel.people.value.map((p) => p.id)).toEqual(['f0', 'f2'])
  })

  it('paginates on created_at and dedupes rows a shifted keyset repeats', async () => {
    state.edges = followers('p1', PAGE_SIZE + 4)
    state.profiles = state.edges.map((edge) => person(edge.follower_id))

    const rel = useProfileRelations(ref<string | null>('p1'), ref<ProfileRelationKind>('followers'))
    await rel.load()
    expect(rel.people.value).toHaveLength(PAGE_SIZE)
    expect(rel.hasMore.value).toBe(true)

    await rel.loadMore()
    // The cursor is the created_at of the LAST edge of the previous page.
    expect(state.followsSelects.find((s) => s.lt)!.lt).toBe(state.edges[PAGE_SIZE - 1]!.created_at)
    expect(rel.people.value).toHaveLength(PAGE_SIZE + 4)
    expect(new Set(rel.people.value.map((p) => p.id)).size).toBe(PAGE_SIZE + 4)
    expect(rel.hasMore.value).toBe(false)

    // Exhausted — further asks never reach the table.
    const seen = state.followsSelects.length
    await rel.loadMore()
    expect(state.followsSelects).toHaveLength(seen)
  })

  it('load with no profile clears everything and asks nothing', async () => {
    state.edges = followers('p1', 2)
    state.profiles = [person('f0'), person('f1')]
    const target = ref<string | null>('p1')
    const rel = useProfileRelations(target, ref<ProfileRelationKind>('followers'))
    await rel.load()
    expect(rel.people.value).toHaveLength(2)

    target.value = null
    state.followsSelects = []
    await rel.load()
    expect(rel.people.value).toEqual([])
    expect(rel.hasMore.value).toBe(false)
    expect(state.followsSelects).toEqual([])
  })

  it('a failed read raises `failed` and a failed page just stops paginating', async () => {
    state.followsError = { message: 'down' }
    const rel = useProfileRelations(ref<string | null>('p1'), ref<ProfileRelationKind>('followers'))
    await rel.load()
    expect(rel.failed.value).toBe(true)
    expect(rel.loading.value).toBe(false)
    expect(rel.people.value).toEqual([])

    state.followsError = null
    state.edges = followers('p1', PAGE_SIZE)
    state.profiles = state.edges.map((edge) => person(edge.follower_id))
    await rel.load()
    expect(rel.hasMore.value).toBe(true)

    state.followsError = { message: 'down' }
    await rel.loadMore()
    expect(rel.hasMore.value).toBe(false)
    expect(rel.loadingMore.value).toBe(false)
    expect(rel.people.value).toHaveLength(PAGE_SIZE)
  })

  it('a slow earlier load cannot overwrite a newer one', async () => {
    state.edges = [
      ...followers('slow-profile', 2, 'old'),
      ...followers('fast-profile', 2, 'new')
    ]
    state.profiles = ['old0', 'old1', 'new0', 'new1'].map(person)

    const target = ref<string | null>('slow-profile')
    const rel = useProfileRelations(target, ref<ProfileRelationKind>('followers'))

    // The first edge query takes 30ms; everything after it is immediate.
    state.delays = [30]
    const stale = rel.load()
    target.value = 'fast-profile'
    const fresh = rel.load()

    await fresh
    expect(rel.people.value.map((p) => p.id)).toEqual(['new0', 'new1'])
    await stale
    expect(rel.people.value.map((p) => p.id)).toEqual(['new0', 'new1'])
    expect(rel.loading.value).toBe(false)
  })

  it('toggleFollow flips optimistically, writes, and reverts on failure', async () => {
    state.edges = followers('p1', 1)
    state.profiles = [person('f0')]
    const rel = useProfileRelations(ref<string | null>('p1'), ref<ProfileRelationKind>('followers'))
    await rel.load()
    const row = rel.people.value[0]!

    expect(await rel.toggleFollow(row)).toEqual({})
    expect(row.followedByViewer).toBe(true)
    expect(state.writes).toEqual([
      { op: 'insert', values: { follower_id: 'viewer-1', following_id: 'f0' } }
    ])

    expect(await rel.toggleFollow(row)).toEqual({})
    expect(row.followedByViewer).toBe(false)
    expect(state.writes[1]).toEqual({ op: 'delete' })

    state.writeError = { message: 'rls' }
    expect((await rel.toggleFollow(row)).error).toBe('failed')
    expect(row.followedByViewer).toBe(false)
  })

  it('toggleFollow gates on auth and refuses to follow yourself', async () => {
    state.edges = [{ follower_id: 'viewer-1', following_id: 'p1', created_at: '2026-07-01T00:00:00.000Z' }]
    state.profiles = [person('viewer-1')]
    const rel = useProfileRelations(ref<string | null>('p1'), ref<ProfileRelationKind>('followers'))
    await rel.load()
    const self = rel.people.value[0]!
    expect(self.id).toBe('viewer-1')

    expect(await rel.toggleFollow(self)).toEqual({})
    expect(state.writes).toEqual([])

    authState.userId.value = null
    expect((await rel.toggleFollow(self)).error).toBe('notSignedIn')
    expect(state.writes).toEqual([])
  })
})
