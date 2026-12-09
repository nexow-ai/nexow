// Smoke tests for the Discover mosaic: phone-shaped cards (9:16) in an even grid, each
// filled by its post and linking to its permalink; the post's details sit on a glass
// panel (category, title, author, likes / comments / views) whose buttons never
// trigger the card link; no resize grips.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import ExploreGrid from '~/components/community/ExploreGrid.vue'
import PostAssetModal from '~/components/community/PostAssetModal.vue'
import { useMarketplacePanel } from '~/composables/ui-chrome/useMarketplacePanel'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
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
  beforeEach(() => {
    useMarketplacePanel().closeMarketItem()
  })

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

  it('opens the clicked post in the asset-first modal over the grid', async () => {
    const items = [item('a'), item('b')]
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    await wrapper.find('a[href="/p/a"]').trigger('click')
    await nextTick()
    expect(wrapper.emitted('update:focused')?.[0]).toEqual(['a'])
    // The grid stays mounted behind the modal…
    expect(wrapper.findAll('a[href^="/p/"]')).toHaveLength(2)
    // …and the full post card renders in the modal (teleported to body).
    const modalArticle = document.body.querySelector('article')
    expect(modalArticle).toBeTruthy()
    expect(modalArticle!.textContent).toContain('post a')
  })

  it('opens marketplace-backed widget posts on the listing page, not the post modal', async () => {
    useMarketplacePanel().closeMarketItem()
    const items = [item('w', {
      kind: 'widget',
      artifact: {
        kind: 'widget',
        title: 'Listed widget',
        versions: [{ id: 'v1', prompt: '', code: 'export function render(){}', createdAt: 1 }],
        activeVersionId: 'v1',
        assetId: 'listing-9'
      }
    })]
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    await wrapper.find('a[href="/p/w"]').trigger('click')
    await nextTick()
    expect(wrapper.emitted('update:focused')).toBeUndefined()
    expect(document.body.querySelector('article')).toBeNull()
    expect(useMarketplacePanel().marketItemId.value).toBe('listing-9')
    // A post is opened to use what it shares: the widget goes straight on the stage.
    expect(useMarketplacePanel().marketItemOpening.value).toEqual({ try: true, comments: false, details: false })
  })

  it('keeps your own listing-backed post in the post modal, where its pin and delete are', async () => {
    useMarketplacePanel().closeMarketItem()
    const items = [item('w', {
      kind: 'widget',
      artifact: {
        kind: 'widget',
        title: 'Listed widget',
        versions: [{ id: 'v1', prompt: '', code: 'export function render(){}', createdAt: 1 }],
        activeVersionId: 'v1',
        assetId: 'listing-9'
      }
    })]
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty', editable: true }
    })
    await wrapper.find('a[href="/p/w"]').trigger('click')
    await nextTick()
    expect(wrapper.emitted('update:focused')?.[0]).toEqual(['w'])
    expect(useMarketplacePanel().marketItemId.value).toBeNull()
  })

  it('hands the open post\'s pin and delete up with the post, closing the modal on delete', async () => {
    const items = [item('a'), item('b')]
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty', editable: true }
    })
    await wrapper.find('a[href="/p/b"]').trigger('click')
    await nextTick()
    const modal = wrapper.findComponent(PostAssetModal)
    expect(modal.props('editable')).toBe(true)
    // Your own post: no Follow button on yourself.
    expect(modal.props('showFollow')).toBe(false)

    modal.vm.$emit('pin', true)
    expect(wrapper.emitted('pin')?.[0]).toEqual([items[1], true])

    modal.vm.$emit('delete')
    await nextTick()
    expect(wrapper.emitted('delete')?.[0]).toEqual([items[1]])
    expect(wrapper.emitted('update:focused')?.at(-1)).toEqual([null])
  })

  it('pins a pin on a pinned post\'s card', async () => {
    const wrapper = await mountSuspended(ExploreGrid, {
      props: {
        items: [item('a', { pinned_at: '2026-07-02T00:00:00Z' }), item('b')],
        loading: false,
        loadingMore: false,
        done: true,
        emptyText: 'empty'
      }
    })
    const cards = wrapper.findAll('[data-testid="mosaic-card"]')
    expect(cards[0]!.find('[data-testid="mosaic-card-pinned"]').exists()).toBe(true)
    expect(cards[1]!.find('[data-testid="mosaic-card-pinned"]').exists()).toBe(false)
  })

  it('shows the empty state when there is nothing to explore', async () => {
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items: [], loading: false, loadingMore: false, done: true, emptyText: 'nothing here' }
    })
    expect(wrapper.text()).toContain('nothing here')
    expect(wrapper.findAll('a[href^="/p/"]')).toHaveLength(0)
  })

  // Same contract as the list view: the parent may hang a way out on the empty
  // state (the friends feed offers people search there).
  it('offers the empty-state action when the caller labels one', async () => {
    const wrapper = await mountSuspended(ExploreGrid, {
      props: {
        items: [], loading: false, loadingMore: false, done: true,
        emptyText: 'nothing here', emptyActionLabel: 'Find people to follow'
      }
    })
    const cta = wrapper.findAll('button').find((b) => b.text().includes('Find people to follow'))!

    expect(cta.text()).toContain('Find people to follow')
    await cta.trigger('click')
    expect(wrapper.emitted('empty-action')).toHaveLength(1)
  })

  it('lays phone-shaped cards out in an even grid, in feed order, with no resize grip', async () => {
    const items = Array.from({ length: 9 }, (_, i) => item(`p${i}`))
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    const grid = wrapper.find('[data-testid="mosaic-grid"]')
    // A narrow (unmeasured) mosaic still gets two columns.
    expect(grid.attributes('style')).toContain('repeat(2, minmax(0, 1fr))')
    const cards = grid.findAll('[data-testid="mosaic-card"]')
    expect(cards.map((c) => c.attributes('data-post-id'))).toEqual(items.map((i) => i.id))
    expect(cards[0]!.classes()).toContain('aspect-[9/16]')
    expect(wrapper.find('button[aria-label="Resize tile"]').exists()).toBe(false)
  })

  it('puts the post\'s details on the glass panel: title, author and counts', async () => {
    const items = [item('w', {
      kind: 'widget',
      body: 'A dice roller for game night',
      like_count: 5,
      comment_count: 2,
      view_count: 40,
      artifact: { kind: 'widget', title: 'Dice', versions: [], activeVersionId: null, category: 'fun' }
    })]
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    const glass = wrapper.find('[data-testid="mosaic-card-glass"]')
    expect(glass.text()).toContain('Dice')
    expect(glass.text()).toContain('A dice roller for game night')
    expect(glass.text()).toContain('user_w')
    expect(glass.text()).toContain('40')
    expect(glass.find('[data-testid="mosaic-card-category"]').text()).toContain('Fun')
  })

  it('fits a widget\'s captured picture over a blur of itself instead of cropping it', async () => {
    const items = [item('w', {
      kind: 'widget',
      artifact: { kind: 'widget', title: 'Ticker', versions: [], activeVersionId: null, thumbnail: 'data:image/png;base64,AAAA' }
    })]
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    const pictures = wrapper.findAll('img[src="data:image/png;base64,AAAA"]')
    expect(pictures).toHaveLength(2)
    expect(pictures[0]!.classes()).toContain('mosaic-backdrop')
    expect(pictures[1]!.classes()).toContain('object-contain')
  })

  it('labels a widget card with the category it was filed under', async () => {
    const items = [item('w', {
      kind: 'widget',
      artifact: { kind: 'widget', title: 'Dice', versions: [], activeVersionId: null, category: 'games' }
    })]
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    const chip = wrapper.find('[data-testid="mosaic-card-category"]')
    expect(chip.exists()).toBe(true)
    // A legacy slug shows under its catalogue category.
    expect(chip.text()).toContain('Fun')
  })

  it('leaves the chip off a widget filed under other — it would say nothing', async () => {
    const items = [item('o', {
      kind: 'widget',
      artifact: { kind: 'widget', title: 'Misc', versions: [], activeVersionId: null, category: 'other' }
    })]
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' }
    })
    expect(wrapper.find('[data-testid="mosaic-card-category"]').exists()).toBe(false)
  })

  it('sizes quote text by length and truncates with an ellipsis', async () => {
    const short = item('s', { body: 'Hi' })
    const long = item('l', { body: 'word '.repeat(80).trim() })
    const wrapper = await mountSuspended(ExploreGrid, {
      props: {
        items: [short, long],
        loading: false,
        loadingMore: false,
        done: true,
        emptyText: 'empty'
      }
    })
    const shortP = wrapper.find('a[href="/p/s"] p.font-semibold')
    const longP = wrapper.find('a[href="/p/l"] p.font-semibold')
    // Short copy reads big on any tile (2xl on a feature tile, xl on a 1×1).
    expect(shortP.classes().some((c) => c.startsWith('text-2xl') || c.startsWith('text-xl'))).toBe(true)
    expect(longP.text().endsWith('…')).toBe(true)
    expect(longP.classes().some((c) => c.startsWith('text-xs') || c.startsWith('text-sm'))).toBe(true)
  })

  it('the card\'s heart hits the interactions store, not the card link', async () => {
    const toggleLike = vi.fn(async () => ({}))
    const store = {
      isLiked: () => false,
      hasViewerReaction: () => false,
      topReactions: () => [],
      toggleLike,
      toggleReaction: vi.fn(async () => ({}))
    }
    const items = [item('a')]
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items, loading: false, loadingMore: false, done: true, emptyText: 'empty' },
      global: { provide: { [PROFILE_POST_INTERACTIONS_KEY as symbol]: store } }
    })
    const like = wrapper.find('button[aria-label="Like"]')
    expect(like.exists()).toBe(true)
    await like.trigger('click')
    expect(toggleLike).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('update:focused')).toBeUndefined()
  })
})

