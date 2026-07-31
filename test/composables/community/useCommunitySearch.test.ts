// @vitest-environment node
//
// useCommunitySearch: the search box that drives BOTH halves of the Community
// search popover — full-text posts (search_posts) and people (useCommunityPeople).
//
// What has to hold: the query is debounced (one RPC per pause, not per keystroke),
// a query that falls back below the minimum tears the results down AND invalidates
// whatever is still in flight, rows are reshaped into the feed's item type so the
// same card component can render them, and a failed RPC empties rather than
// leaving stale hits on screen. The people half runs for real here — the two are
// searched together and share one `loading` flag, which is the part a mock would
// hide.
//
// NOTE: only the POST half is covered for the "abandoned query" case below. The
// people half has no equivalent guard today — useCommunityPeople.search() returns
// early for a sub-minimum query WITHOUT bumping its sequence or clearing
// `loading`, so an in-flight profile RPC still lands and repopulates
// `peopleResults` after the box has been emptied. Reported as a source defect
// rather than pinned here, since a test asserting today's behaviour would cement
// the bug.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick, ref, type Ref } from 'vue'
import type { RelationPerson } from '~/composables/community/useCommunityContacts'

type Row = Record<string, unknown>
type RpcResult = { data: Row[] | null, error: { message: string } | null }

const state = {
  calls: [] as Array<{ fn: string, args: Record<string, unknown> | undefined }>,
  posts: [] as Row[],
  postsError: null as { message: string } | null,
  peopleRows: [] as Row[],
  manualPosts: false,
  pendingPosts: [] as Array<(result: RpcResult) => void>
}

