// The live + discovery pieces of the redesigned Community surfaces:
//  - ReactionBurst: someone ELSE's reaction floats up on the post; the viewer's own
//    echo doesn't (their tap already played the bigger local burst);
//  - ReactionTray: the quick row sends the emoji it was tapped on;
//  - DiscoverToolbar: one row — the two views (Mosaic / reels), scope and New post
//    (both signed-in only);
//  - FeedFilterRail: Only widgets + the widget categories, a category implying
//    widgets, and the active #hashtag with its own ✕;
//  - FeedWidgetsSwitch: the switch the community panel moves into the toolbar row,
//    just the track (label in a tooltip) when compact;
//  - TrendingTags: the active tag stays first and clears on tap;
//  - NewPostsPill: hidden until posts wait, then says how many and reveals them.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick, ref } from 'vue'
import ReactionBurst from '~/components/community/ReactionBurst.vue'
import ReactionTray from '~/components/community/ReactionTray.vue'
import DiscoverToolbar from '~/components/community/DiscoverToolbar.vue'
import FeedFilterRail from '~/components/community/FeedFilterRail.vue'
import FeedWidgetsSwitch from '~/components/community/FeedWidgetsSwitch.vue'
import TrendingTags from '~/components/community/TrendingTags.vue'
import NewPostsPill from '~/components/community/NewPostsPill.vue'
import {
  __injectLivePayloadForTests,
  __resetCommunityLiveForTests,
  useCommunityLive
} from '~/composables/community/useCommunityLive'
import { __resetCommunityTrendingForTests, useCommunityTrending } from '~/composables/community/useCommunityTrending'

const ME = '99999999-9999-4999-8999-999999999999'
const OTHER = '44444444-4444-4444-8444-444444444444'
const POST = '11111111-1111-4111-8111-111111111111'

mockNuxtImport('useAuth', () => () => ({ userId: ref(ME), isAuthenticated: ref(true) }))

vi.mock('~/composables/community/useAuthorDirectory', () => ({
  useAuthorDirectory: () => ({
    resolve: vi.fn(async () => {}),
    profile: () => ({ id: OTHER, username: 'ana', display_name: 'Ana', avatar_url: null })
  })
}))

function reaction(actor: string, emoji = '🔥') {
  return {
    v: 1, t: 'react', p: POST, a: actor, at: 1, e: emoji,
    n: { rev: 1, like: 0, comment: 0, view: 0, install: 0, rt: 1, rc: { [emoji]: 1 } }
  }
}

beforeEach(() => {
  __resetCommunityLiveForTests()
  __resetCommunityTrendingForTests()
})

describe('CommunityReactionBurst', () => {
  it("floats someone else's reaction up on the post", async () => {
    const wrapper = await mountSuspended(ReactionBurst, { props: { postId: POST } })
    __injectLivePayloadForTests(reaction(OTHER, '🎉'))
    await nextTick()
    const particles = wrapper.findAll('.reaction-particle.is-float')
    expect(particles).toHaveLength(1)
    expect(particles[0]!.text()).toBe('🎉')
  })

  it("skips the viewer's own echo — the local burst already played", async () => {
    const wrapper = await mountSuspended(ReactionBurst, { props: { postId: POST } })
    __injectLivePayloadForTests(reaction(ME))
    await nextTick()
    expect(wrapper.findAll('.reaction-particle')).toHaveLength(0)
  })

  it('plays the big burst for a local tap: a pop plus radiating copies', async () => {
    const wrapper = await mountSuspended(ReactionBurst, { props: { postId: POST } })
    useCommunityLive().burst(POST, 'react', '😂')
    await nextTick()
    expect(wrapper.findAll('.reaction-particle.is-pop')).toHaveLength(1)
    expect(wrapper.findAll('.reaction-particle.is-burst').length).toBeGreaterThanOrEqual(5)
  })

  it('ignores events for other posts', async () => {
    const wrapper = await mountSuspended(ReactionBurst, { props: { postId: POST } })
    __injectLivePayloadForTests({ ...reaction(OTHER), p: '22222222-2222-4222-8222-222222222222' })
    await nextTick()
    expect(wrapper.findAll('.reaction-particle')).toHaveLength(0)
  })
})

describe('CommunityReactionTray', () => {
  it('sends the emoji it was tapped on', async () => {
    const wrapper = await mountSuspended(ReactionTray, { props: { postId: POST } })
    await wrapper.find('button[aria-label="React with 🔥"]').trigger('click')
    expect(wrapper.emitted('select')).toEqual([['🔥']])
  })
})

