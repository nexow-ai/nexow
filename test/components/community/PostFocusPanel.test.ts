// CommunityPostFocusPanel: the full post surface used by the Explore modal and
// the Feed Discover sidebar. Its reason to exist is the cheap path — when the
// caller already has the feed row, the panel must render it WITHOUT a round
// trip, and only fall back to fetching by id for deep links and search hits.
// That fork (and the identity checks that guard it) is what these tests hold.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, type VueWrapper } from '@vue/test-utils'
import PostFocusPanel from '~/components/community/PostFocusPanel.vue'
import type { CommunityFeedItem } from '~/types/profileFeed'

enableAutoUnmount(afterEach)

const state = {
  post: null as Record<string, unknown> | null,
  author: null as Record<string, unknown> | null,
  media: [] as Array<Record<string, unknown>>,
  rows: {} as Record<string, unknown[]>,
  gate: null as Promise<void> | null,
  openGate: null as (() => void) | null
}

function hold() {
  state.gate = new Promise<void>((resolve) => { state.openGate = resolve })
}

function release() {
  state.openGate?.()
  state.gate = null
  state.openGate = null
}

async function settleQuery() {
  if (state.gate) await state.gate
}

function chain(table: string) {
  const links: Record<string, unknown> = {
    eq: () => links,
    in: () => links,
    order: () => links,
    limit: () => links,
    maybeSingle: async () => {
      await settleQuery()
      return { data: table === 'profile_posts' ? state.post : state.author, error: null }
    },
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      settleQuery()
        .then(() => ({
          data: table === 'profile_post_media' ? state.media : (state.rows[table] ?? []),
          error: null
        }))
        .then(...args)
  }
  return links
}

/** Every select issued, as [table, columns] — the interactions store reads the
 *  counter columns of profile_posts, which is not fetching the post. */
const selects: Array<[string, string | undefined]> = []

const client = {
  from: vi.fn((table: string) => ({
    select: (columns?: string) => {
      selects.push([table, columns])
      return chain(table)
    },
    insert: async () => ({ error: null }),
    delete: () => chain(table),
    update: () => chain(table)
  })),
  rpc: vi.fn(async () => ({ data: null, error: null })),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)

function feedItem(over: Partial<CommunityFeedItem> = {}): CommunityFeedItem {
  return {
    id: 'p-1',
    profile_id: 'u-1',
    body: 'straight from the feed window',
    kind: 'text',
    artifact: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    like_count: 2,
    comment_count: 1,
    install_count: 0,
    author_username: 'ada',
    author_display_name: 'Ada Lovelace',
    author_avatar_url: null,
    author_country_code: null,
    author_accent_color: null,
    author_profile_theme: null,
    liked_by_viewer: false,
    following_author: false,
    media: [],
    ...over
  } as CommunityFeedItem
}

function postRow(over: Record<string, unknown> = {}) {
  return {
    id: 'p-1',
    profile_id: 'u-1',
    body: 'fetched by id',
    kind: 'text',
    artifact: null,
    visibility: 'public',
    like_count: 0,
    comment_count: 0,
    install_count: 0,
    pinned_at: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    ...over
  }
}

function authorRow(over: Record<string, unknown> = {}) {
  return {
    id: 'u-1',
    username: 'bob',
    display_name: 'Bob Fetched',
    avatar_url: null,
    country_code: 'ES',
    accent_color: '#ff0000',
    show_country_on_posts: true,
    show_accent_on_posts: true,
    profile_theme: null,
    ...over
  }
}

const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

function mount(props: {
  postId: string
  feedItem?: CommunityFeedItem | null
  showFollow?: boolean
}): Promise<VueWrapper> {
  return mountSuspended(PostFocusPanel, { props }) as unknown as Promise<VueWrapper>
}

const buttonWith = (wrapper: VueWrapper, label: string) =>
  wrapper.findAll('button').find((b) => b.text().includes(label))