const client = {
  rpc: vi.fn((fn: string, args?: Record<string, unknown>): Promise<RpcResult> => {
    state.calls.push({ fn, args })
    if (fn === 'search_posts') {
      if (state.manualPosts) return new Promise<RpcResult>((r) => { state.pendingPosts.push(r) })
      return Promise.resolve({ data: state.posts, error: state.postsError })
    }
    return Promise.resolve({ data: state.peopleRows, error: null })
  }),
  from: vi.fn((_table: string) => ({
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
    insert: () => Promise.resolve({ error: null }),
    delete: () => {
      const chain: Record<string, unknown> = {
        eq: () => chain,
        then: (...args: Parameters<Promise<unknown>['then']>) =>
          Promise.resolve({ error: null }).then(...args)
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
const authProfile = ref<{ username: string | null, display_name: string | null, avatar_url: string | null } | null>({
  username: 'viewer', display_name: null, avatar_url: null
})
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ userId, profile: authProfile, loadProfile: vi.fn(async () => {}) })
}))

function postRow(id: string, over: Row = {}): Row {
  return {
    id,
    profile_id: `author-${id}`,
    body: `post ${id}`,
    kind: 'text',
    artifact: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    like_count: 0,
    comment_count: 0,
    install_count: 0,
    author_username: `user_${id}`,
    author_display_name: null,
    author_avatar_url: null,
    liked_by_viewer: false,
    following_author: false,
    media: [],
    ...over
  }
}

async function searchApi() {
  const { useCommunitySearch } = await import('~/composables/community/useCommunitySearch')
  return useCommunitySearch()
}

/** Let the query watcher run, then let the debounce elapse and the RPCs settle. */
async function settle(ms = 300): Promise<void> {
  await nextTick()
  await vi.advanceTimersByTimeAsync(ms)
}

describe('useCommunitySearch', () => {
  beforeEach(async () => {
    state.calls = []
    state.posts = []
    state.postsError = null
    state.peopleRows = []
    state.manualPosts = false
    state.pendingPosts = []
    vi.clearAllMocks()
    vi.useFakeTimers()
    userId.value = 'viewer-1'
    authProfile.value = { username: 'viewer', display_name: null, avatar_url: null }

    const { useCommunityContacts } = await import('~/composables/community/useCommunityContacts')
    const graph = useCommunityContacts()
    // Non-matching seed: keeps the people half's background graph prefetch from
    // firing a load whose late resolution would bleed into another case.
    graph.contacts.value = [{
      id: 'seed', username: 'qqqseed', display_name: null, avatar_url: null,
      followedByViewer: false, followsViewer: false
    } satisfies RelationPerson]
    graph.followers.value = []
    graph.following.value = []
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('only goes active at two characters', async () => {
    const api = await searchApi()

    api.query.value = 'a'
    expect(api.active.value).toBe(false)
    api.query.value = '  ab  '
    expect(api.active.value).toBe(true)
  })

  it('debounces: a burst of keystrokes costs one round of RPCs', async () => {
    const api = await searchApi()

    api.query.value = 'tr'
    await nextTick()
    api.query.value = 'tra'
    await nextTick()
    api.query.value = 'trading'
    await nextTick()
    expect(state.calls).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(299)
    expect(state.calls).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(1)
    expect(state.calls.filter((c) => c.fn === 'search_posts')).toHaveLength(1)
    expect(state.calls.find((c) => c.fn === 'search_posts')!.args)
      .toEqual({ p_query: 'trading', p_limit: 30 })
  })

  it('searches posts and people together off one query', async () => {
    state.posts = [postRow('p1')]
    state.peopleRows = [{
      id: 'u1', username: 'trader', display_name: null, avatar_url: null, following: false, relation: null
    }]
    const api = await searchApi()

    api.query.value = 'trading'
    await settle()

    expect(api.results.value.map((r) => r.id)).toEqual(['p1'])
    expect(api.peopleResults.value.map((p) => p.username)).toEqual(['trader'])
    expect(state.calls.map((c) => c.fn).sort()).toEqual(['search_posts', 'search_profiles'])
    expect(api.loading.value).toBe(false)
  })

  it('reshapes rows into feed items: media defaults to an array, artifacts are parsed', async () => {
    state.posts = [
      postRow('p1', { media: [{ url: 'https://x/1.png', kind: 'image' }] }),
      // jsonb `null` / a scalar must not reach the card as a non-array.
      postRow('p2', { media: null }),
      postRow('p3', {
        artifact: { kind: 'widget', title: 'Clock', versions: [{ id: 'v1', code: 'x', prompt: '', createdAt: 1 }] }
      }),
      postRow('p4', { artifact: { kind: 'not-a-widget' } })
    ]
    const api = await searchApi()

    api.query.value = 'clock'
    await settle()

    expect(api.results.value[0]!.media).toHaveLength(1)
    expect(api.results.value[1]!.media).toEqual([])
    expect(api.results.value[2]!.artifact?.title).toBe('Clock')
    expect(api.results.value[3]!.artifact).toBeNull()
  })

  it('a failed post search empties the list rather than leaving stale hits up', async () => {
    state.posts = [postRow('p1')]
    const api = await searchApi()
    api.query.value = 'trading'
    await settle()
    expect(api.results.value).toHaveLength(1)

    state.postsError = { message: 'tsquery syntax' }
    api.query.value = 'trading!'
    await settle()

    expect(api.results.value).toEqual([])
  })

  it('falling back below the minimum tears the results down and re-runs the people half empty', async () => {
    state.posts = [postRow('p1')]
    state.peopleRows = [{
      id: 'u1', username: 'trader', display_name: null, avatar_url: null, following: false, relation: null
    }]
    const api = await searchApi()
    api.query.value = 'trading'
    await settle()
    expect(api.results.value).toHaveLength(1)
    expect(api.peopleResults.value).toHaveLength(1)

    state.calls = []
    api.query.value = 't'
    await settle()

    expect(api.results.value).toEqual([])
    expect(api.peopleResults.value).toEqual([])
    expect(api.loading.value).toBe(false)
    // Nothing is queried for a one-character query.
    expect(state.calls).toHaveLength(0)
  })

  it('an in-flight post search that the user has already abandoned cannot repopulate the list', async () => {
    state.manualPosts = true
    const api = await searchApi()

    api.query.value = 'trading'
    await settle()
    expect(state.pendingPosts).toHaveLength(1)
    expect(api.loading.value).toBe(true)

    // User deletes back down to one character while the RPC is still out.
    api.query.value = 't'
    await settle()

    state.pendingPosts[0]!({ data: [postRow('p1')], error: null })
    await vi.advanceTimersByTimeAsync(0)

    expect(api.results.value).toEqual([])
  })

  it('a slow earlier search never overwrites a newer one', async () => {
    state.manualPosts = true
    const api = await searchApi()

    api.query.value = 'trading'
    await settle()
    api.query.value = 'trending'
    await settle()
    expect(state.pendingPosts).toHaveLength(2)

    state.pendingPosts[1]!({ data: [postRow('new')], error: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.results.value.map((r) => r.id)).toEqual(['new'])

    state.pendingPosts[0]!({ data: [postRow('old')], error: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.results.value.map((r) => r.id)).toEqual(['new'])
  })

  it('clear() empties the box and everything it was showing', async () => {
    state.posts = [postRow('p1')]
    const api = await searchApi()
    api.query.value = 'trading'
    await settle()
    expect(api.results.value).toHaveLength(1)

    api.clear()
    await settle()

    expect(api.query.value).toBe('')
    expect(api.active.value).toBe(false)
    expect(api.results.value).toEqual([])
  })

  it('loading stays true until BOTH halves have answered', async () => {
    state.manualPosts = true
    const api = await searchApi()

    api.query.value = 'trading'
    await settle()
    expect(api.loading.value).toBe(true)
    expect(api.peopleLoading.value).toBe(false)

    state.pendingPosts[0]!({ data: [], error: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(api.loading.value).toBe(false)
  })

  it('exposes the people follow toggle so result rows can act without a second store', async () => {
    state.peopleRows = [{
      id: 'u1', username: 'trader', display_name: null, avatar_url: null, following: false, relation: null
    }]
    const api = await searchApi()
    api.query.value = 'trading'
    await settle()

    const row = api.peopleResults.value[0]!
    await api.togglePersonFollow(row)

    expect(row.following).toBe(true)
  })
})
