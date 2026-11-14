// @vitest-environment node
//
// useCommunityFeed — the arguments it sends to the community_feed RPC.
//
// Every filter in the Community feed is ultimately one parameter on one RPC
// call, so the contract worth pinning is what ends up in that argument object
// for a given UI state. These cases cover the friend-tag filter (the viewer's
// own labels on their friends) and the invariant that keeps it honest: a
// friend tag outside the Friends scope would narrow the feed by a row the
// viewer can no longer see, so leaving the scope has to clear it. They also
// pin the neighbouring arguments the tag has to compose with — Only widgets
// (kind=widget), a widget category (0202's p_category, and the fallback for a
// database without it), the hashtag filter — because a new parameter is exactly
// the kind of change that quietly reshapes those.

import { describe, it, expect, beforeEach, vi } from 'vitest'

interface RpcCall { fn: string, args: Record<string, unknown> }

const state = {
  calls: [] as RpcCall[],
  rows: [] as Record<string, unknown>[],
  noCategoryArg: false
}

const client = {
  rpc: vi.fn((fn: string, args: Record<string, unknown>) => {
    state.calls.push({ fn, args })
    // A database without 0202 refuses p_category the way PostgREST does.
    if (state.noCategoryArg && 'p_category' in args) {
      return Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.community_feed(p_category, …)' } })
    }
    return Promise.resolve({ data: state.rows, error: null })
  }),
  channel: vi.fn(() => {
    const ch: Record<string, unknown> = { on: () => ch, subscribe: () => ch }
    return ch
  }),
  removeChannel: vi.fn()
}

vi.mock(
  '../../../node_modules/@nuxtjs/supabase/dist/runtime/composables/useSupabaseClient',
  () => ({ useSupabaseClient: () => client })
)

// The feed reads the viewer's id to keep their own new posts out of the
// "new posts" pill; a node test has no Nuxt app for the real useAuth.
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ userId: { value: null }, isAuthenticated: { value: false } })
}))

async function feedStore() {
  const { useCommunityFeed, resetCommunityFeedServerSupport } = await import('~/composables/community/useCommunityFeed')
  resetCommunityFeedServerSupport()
  return useCommunityFeed()
}

/** The arguments of the most recent community_feed call. */
function lastArgs(): Record<string, unknown> {
  return state.calls.at(-1)!.args
}

/** A feed row with every column the RPC returns, so toItem has nothing to guess. */
function post(id: string, createdAt: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, profile_id: 'u1', body: 'hi', kind: 'text', artifact: null,
    visibility: 'public', created_at: createdAt, updated_at: createdAt,
    like_count: 0, comment_count: 0, install_count: 0,
    author_username: 'ada', author_display_name: 'Ada', author_avatar_url: null,
    author_country_code: null, author_accent_color: null, author_profile_theme: null,
    liked_by_viewer: false, following_author: false, media: [],
    ...over
  }
}

function widgetRow(id: string, createdAt: string, category: string): Record<string, unknown> {
  return post(id, createdAt, {
    kind: 'widget',
    artifact: { kind: 'widget', title: id, versions: [], activeVersionId: null, category }
  })
}