beforeEach(() => {
  selects.length = 0
  state.post = postRow()
  state.author = authorRow()
  state.media = []
  state.rows = {}
  state.gate = null
  state.openGate = null
  vi.clearAllMocks()
})

describe('CommunityPostFocusPanel — chrome', () => {
  it('titles itself and offers close plus a permalink escape hatch', async () => {
    const wrapper = await mount({ postId: 'p-1', feedItem: feedItem() })
    expect(wrapper.text()).toContain('Post')

    const links = wrapper.findAll('a[href="/p/p-1"]')
    // Wide viewport labelled link + square icon for phones (UButton may also
    // wrap an inner anchor; assert at least the two chrome escapes).
    expect(links.length).toBeGreaterThanOrEqual(2)

    await buttonWith(wrapper, 'Close')!.trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})

describe('CommunityPostFocusPanel — the in-feed fast path', () => {
  it('renders a supplied feed row without fetching the post', async () => {
    const wrapper = await mount({ postId: 'p-1', feedItem: feedItem() })
    await settle()
    expect(wrapper.text()).toContain('straight from the feed window')
    expect(wrapper.text()).toContain('Ada Lovelace')
    expect(selects).not.toContainEqual(['profile_posts', '*'])
  })

  it('ignores a feed row that belongs to a different post', async () => {
    const wrapper = await mount({ postId: 'p-1', feedItem: feedItem({ id: 'other', body: 'wrong post' }) })
    await settle()
    expect(wrapper.text()).not.toContain('wrong post')
    expect(wrapper.text()).toContain('fetched by id')
    expect(client.from).toHaveBeenCalledWith('profile_posts')
  })

  it('offers Follow for a feed row and hands the row back on click', async () => {
    const item = feedItem()
    const wrapper = await mount({ postId: 'p-1', feedItem: item, showFollow: true })
    await settle()
    const follow = buttonWith(wrapper, 'Follow')
    expect(follow).toBeTruthy()
    await follow!.trigger('click')
    expect(wrapper.emitted('follow')).toEqual([[item]])
  })

  it('reads "Following" when the viewer already follows the author', async () => {
    const wrapper = await mount({
      postId: 'p-1',
      feedItem: feedItem({ following_author: true }),
      showFollow: true
    })
    await settle()
    expect(buttonWith(wrapper, 'Following')).toBeTruthy()
  })

  it('leaves the follow button out unless the caller asks for it', async () => {
    const wrapper = await mount({ postId: 'p-1', feedItem: feedItem() })
    await settle()
    expect(buttonWith(wrapper, 'Follow')).toBeUndefined()
  })
})

describe('CommunityPostFocusPanel — the fetch fallback', () => {
  it('loads the post and its author when there is no feed row', async () => {
    const wrapper = await mount({ postId: 'p-1' })
    await settle()
    expect(wrapper.text()).toContain('fetched by id')
    expect(wrapper.text()).toContain('Bob Fetched')
    expect(wrapper.text()).toContain('@bob')
  })

  it('spins while the fetch is in flight', async () => {
    hold()
    const wrapper = await mount({ postId: 'p-1' })
    await nextTick()
    expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true)
    release()
    await settle()
    expect(wrapper.find('[aria-busy="true"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('fetched by id')
  })

  it('says the post is gone when the fetch comes back empty', async () => {
    state.post = null
    const wrapper = await mount({ postId: 'missing' })
    await settle()
    expect(wrapper.text()).toContain("This post doesn't exist or was deleted.")
    expect(wrapper.find('article').exists()).toBe(false)
  })

  it('refetches when the panel is pointed at another post', async () => {
    const wrapper = await mount({ postId: 'p-1' })
    await settle()
    expect(wrapper.text()).toContain('fetched by id')

    state.post = postRow({ id: 'p-2', body: 'the next one' })
    state.author = authorRow({ display_name: 'Someone Else' })
    await wrapper.setProps({ postId: 'p-2' })
    await settle()
    expect(wrapper.text()).toContain('the next one')
    expect(wrapper.text()).toContain('Someone Else')
  })
})