describe('CommunityDiscoverToolbar', () => {
  const base = { view: 'explore' as const, scope: 'discover' as const }

  it('switches between the two views, each one named', async () => {
    const wrapper = await mountSuspended(DiscoverToolbar, { props: { ...base } })
    const views = wrapper.findAll('[data-testid="discover-views"] button')
    expect(views.map((b) => b.attributes('aria-label'))).toEqual(['Mosaic', 'Reels'])
    expect(views.map((b) => b.text())).toEqual(['Mosaic', 'Reels'])
    const pressed = wrapper.findAll('[data-testid="discover-views"] button[aria-pressed="true"]')
    expect(pressed).toHaveLength(1)
    expect(pressed[0]!.attributes('aria-label')).toBe('Mosaic')

    await wrapper.find('button[aria-label="Reels"]').trigger('click')
    expect(wrapper.emitted('update:view')).toEqual([['reels']])
  })

  it('offers the scope, by name, only to a signed-in viewer', async () => {
    const anon = await mountSuspended(DiscoverToolbar, { props: { ...base } })
    expect(anon.find('[data-testid="discover-scope"]').exists()).toBe(false)
    const authed = await mountSuspended(DiscoverToolbar, { props: { ...base, authed: true } })
    const scopes = authed.findAll('[data-testid="discover-scope"] [data-seg-item]')
    expect(scopes.map((b) => b.attributes('aria-label'))).toEqual(['Everyone', 'Friends', 'Following'])

    await authed.find('button[aria-label="Following"]').trigger('click')
    expect(authed.emitted('update:scope')).toEqual([['following']])
  })

  // Writing a post belongs to the host's one Create action; a host without one (the
  // public page) asks for the button.
  it('carries New post only when the host asks for it', async () => {
    const plain = await mountSuspended(DiscoverToolbar, { props: { ...base, authed: true } })
    expect(plain.find('[data-testid="discover-new-post"]').exists()).toBe(false)
    const anon = await mountSuspended(DiscoverToolbar, { props: { ...base, compose: true } })
    expect(anon.find('[data-testid="discover-new-post"]').exists()).toBe(false)
    const asked = await mountSuspended(DiscoverToolbar, { props: { ...base, authed: true, compose: true } })
    expect(asked.find('[data-testid="discover-new-post"]').text()).toContain('New post')
    await asked.find('[data-testid="discover-new-post"]').trigger('click')
    expect(asked.emitted('compose')).toHaveLength(1)
  })

  it('has no filter popover — the rail under it is the one filter', async () => {
    const wrapper = await mountSuspended(DiscoverToolbar, { props: { ...base, authed: true } })
    expect(wrapper.find('button[aria-label="Filters"]').exists()).toBe(false)
  })
})

