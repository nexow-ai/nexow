// CommunityReactionBar: the one like / comment / emoji row behind both the feed
// post card and the profile activity tile. Everything it does goes through the
// INJECTED interactions store, so the contract under test is: which control is
// offered, what it sends to that store, and what it does with the answer —
// including the two failure shapes it must tell apart ("not signed in" is the
// store's own auth prompt, anything else is a real error the user must see).

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import ReactionBar from '~/components/community/ReactionBar.vue'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  type InteractionPost
} from '~/composables/account/useProfilePostInteractions'
import { clearNotifyThrottle, registerNotifySink, type AppNotice } from '~/utils/notify'

const notices: AppNotice[] = []

interface Result { error?: string }

const state = {
  liked: false,
  chips: [] as Array<{ emoji: string, count: number }>,
  viewerReactions: new Set<string>(),
  likeResult: {} as Result,
  reactionResult: {} as Result
}

const toggleLike = vi.fn(async (_post: InteractionPost): Promise<Result> => state.likeResult)
const toggleReaction = vi.fn(async (_postId: string, _emoji: string): Promise<Result> => state.reactionResult)

const store = {
  isLiked: (_postId: string) => state.liked,
  hasViewerReaction: (_postId: string, emoji: string) => state.viewerReactions.has(emoji),
  topReactions: (_postId: string) => state.chips,
  toggleLike,
  toggleReaction
}

const post = (over: Partial<InteractionPost> = {}): InteractionPost => ({
  id: 'post-1',
  like_count: 7,
  ...over
})

function mount(props: {
  post: InteractionPost
  commentCount?: number | null
  viewCount?: number | null
  commentsActive?: boolean
  size?: 'xs' | '3xs'
  showLikeCount?: boolean
  showChips?: boolean
}, withStore = true): Promise<VueWrapper> {
  return mountSuspended(ReactionBar, {
    props,
    ...(withStore
      ? { global: { provide: { [PROFILE_POST_INTERACTIONS_KEY as symbol]: store } } }
      : {})
  }) as unknown as Promise<VueWrapper>
}

beforeEach(() => {
  state.liked = false
  state.chips = []
  state.viewerReactions = new Set()
  state.likeResult = {}
  state.reactionResult = {}
  notices.length = 0
  clearNotifyThrottle()
  // Re-bind after the notify plugin may have stolen the sink at Nuxt boot.
  registerNotifySink((notice) => { notices.push(notice) })
  vi.clearAllMocks()
})

describe('CommunityReactionBar — the like control', () => {
  it('names itself for what the tap will do, and sends the post to the store', async () => {
    const target = post()
    const wrapper = await mount({ post: target })
    const like = wrapper.find('button[aria-label="Like"]')
    expect(like.exists()).toBe(true)

    await like.trigger('click')
    expect(toggleLike).toHaveBeenCalledTimes(1)
    expect(toggleLike).toHaveBeenCalledWith(target)
  })

  it('reads "Unlike" once the viewer has already liked it', async () => {
    state.liked = true
    const wrapper = await mount({ post: post() })
    expect(wrapper.find('button[aria-label="Unlike"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Like"]').exists()).toBe(false)
    expect(wrapper.find('.is-liked').exists()).toBe(true)
  })

  it('celebrates a NEW like with the heart burst — and never on an unlike', async () => {
    const wrapper = await mount({ post: post() })
    await wrapper.find('button[aria-label="Like"]').trigger('click')
    await nextTick()
    expect(wrapper.findAll('.heart-burst')).toHaveLength(3)

    state.liked = true
    const unliking = await mount({ post: post() })
    await unliking.find('button[aria-label="Unlike"]').trigger('click')
    await nextTick()
    expect(unliking.findAll('.heart-burst')).toHaveLength(0)
  })

  it('surfaces a real like failure and skips the celebration', async () => {
    state.likeResult = { error: 'network down' }
    const wrapper = await mount({ post: post() })
    await wrapper.find('button[aria-label="Like"]').trigger('click')
    await nextTick()
    expect(notices.map((n) => n.title)).toContain('Could not update like.')
    expect(wrapper.findAll('.heart-burst')).toHaveLength(0)
  })

  it('stays quiet when the store reports the viewer is signed out', async () => {
    // The store already opened the auth modal — a red toast on top of it would
    // read as a bug rather than a prompt.
    state.likeResult = { error: 'notSignedIn' }
    const wrapper = await mount({ post: post() })
    await wrapper.find('button[aria-label="Like"]').trigger('click')
    await nextTick()
    expect(notices).toHaveLength(0)
    expect(wrapper.findAll('.heart-burst')).toHaveLength(0)
  })

  it('inlines the like count only when asked to', async () => {
    const plain = await mount({ post: post({ like_count: 42 }) })
    expect(plain.find('button[aria-label="Like"]').text()).not.toContain('42')

    const counted = await mount({ post: post({ like_count: 42 }), showLikeCount: true })
    expect(counted.find('button[aria-label="Like"]').text()).toContain('42')
  })

  it('does nothing at all without an injected store', async () => {
    const wrapper = await mount({ post: post() }, false)
    await wrapper.find('button[aria-label="Like"]').trigger('click')
    await nextTick()
    expect(toggleLike).not.toHaveBeenCalled()
    expect(wrapper.findAll('.heart-burst')).toHaveLength(0)
  })
})

