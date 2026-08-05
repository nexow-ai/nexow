// Smoke tests for the TikTok-style one-post-at-a-time reels viewer: one slide
// per feed item, the like/comment/follow rail wire to the same stores the
// mosaic uses, and close/comment bubble back to the host unchanged.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import ExploreReelsView from '~/components/community/ExploreReelsView.vue'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import type { CommunityFeedItem } from '~/types/profileFeed'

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

function interactionsStore(overrides: Partial<{ isLiked: () => boolean, toggleLike: () => Promise<{ error?: string }> }> = {}) {
  return {
    isLiked: () => false,
    hasViewerReaction: () => false,
    topReactions: () => [],
    toggleLike: vi.fn(async () => ({})),
    toggleReaction: vi.fn(async () => ({})),
    ...overrides
  }
}

describe('CommunityExploreReelsView', () => {
  it('renders one full-bleed slide per item', async () => {
    const items = [item('a'), item('b', { body: 'second post' })]
    const wrapper = await mountSuspended(ExploreReelsView, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    const slides = wrapper.findAll('[data-post-id]')
    expect(slides).toHaveLength(2)
    expect(slides[0]!.attributes('data-post-id')).toBe('a')
    expect(slides[1]!.attributes('data-post-id')).toBe('b')
    expect(wrapper.text()).toContain('second post')
  })

  it('shows the empty state when there is nothing to play', async () => {
    const wrapper = await mountSuspended(ExploreReelsView, {
      props: { items: [], loading: false, loadingMore: false, done: true, emptyText: 'nothing to see' }
    })
    expect(wrapper.text()).toContain('nothing to see')
    expect(wrapper.findAll('[data-post-id]')).toHaveLength(0)
  })

  it('the like rail hits the interactions store', async () => {
    const toggleLike = vi.fn(async () => ({}))
    const store = interactionsStore({ toggleLike })
    const items = [item('a')]
    const wrapper = await mountSuspended(ExploreReelsView, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' },
      global: { provide: { [PROFILE_POST_INTERACTIONS_KEY as symbol]: store } }
    })
    const like = wrapper.find('button[aria-label="Like"]')
    expect(like.exists()).toBe(true)
    await like.trigger('click')
    expect(toggleLike).toHaveBeenCalledTimes(1)
  })

  it('emits open-post from the comment action and close from the back button', async () => {
    const items = [item('a')]
    const wrapper = await mountSuspended(ExploreReelsView, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' },
      global: { provide: { [PROFILE_POST_INTERACTIONS_KEY as symbol]: interactionsStore() } }
    })
    await wrapper.find('button[aria-label="Comment"]').trigger('click')
    expect(wrapper.emitted('open-post')?.[0]).toEqual([items[0]])

    await wrapper.find('button[aria-label="Back to grid"]').trigger('click')
    expect(wrapper.emitted('close')).toBeTruthy()
  })

  it('emits follow for authors the viewer does not follow yet', async () => {
    const items = [item('a', { following_author: false })]
    const wrapper = await mountSuspended(ExploreReelsView, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    await wrapper.find('button').element // ensure mounted
    const followButtons = wrapper.findAll('button').filter((b) => b.text() === 'Follow')
    expect(followButtons).toHaveLength(1)
    await followButtons[0]!.trigger('click')
    expect(wrapper.emitted('follow')?.[0]).toEqual([items[0]])
  })
})