describe('CommunityFeedFilterRail', () => {
  const none = { widgetsOnly: false, category: null }

  it('toggles Only widgets', async () => {
    const wrapper = await mountSuspended(FeedFilterRail, { props: { modelValue: none } })
    await wrapper.find('[data-testid="feed-filter-widgets"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([{ widgetsOnly: true, category: null }])
  })

  it('a category implies widgets; pressing it again lifts it', async () => {
    const wrapper = await mountSuspended(FeedFilterRail, { props: { modelValue: none } })
    await wrapper.find('[data-testid="feed-filter-category-fun"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([{ widgetsOnly: false, category: 'fun' }])

    await wrapper.setProps({ modelValue: { widgetsOnly: false, category: 'fun' } })
    expect(wrapper.find('[data-testid="feed-filter-widgets"]').attributes('aria-checked')).toBe('true')
    await wrapper.find('[data-testid="feed-filter-category-fun"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[1]).toEqual([{ widgetsOnly: false, category: null }])
  })

  // The community panel's Discover: categories are picked in Search; the rail only shows
  // the one in force, so a narrowed feed always has its way out.
  it('without the category list, shows only the active category — tap lifts it', async () => {
    const bare = await mountSuspended(FeedFilterRail, { props: { modelValue: none, categories: false } })
    expect(bare.find('[data-testid^="feed-filter-category-"]').exists()).toBe(false)

    const narrowed = await mountSuspended(FeedFilterRail, {
      props: { modelValue: { widgetsOnly: true, category: 'news' }, categories: false }
    })
    const chips = narrowed.findAll('[data-testid^="feed-filter-category-"]')
    expect(chips.map((c) => c.attributes('data-testid'))).toEqual(['feed-filter-category-news'])
    await chips[0]!.trigger('click')
    expect(narrowed.emitted('update:modelValue')?.[0]).toEqual([{ widgetsOnly: true, category: null }])
  })

  it('turning Only widgets off lifts the category too', async () => {
    const wrapper = await mountSuspended(FeedFilterRail, { props: { modelValue: { widgetsOnly: true, category: 'news' } } })
    await wrapper.find('[data-testid="feed-filter-widgets"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([{ widgetsOnly: false, category: null }])
  })

  it('shows the active hashtag first, with its own way out', async () => {
    const wrapper = await mountSuspended(FeedFilterRail, { props: { modelValue: none, tag: 'btc' } })
    const tag = wrapper.find('[data-testid="feed-filter-tag"]')
    expect(tag.text()).toContain('#btc')
    await tag.trigger('click')
    expect(wrapper.emitted('clear-tag')).toHaveLength(1)
  })

  // The community panel: the switch sits in the toolbar row, so the rail is only drawn
  // while a hashtag or a category is in force.
  it('without the switch, draws nothing until a hashtag or category is in force', async () => {
    const empty = await mountSuspended(FeedFilterRail, { props: { modelValue: none, categories: false, widgets: false } })
    expect(empty.find('.feed-filter-rail').exists()).toBe(false)

    const tagged = await mountSuspended(FeedFilterRail, {
      props: { modelValue: none, categories: false, widgets: false, tag: 'btc' }
    })
    expect(tagged.find('[data-testid="feed-filter-tag"]').exists()).toBe(true)
    expect(tagged.find('[data-testid="feed-filter-widgets"]').exists()).toBe(false)
  })
})

describe('CommunityFeedWidgetsSwitch', () => {
  const none = { widgetsOnly: false, category: null }

  it('compact is just the track, named by its label', async () => {
    const wrapper = await mountSuspended(FeedWidgetsSwitch, { props: { modelValue: none, compact: true } })
    const button = wrapper.find('[data-testid="feed-filter-widgets"]')
    expect(button.text()).toBe('')
    expect(button.attributes('aria-label')).toBe('Only widgets')
    await button.trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([{ widgetsOnly: true, category: null }])
  })

  it('full shows the label', async () => {
    const wrapper = await mountSuspended(FeedWidgetsSwitch, { props: { modelValue: none } })
    const button = wrapper.find('[data-testid="feed-filter-widgets"]')
    expect(button.text()).toContain('Only widgets')
    expect(button.attributes('aria-label')).toBeUndefined()
  })
})

describe('CommunityTrendingTags', () => {
  it('renders nothing until there is something trending', async () => {
    const wrapper = await mountSuspended(TrendingTags, { props: { activeTag: null } })
    expect(wrapper.find('[role="list"]').exists()).toBe(false)
  })

  it('lists trending tags and filters by the one tapped', async () => {
    useCommunityTrending().tags.value = [
      { tag: 'btc', postCount: 5, lastUsedAt: '2026-11-12T00:00:00Z' },
      { tag: 'ai', postCount: 3, lastUsedAt: '2026-11-12T00:00:00Z' }
    ]
    const wrapper = await mountSuspended(TrendingTags, { props: { activeTag: null } })
    const chips = wrapper.findAll('[role="listitem"]')
    expect(chips.map((c) => c.text())).toEqual(['#btc5', '#ai3'])
    await chips[1]!.trigger('click')
    expect(wrapper.emitted('select')).toEqual([['ai']])
  })

  it('keeps the active tag first, and tapping it clears the filter', async () => {
    useCommunityTrending().tags.value = [{ tag: 'btc', postCount: 5, lastUsedAt: '2026-11-12T00:00:00Z' }]
    const wrapper = await mountSuspended(TrendingTags, { props: { activeTag: 'gm' } })
    const first = wrapper.findAll('[role="listitem"]')[0]!
    expect(first.text()).toContain('#gm')
    expect(first.attributes('aria-pressed')).toBe('true')
    await first.trigger('click')
    expect(wrapper.emitted('select')).toEqual([[null]])
  })
})

describe('CommunityNewPostsPill', () => {
  it('stays hidden while nothing is waiting', async () => {
    const wrapper = await mountSuspended(NewPostsPill, { props: { pending: [] } })
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('says how many posts wait and reveals them on tap', async () => {
    const wrapper = await mountSuspended(NewPostsPill, {
      props: {
        pending: [
          { id: 'a', authorId: OTHER, at: 2 },
          { id: 'b', authorId: OTHER, at: 1 }
        ]
      }
    })
    const pill = wrapper.find('button')
    expect(pill.text()).toContain('2 new posts')
    await pill.trigger('click')
    expect(wrapper.emitted('reveal')).toHaveLength(1)
  })
})
