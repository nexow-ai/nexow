// Smoke tests for the TikTok-style one-post-at-a-time reels viewer: it's
// scoped to visual posts (image/video/carousel/widget) — text and link posts
// never render a slide — multi-media posts get a horizontal carousel, and the
// like/comment/follow/close rail wires to the same stores the mosaic uses.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import ExploreReelsView from '~/components/community/ExploreReelsView.vue'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import type { CommunityFeedItem, ProfileFeedMedia } from '~/types/profileFeed'

enableAutoUnmount(afterEach)

function image(postId: string, id = `m-${postId}`): ProfileFeedMedia {
  return {
    id,
    post_id: postId,
    profile_id: 'a',
    url: `https://example.test/${id}.jpg`,
    storage_path: 'x',
    media_type: 'image',
    position: 0,
    created_at: '2026-07-01T00:00:00Z'
  }
}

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
    media: [image(id)],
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
  it('renders one full-bleed slide per reelable item', async () => {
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

  it('skips text and link posts — reels is visual-only', async () => {
    const items = [
      item('a'),
      item('b', { kind: 'text', media: [], body: 'just words, no picture' }),
      item('c', { kind: 'link', media: [], artifact: null })
    ]
    const wrapper = await mountSuspended(ExploreReelsView, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    const slides = wrapper.findAll('[data-post-id]')
    expect(slides).toHaveLength(1)
    expect(slides[0]!.attributes('data-post-id')).toBe('a')
    expect(wrapper.text()).not.toContain('just words, no picture')
  })

  it('renders a widget post full-bleed', async () => {
    const items = [item('w', {
      kind: 'widget',
      media: [],
      artifact: { kind: 'widget', title: 'My widget', versions: [], activeVersionId: null }
    })]
    const wrapper = await mountSuspended(ExploreReelsView, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    expect(wrapper.findAll('[data-post-id]')).toHaveLength(1)
    expect(wrapper.text()).toContain('My widget')
  })

  it('renders a carousel with a dot per media item for multi-image posts', async () => {
    const items = [item('a', { media: [image('a', 'm-a-1'), image('a', 'm-a-2'), image('a', 'm-a-3')] })]
    const wrapper = await mountSuspended(ExploreReelsView, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    expect(wrapper.findAll('img')).toHaveLength(3)
    // 3 dots, one per media item, plus the like rail's icons — scope to the slide.
    const slide = wrapper.find('[data-post-id="a"]')
    const dots = slide.findAll('.bg-white\\/30')
    expect(dots).toHaveLength(3)
  })

  it('shows the empty state once done with nothing reelable', async () => {
    const wrapper = await mountSuspended(ExploreReelsView, {
      props: { items: [], loading: false, loadingMore: false, done: true, emptyText: 'nothing to see' }
    })
    expect(wrapper.text()).toContain('nothing to see')
    expect(wrapper.findAll('[data-post-id]')).toHaveLength(0)
  })

  // Reels empties out for the same reason the list does, so it carries the same
  // way out — in its own light-on-dark skin.
  it('offers the empty-state action when the caller labels one', async () => {
    const wrapper = await mountSuspended(ExploreReelsView, {
      props: {
        items: [], loading: false, loadingMore: false, done: true,
        emptyText: 'nothing to see', emptyActionLabel: 'Find people to follow'
      }
    })
    const cta = wrapper.findAll('button').find(b => b.text().includes('Find people to follow'))

    expect(cta).toBeDefined()
    await cta!.trigger('click')
    expect(wrapper.emitted('empty-action')).toHaveLength(1)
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
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty', showClose: true },
      global: { provide: { [PROFILE_POST_INTERACTIONS_KEY as symbol]: interactionsStore() } }
    })
    await wrapper.find('button[aria-label="Comment"]').trigger('click')
    expect(wrapper.emitted('open-post')?.[0]).toEqual([items[0]])

    await wrapper.find('button[aria-label="Back to mosaic"]').trigger('click')
    expect(wrapper.emitted('close')).toBeTruthy()
  })

  // In the panel the toolbar's view switch is the way back; only a full-screen host
  // (the /community page) asks for its own button.
  it('has no back button unless the host asks for one', async () => {
    const wrapper = await mountSuspended(ExploreReelsView, {
      props: { items: [item('a')], loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    expect(wrapper.find('button[aria-label="Back to mosaic"]').exists()).toBe(false)
  })

  it('steps between posts with the up/down buttons', async () => {
    const scrolled: string[] = []
    const original = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset.postId ?? '')
    }
    try {
      const items = [item('a'), item('b'), item('c')]
      const wrapper = await mountSuspended(ExploreReelsView, {
        props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
      })
      const prev = wrapper.find('[data-testid="reels-prev"]')
      const next = wrapper.find('[data-testid="reels-next"]')
      // On the first post there is nothing above.
      expect(prev.attributes('disabled')).toBeDefined()
      expect(next.attributes('disabled')).toBeUndefined()
      await next.trigger('click')
      expect(scrolled).toEqual(['b'])
    } finally {
      HTMLElement.prototype.scrollIntoView = original
    }
  })

  it('leaves the arrow keys alone while the reader is typing in a field', async () => {
    const scrolled: string[] = []
    const original = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.dataset.postId ?? '')
    }
    const input = document.createElement('input')
    document.body.appendChild(input)
    try {
      await mountSuspended(ExploreReelsView, {
        props: { items: [item('a'), item('b')], loading: false, loadingMore: false, done: true, emptyText: 'empty' }
      })
      const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
      input.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
      expect(scrolled).toEqual([])
    } finally {
      input.remove()
      HTMLElement.prototype.scrollIntoView = original
    }
  })

  it('shows the category a widget slide was filed under', async () => {
    const items = [item('w', {
      kind: 'widget',
      media: [],
      artifact: { kind: 'widget', title: 'Order book', versions: [], activeVersionId: null, category: 'trading' }
    })]
    const wrapper = await mountSuspended(ExploreReelsView, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    expect(wrapper.find('[data-testid="reels-category"]').text()).toContain('Trading')
  })

  it('emits follow for authors the viewer does not follow yet', async () => {
    const items = [item('a', { following_author: false })]
    const wrapper = await mountSuspended(ExploreReelsView, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    const followButtons = wrapper.findAll('button').filter((b) => b.text() === 'Follow')
    expect(followButtons).toHaveLength(1)
    await followButtons[0]!.trigger('click')
    expect(wrapper.emitted('follow')?.[0]).toEqual([items[0]])
  })
})