// Where the HOST scrolls (a profile's Posts tab), the grid must not be a scroll
// container of its own. It never scrolled there (`h-full` has nothing to resolve
// against), but it still said `overscroll-contain` — and Chrome then stops the wheel
// at the grid instead of scrolling the profile (reproduced in Chrome 145: the wheel
// over the cards moved nothing, the wheel over the hero scrolled).
describe('CommunityExploreGrid scrolling', () => {
  const mountGrid = (embedded?: boolean) => mountSuspended(ExploreGrid, {
    props: { items: [item('a')], loading: false, loadingMore: false, done: true, emptyText: 'none', embedded }
  })

  it('is its own scroller by default (the Community panel)', async () => {
    const root = (await mountGrid()).find('.explore-scroller')
    expect(root.classes()).toEqual(expect.arrayContaining(['h-full', 'overflow-y-auto', 'overscroll-contain']))
    expect(root.attributes('data-explore-scroller')).toBeDefined()
  })

  it('leaves the scrolling to the host when embedded', async () => {
    const wrapper = await mountGrid(true)
    const root = wrapper.find('.explore-scroller')
    expect(root.classes()).not.toContain('overflow-y-auto')
    expect(root.classes()).not.toContain('overscroll-contain')
    expect(root.attributes('data-explore-scroller')).toBeUndefined()
    // The shape tabs stay with the mosaic rather than pinning under the host's own bar.
    expect(wrapper.find('[data-testid="mosaic-shape-tabs"]').element.parentElement!.classList.contains('sticky')).toBe(false)
  })
})

describe('CommunityExploreGrid post shape tabs', () => {
  beforeEach(() => {
    try { localStorage.removeItem('nexow-community-post-shape') } catch { /* */ }
  })

  it('switches cards between phone (9:16) and desktop (16:9) and remembers it', async () => {
    const wrapper = await mountSuspended(ExploreGrid, {
      props: { items: [item('a'), item('b')], loading: false, loadingMore: false, done: true, emptyText: 'none' }
    })
    expect(wrapper.find('[data-testid="mosaic-card"]').classes()).toContain('aspect-[9/16]')

    await wrapper.find('[data-testid="mosaic-shape-desktop"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-testid="mosaic-card"]').classes()).toContain('aspect-video')
    expect(wrapper.find('[data-testid="mosaic-shape-desktop"]').attributes('aria-selected')).toBe('true')
    expect(localStorage.getItem('nexow-community-post-shape')).toBe('desktop')

    await wrapper.find('[data-testid="mosaic-shape-tabs"]').trigger('keydown', { key: 'ArrowLeft' })
    await nextTick()
    expect(wrapper.find('[data-testid="mosaic-card"]').classes()).toContain('aspect-[9/16]')
  })
})