describe('CommunityReactionBar — comments and reactions', () => {
  it('hides the comment toggle unless a count is supplied', async () => {
    const hidden = await mount({ post: post() })
    expect(hidden.find('button[aria-label="Comment"]').exists()).toBe(false)

    const shown = await mount({ post: post(), commentCount: 4 })
    const button = shown.find('button[aria-label="Comment"]')
    expect(button.exists()).toBe(true)
    expect(button.text()).toContain('4')
    await button.trigger('click')
    expect(shown.emitted('comments')).toHaveLength(1)
  })

  it('renders one chip per aggregated reaction and toggles the one clicked', async () => {
    state.chips = [{ emoji: '🔥', count: 3 }, { emoji: '👍', count: 1 }]
    const wrapper = await mount({ post: post() })
    const chips = wrapper.findAll('button').filter((b) => b.text().startsWith('🔥') || b.text().startsWith('👍'))
    expect(chips).toHaveLength(2)
    expect(chips[0]!.text()).toContain('3')

    await chips[0]!.trigger('click')
    expect(toggleReaction).toHaveBeenCalledWith('post-1', '🔥')
  })

  it('marks the chips the viewer is already part of', async () => {
    state.chips = [{ emoji: '🔥', count: 3 }, { emoji: '👍', count: 1 }]
    state.viewerReactions = new Set(['🔥'])
    const wrapper = await mount({ post: post() })
    const chips = wrapper.findAll('button').filter((b) => b.text().startsWith('🔥') || b.text().startsWith('👍'))
    expect(chips[0]!.classes()).toContain('bg-primary/10')
    expect(chips[1]!.classes()).not.toContain('bg-primary/10')
  })

  it('can be asked to drop the chips entirely (the compact tile look)', async () => {
    state.chips = [{ emoji: '🔥', count: 3 }]
    const wrapper = await mount({ post: post(), showChips: false })
    expect(wrapper.findAll('button').filter((b) => b.text().startsWith('🔥'))).toHaveLength(0)
  })

  it('reports a failed reaction to the user', async () => {
    state.chips = [{ emoji: '🔥', count: 3 }]
    state.reactionResult = { error: 'nope' }
    const wrapper = await mount({ post: post() })
    const chip = wrapper.findAll('button').find((b) => b.text().startsWith('🔥'))
    await chip!.trigger('click')
    await nextTick()
    expect(notices.map((n) => n.title)).toContain('Could not update reaction')
  })

  it('offers the quick emoji row behind the react button', async () => {
    const wrapper = await mount({ post: post() })
    const react = wrapper.find('button[aria-label="React"]')
    expect(react.exists()).toBe(true)
    await react.trigger('click')
    await nextTick()
    // Popover content teleports to the body.
    const quick = document.body.querySelector('button[aria-label="React with 🔥"]')
    expect(quick).toBeTruthy()
    quick!.dispatchEvent(new Event('click', { bubbles: true }))
    await nextTick()
    expect(toggleReaction).toHaveBeenCalledWith('post-1', '🔥')
  })
})

describe('CommunityReactionBar — the view count', () => {
  // Views are the one number here nobody can act on: it reports what already
  // happened. So the test is that it reads, and that it never invites a tap.
  it('shows the count with the eye icon, and offers nothing to press', async () => {
    const wrapper = await mount({ post: post(), viewCount: 42 })

    const chip = wrapper.find('[aria-label="42 views"]')
    expect(chip.exists()).toBe(true)
    expect(chip.text()).toContain('42')
    expect(chip.element.tagName).toBe('SPAN')
    expect(chip.find('button').exists()).toBe(false)
  })

  it('says "view", singular, for exactly one', async () => {
    const wrapper = await mount({ post: post(), viewCount: 1 })
    expect(wrapper.find('[aria-label="1 view"]').exists()).toBe(true)
  })

  it('compacts a big number rather than spelling it out', async () => {
    const wrapper = await mount({ post: post(), viewCount: 15400 })
    // Same formatter the marketplace cards use, so a post and a listing never
    // print the same number two different ways.
    expect(wrapper.text()).toContain('15k')
  })

  it('says nothing at all when nobody has opened the post', async () => {
    // "0 views" on something brand new is worse than no number: it reads as a
    // verdict on the post rather than as its age.
    const zero = await mount({ post: post(), viewCount: 0 })
    expect(zero.find('.i-lucide-eye').exists()).toBe(false)
    expect(zero.text()).not.toContain('0 view')

    const absent = await mount({ post: post() })
    expect(absent.find('.i-lucide-eye').exists()).toBe(false)
  })
})