describe('useCommunityFeed friend tag filter', () => {
  beforeEach(() => {
    state.calls = []
    state.rows = []
    state.noCategoryArg = false
    vi.clearAllMocks()
  })

  it('sends no friend tag by default', async () => {
    const feed = await feedStore()

    await feed.loadInitial('discover')

    expect(feed.friendTag.value).toBeNull()
    expect(lastArgs()).toMatchObject({ p_mode: 'discover', p_friend_tag: null })
  })

  it('setFriendTag switches to the friends scope and narrows by the tag', async () => {
    const feed = await feedStore()
    await feed.loadInitial('discover')

    await feed.setFriendTag('friend')

    expect(feed.mode.value).toBe('friends')
    expect(feed.friendTag.value).toBe('friend')
    // Both predicates travel together: the scope AND the label.
    expect(lastArgs()).toMatchObject({ p_mode: 'friends', p_friend_tag: 'friend' })
  })

  it('keeps the tag across a widget filter change within the scope', async () => {
    const feed = await feedStore()
    await feed.setFriendTag('family')

    await feed.setFilter({ widgetsOnly: true, category: null })

    expect(feed.friendTag.value).toBe('family')
    expect(lastArgs()).toMatchObject({
      p_mode: 'friends',
      p_friend_tag: 'family',
      p_kind: 'widget'
    })
  })

  it('drops the tag on the way out of the Friends scope', async () => {
    const feed = await feedStore()
    await feed.setFriendTag('work')

    await feed.loadInitial('discover')

    // Not merely unsent — cleared, so the chip row can't keep showing it active.
    expect(feed.friendTag.value).toBeNull()
    expect(lastArgs()).toMatchObject({ p_mode: 'discover', p_friend_tag: null })
  })

  it('clearing the tag stays in the Friends scope', async () => {
    const feed = await feedStore()
    await feed.setFriendTag('friend')

    await feed.setFriendTag(null)

    expect(feed.mode.value).toBe('friends')
    expect(feed.friendTag.value).toBeNull()
    expect(lastArgs()).toMatchObject({ p_mode: 'friends', p_friend_tag: null })
  })

  it('re-selecting the same tag does not refetch', async () => {
    const feed = await feedStore()
    await feed.setFriendTag('friend')
    const before = state.calls.length

    await feed.setFriendTag('friend')

    expect(state.calls).toHaveLength(before)
  })

  it('paginates with the tag still applied, so page 2 matches page 1', async () => {
    const feed = await feedStore()
    // A full page, so the feed believes there is more to fetch.
    state.rows = Array.from({ length: 20 }, (_, i) => post(`p${i}`, `2026-08-${String(20 - i).padStart(2, '0')}T00:00:00Z`))
    await feed.setFriendTag('team')

    await feed.loadMore()

    expect(lastArgs()).toMatchObject({
      p_mode: 'friends',
      p_friend_tag: 'team',
      // Keyset cursor: the oldest row of the page just shown.
      p_before: '2026-08-01T00:00:00Z'
    })
  })

  it('Only widgets narrows by kind and keeps the hashtag', async () => {
    const feed = await feedStore()
    await feed.setTag('nexow')

    await feed.setFilter({ widgetsOnly: true, category: null })

    expect(lastArgs()).toMatchObject({ p_kind: 'widget', p_media_type: null, p_tag: 'nexow' })
    expect(lastArgs()).not.toHaveProperty('p_category')
  })

  it('a category asks the server for that category\'s widgets', async () => {
    const feed = await feedStore()

    await feed.loadInitial('discover', { widgetsOnly: false, category: 'markets' })
    expect(lastArgs()).toMatchObject({ p_kind: 'widget', p_category: 'markets' })

    // Lifting the filter stops sending both — a database without 0202 still serves it.
    await feed.setFilter({ widgetsOnly: false, category: null })
    expect(lastArgs()).toMatchObject({ p_kind: null, p_media_type: null })
    expect(lastArgs()).not.toHaveProperty('p_category')
  })

  it('re-applying the same filter does not refetch', async () => {
    const feed = await feedStore()
    await feed.setFilter({ widgetsOnly: true, category: 'fun' })
    const before = state.calls.length

    await feed.setFilter({ widgetsOnly: true, category: 'fun' })

    expect(state.calls).toHaveLength(before)
  })

  it('falls back to filtering in the browser when the database has no p_category', async () => {
    state.noCategoryArg = true
    state.rows = [
      widgetRow('a', '2026-08-03T00:00:00Z', 'fun'),
      widgetRow('b', '2026-08-02T00:00:00Z', 'markets'),
      // A legacy slug folds onto its catalogue category.
      widgetRow('c', '2026-08-01T00:00:00Z', 'games')
    ]
    const feed = await feedStore()

    await feed.loadInitial('discover', { widgetsOnly: true, category: 'fun' })

    // Refused once, retried without the argument (widgets only, filtered here).
    expect(state.calls).toHaveLength(2)
    expect(state.calls[1]!.args).not.toHaveProperty('p_category')
    expect(state.calls[1]!.args).toMatchObject({ p_kind: 'widget' })
    expect(feed.items.value.map((i) => i.id)).toEqual(['a', 'c'])
    expect(feed.error.value).toBeNull()

    // The session remembers: the next page doesn't ask again.
    await feed.refreshNewest()
    expect(state.calls.at(-1)!.args).not.toHaveProperty('p_category')
  })

  it('keeps paging past a page the browser filtered down to nothing', async () => {
    state.noCategoryArg = true
    // A full page with nothing in the wanted category.
    state.rows = Array.from({ length: 20 }, (_, i) => widgetRow(`p${i}`, `2026-08-${String(20 - i).padStart(2, '0')}T00:00:00Z`, 'news'))
    const feed = await feedStore()
    await feed.loadInitial('discover', { widgetsOnly: true, category: 'fun' })
    expect(feed.items.value).toHaveLength(0)
    expect(feed.done.value).toBe(false)

    await feed.loadMore()

    // The cursor follows what the SERVER sent, not what survived the filter.
    expect(lastArgs()).toMatchObject({ p_before: '2026-08-01T00:00:00Z' })
  })
})
