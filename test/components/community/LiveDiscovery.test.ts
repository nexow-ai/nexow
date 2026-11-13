// The live + discovery pieces of the redesigned Community surfaces:
//  - ReactionBurst: someone ELSE's reaction floats up on the post; the viewer's own
//    echo doesn't (their tap already played the bigger local burst);
//  - ReactionTray: the quick row sends the emoji it was tapped on;
//  - DiscoverToolbar: one row — view switch, scope (signed-in only), filters with
//    a count badge;
//  - TrendingTags: the active tag stays first and clears on tap;
//  - NewPostsPill: hidden until posts wait, then says how many and reveals them.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick, ref } from 'vue'
import ReactionBurst from '~/components/community/ReactionBurst.vue'
import ReactionTray from '~/components/community/ReactionTray.vue'
import DiscoverToolbar from '~/components/community/DiscoverToolbar.vue'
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
  const base = { view: 'explore' as const, scope: 'discover' as const, kinds: [] }

  it('switches views from one row of icon buttons', async () => {
    const wrapper = await mountSuspended(DiscoverToolbar, { props: { ...base } })
    const pressed = wrapper.findAll('[role="group"] button[aria-pressed="true"]')
    expect(pressed).toHaveLength(1)
    expect(pressed[0]!.attributes('aria-label')).toBe('Mosaic')

    await wrapper.find('button[aria-label="Feed"]').trigger('click')
    expect(wrapper.emitted('update:view')).toEqual([['feed']])
  })

  it('offers the scope only to a signed-in viewer', async () => {
    const anon = await mountSuspended(DiscoverToolbar, { props: { ...base } })
    expect(anon.find('button[aria-label="Feed scope"]').exists()).toBe(false)
    const authed = await mountSuspended(DiscoverToolbar, { props: { ...base, authed: true } })
    expect(authed.find('button[aria-label="Feed scope"]').text()).toContain('Everyone')
  })

  it('badges the filter button with how many filters are on', async () => {
    const wrapper = await mountSuspended(DiscoverToolbar, {
      props: { ...base, kinds: ['image', 'video'], friendTag: 'family' }
    })
    expect(wrapper.find('button[aria-label="Filters"]').text()).toContain('3')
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
