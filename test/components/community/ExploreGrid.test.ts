// Smoke tests for the Explore mosaic: tile kinds render from feed items and
// each tile links to its post permalink.

import { describe, it, expect, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import ExploreGrid from '~/components/community/ExploreGrid.vue'
import type { CommunityFeedItem } from '~/types/profileFeed'

// The anchored-post jump runs on a 60ms timer that touches `document`. The component
// clears it in onBeforeUnmount — but a wrapper left mounted at the end of the file
// never gets there, so the timer fires AFTER vitest tears the environment down and
// throws "document is not defined" as an unhandled error that fails the whole run
// (attributed to whichever file happened to be running at the time).
enableAutoUnmount(afterEach)

function item(id: string, over: Partial<CommunityFeedItem> = {}): CommunityFeedItem {
  return {
    id,
    profile_id: `author-${id}`,
    body: `post ${id}`,
    kind: 'text',
    artifact: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    like_count: 2,
    comment_count: 1,
    install_count: 0,
    author_username: `user_${id}`,
    author_display_name: null,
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

const media = (postId: string) => [{
  id: `m-${postId}`,
  post_id: postId,
  profile_id: 'a',
  url: 'https://example.test/img.jpg',
  storage_path: 'x',
  media_type: 'image' as const,
  position: 0,
  created_at: '2026-07-01T00:00:00Z'
}]

describe('CommunityExploreGrid', () => {
  it('renders one permalink tile per item, typed by content', async () => {
    const items = [
      item('a', { media: media('a') }),
      item('b', {
        kind: 'widget',
        artifact: { kind: 'widget', title: 'My widget', versions: [], activeVersionId: null }
      }),
      item('c', { body: 'plain text post' })
    ]
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    const tiles = wrapper.findAll('a[href^="/p/"]')
    expect(tiles).toHaveLength(3)
    expect(wrapper.find('img[src="https://example.test/img.jpg"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('My widget')
    expect(wrapper.text()).toContain('plain text post')
    expect(wrapper.text()).toContain('user_c')
  })

  it('opens the endless sub-feed on tile click and returns via the back bar', async () => {
    const items = [item('a'), item('b')]
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    await wrapper.find('a[href="/p/a"]').trigger('click')
    expect(wrapper.emitted('update:focused')?.[0]).toEqual(['a'])
    // Sub-feed renders full post cards instead of mosaic tiles.
    expect(wrapper.findAll('article')).toHaveLength(2)

    const back = wrapper.findAll('button').find((b) => b.text().includes('Discover'))
    expect(back).toBeTruthy()
    await back!.trigger('click')
    expect(wrapper.findAll('article')).toHaveLength(0)
    expect(wrapper.findAll('a[href^="/p/"]').length).toBeGreaterThan(0)
  })

  it('shows the empty state when there is nothing to explore', async () => {
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items: [], loading: false, loadingMore: false, done: true, emptyText: 'nothing here' }
    })
    expect(wrapper.text()).toContain('nothing here')
    expect(wrapper.findAll('a[href^="/p/"]')).toHaveLength(0)
  })
})
