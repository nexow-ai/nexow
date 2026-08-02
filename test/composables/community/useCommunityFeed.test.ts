// @vitest-environment node
//
// useCommunityFeed — the arguments it sends to the community_feed RPC.
//
// Every filter in the Community feed is ultimately one parameter on one RPC
// call, so the contract worth pinning is what ends up in that argument object
// for a given UI state. These cases cover the contact-tag filter (the viewer's
// own labels on their contacts) and the invariant that keeps it honest: a
// contact tag outside the Contacts scope would narrow the feed by a row the
// viewer can no longer see, so leaving the scope has to clear it. They also
// pin the neighbouring arguments the tag has to compose with — Marketplace
// forcing kind=widget, the hashtag filter, the media-type mapping — because a
// new parameter is exactly the kind of change that quietly reshapes those.

import { describe, it, expect, beforeEach, vi } from 'vitest'

interface RpcCall { fn: string, args: Record<string, unknown> }

const state = {
  calls: [] as RpcCall[],
  rows: [] as Record<string, unknown>[]
}

const client = {
  rpc: vi.fn((fn: string, args: Record<string, unknown>) => {
    state.calls.push({ fn, args })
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

async function feedStore() {
  const { useCommunityFeed } = await import('~/composables/community/useCommunityFeed')
  return useCommunityFeed()
}

/** The arguments of the most recent community_feed call. */
function lastArgs(): Record<string, unknown> {
  return state.calls.at(-1)!.args
}

/** A feed row with every column the RPC returns, so toItem has nothing to guess. */
function post(id: string, createdAt: string): Record<string, unknown> {
  return {
    id, profile_id: 'u1', body: 'hi', kind: 'text', artifact: null,
    visibility: 'public', created_at: createdAt, updated_at: createdAt,
    like_count: 0, comment_count: 0, install_count: 0,
    author_username: 'ada', author_display_name: 'Ada', author_avatar_url: null,
    author_country_code: null, author_accent_color: null, author_profile_theme: null,
    liked_by_viewer: false, following_author: false, media: []
  }
}

describe('useCommunityFeed contact tag filter', () => {
  beforeEach(() => {
    state.calls = []
    state.rows = []
    vi.clearAllMocks()
  })

  it('sends no contact tag by default', async () => {
    const feed = await feedStore()

    await feed.loadInitial('discover')

    expect(feed.contactTag.value).toBeNull()
    expect(lastArgs()).toMatchObject({ p_mode: 'discover', p_contact_tag: null })
  })

  it('setContactTag switches to the contacts scope and narrows by the tag', async () => {
    const feed = await feedStore()
    await feed.loadInitial('discover')

    await feed.setContactTag('friend')

    expect(feed.mode.value).toBe('contacts')
    expect(feed.contactTag.value).toBe('friend')
    // Both predicates travel together: the scope AND the label.
    expect(lastArgs()).toMatchObject({ p_mode: 'contacts', p_contact_tag: 'friend' })
  })

  it('keeps the tag across a post-type filter change within the scope', async () => {
    const feed = await feedStore()
    await feed.setContactTag('family')

    await feed.setFilter('image')

    expect(feed.contactTag.value).toBe('family')
    expect(lastArgs()).toMatchObject({
      p_mode: 'contacts',
      p_contact_tag: 'family',
      p_media_type: 'image'
    })
  })

  it('drops the tag on the way out of the Contacts scope', async () => {
    const feed = await feedStore()
    await feed.setContactTag('work')

    await feed.loadInitial('discover')

    // Not merely unsent — cleared, so the chip row can't keep showing it active.
    expect(feed.contactTag.value).toBeNull()
    expect(lastArgs()).toMatchObject({ p_mode: 'discover', p_contact_tag: null })
  })

  it('clearing the tag stays in the Contacts scope', async () => {
    const feed = await feedStore()
    await feed.setContactTag('friend')

    await feed.setContactTag(null)

    expect(feed.mode.value).toBe('contacts')
    expect(feed.contactTag.value).toBeNull()
    expect(lastArgs()).toMatchObject({ p_mode: 'contacts', p_contact_tag: null })
  })

  it('re-selecting the same tag does not refetch', async () => {
    const feed = await feedStore()
    await feed.setContactTag('friend')
    const before = state.calls.length

    await feed.setContactTag('friend')

    expect(state.calls).toHaveLength(before)
  })

  it('paginates with the tag still applied, so page 2 matches page 1', async () => {
    const feed = await feedStore()
    // A full page, so the feed believes there is more to fetch.
    state.rows = Array.from({ length: 20 }, (_, i) => post(`p${i}`, `2026-08-${String(20 - i).padStart(2, '0')}T00:00:00Z`))
    await feed.setContactTag('team')

    await feed.loadMore()

    expect(lastArgs()).toMatchObject({
      p_mode: 'contacts',
      p_contact_tag: 'team',
      // Keyset cursor: the oldest row of the page just shown.
      p_before: '2026-08-01T00:00:00Z'
    })
  })

  it('Marketplace forces widgets and carries neither the hashtag nor the contact tag', async () => {
    const feed = await feedStore()
    await feed.setTag('nexow')
    await feed.setContactTag('friend')

    await feed.loadInitial('marketplace')

    expect(lastArgs()).toMatchObject({
      // Marketplace is Discover restricted to widgets, not its own server mode.
      p_mode: 'discover',
      p_kind: 'widget',
      p_media_type: null,
      p_tag: null,
      p_contact_tag: null
    })
  })

  it('maps the post-type filter onto kind vs media_type the way the RPC expects', async () => {
    const feed = await feedStore()

    await feed.loadInitial('discover', 'widget')
    expect(lastArgs()).toMatchObject({ p_kind: 'widget', p_media_type: null })

    await feed.setFilter('video')
    expect(lastArgs()).toMatchObject({ p_kind: null, p_media_type: 'video' })

    await feed.setFilter('all')
    expect(lastArgs()).toMatchObject({ p_kind: null, p_media_type: null })
  })
})
