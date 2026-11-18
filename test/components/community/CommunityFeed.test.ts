// The presentational feed list. Two things here have bitten before:
//
//   * THE SENTINEL DOES NOT EXIST AT MOUNT. It renders only once items do, which is
//     after the first load — observing once in onMounted would attach to null and
//     infinite scroll would never engage for the whole session.
//   * CLICK-TO-OPEN MUST NOT EAT REAL CLICKS. Rows carry links, buttons and menus;
//     swallowing those would break liking, following and opening a profile. A
//     modified click (⌘/ctrl/shift/alt) is a deliberate "open elsewhere" and is
//     likewise left alone.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CommunityFeed from '~/components/community/CommunityFeed.vue'
import type { CommunityFeedItem } from '~/types/profileFeed'

interface EntryLike { isIntersecting: boolean }

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = []
  observed: unknown[] = []
  unobserved: unknown[] = []
  disconnected = false
  constructor(private readonly cb: (entries: EntryLike[]) => void, readonly options?: unknown) {
    FakeIntersectionObserver.instances.push(this)
  }

  observe(el: unknown) {
    this.observed.push(el)
  }

  unobserve(el: unknown) {
    this.unobserved.push(el)
  }

  disconnect() {
    this.disconnected = true
  }

  fire(isIntersecting = true) {
    this.cb([{ isIntersecting }])
  }
}

const globals = globalThis as unknown as { IntersectionObserver: unknown }
let originalIO: unknown

beforeEach(() => {
  originalIO = globals.IntersectionObserver
  FakeIntersectionObserver.instances = []
  globals.IntersectionObserver = FakeIntersectionObserver
})

afterEach(() => {
  globals.IntersectionObserver = originalIO
})

function post(over: Partial<CommunityFeedItem> = {}): CommunityFeedItem {
  return {
    id: 'p1',
    body: 'Hello',
    created_at: '2026-08-01T10:00:00.000Z',
    author_id: 'u1',
    author_username: 'bob',
    author_display_name: 'Bob',
    author_avatar_url: null,
    author_country_code: null,
    author_accent_color: null,
    author_profile_theme: null,
    following_author: false,
    like_count: 0,
    comment_count: 0,
    liked_by_viewer: false,
    media: [],
    ...over
  } as CommunityFeedItem
}

const BASE = {
  items: [] as CommunityFeedItem[],
  loading: false,
  loadingMore: false,
  done: false,
  error: null as string | null,
  emptyText: 'Nothing here yet.'
}

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(CommunityFeed, { props: { ...BASE, ...props } })

const cards = (w: Awaited<ReturnType<typeof mount>>) => w.findAllComponents({ name: 'CommunityPostCard' })
const io = () => FakeIntersectionObserver.instances.at(-1)!

describe('CommunityFeed', () => {
  describe('what it shows', () => {
    // Skeletons rather than a spinner: the feed's shape is known before the data
    // arrives, so the layout should not jump when it does.
    it('lays out skeletons for the first load', async () => {
      const wrapper = await mount({ loading: true })

      // Ghost cards shaped like the real ones (avatar, lines, a media block).
      expect(wrapper.findAll('.feed-ghost')).toHaveLength(3)
      expect(wrapper.findAllComponents({ name: 'USkeleton' }).length).toBeGreaterThan(3)
      expect(cards(wrapper)).toHaveLength(0)
    })

    // A refresh over an existing feed must not blank it out.
    it('keeps the rendered feed while a later load runs', async () => {
      const wrapper = await mount({ loading: true, items: [post()] })

      expect(wrapper.findAllComponents({ name: 'USkeleton' })).toHaveLength(0)
      expect(cards(wrapper)).toHaveLength(1)
    })

    it('shows the caller\'s empty text', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Nothing here yet.')
    })

    // The empty state is where a viewer with no friends lands, so the parent may
    // hang a way out on it. No label, no button — the plain explanation stands.
    it('offers the caller\'s empty-state action, and emits it on click', async () => {
      const wrapper = await mount({ emptyActionLabel: 'Find people to follow' })
      const cta = wrapper.find('button')

      expect(cta.text()).toContain('Find people to follow')
      await cta.trigger('click')
      expect(wrapper.emitted('empty-action')).toHaveLength(1)
    })

    it('leaves the empty state bare when no action is offered', async () => {
      const wrapper = await mount()

      expect(wrapper.find('button').exists()).toBe(false)
    })

    // The action belongs to "nothing to show", not to "the feed broke".
    it('keeps the empty-state action out of the error card', async () => {
      const wrapper = await mount({ error: 'Network unreachable', emptyActionLabel: 'Find people to follow' })

      expect(wrapper.text()).not.toContain('Find people to follow')
    })

    it('shows an error instead of the empty state', async () => {
      const wrapper = await mount({ error: 'Network unreachable' })

      expect(wrapper.text()).toContain('Network unreachable')
      expect(wrapper.text()).not.toContain('Nothing here yet.')
    })

    // A failed page refresh on a feed that already has content should not throw
    // the content away for an error card.
    it('keeps the feed when a later page errors', async () => {
      const wrapper = await mount({ error: 'Network unreachable', items: [post()] })

      expect(cards(wrapper)).toHaveLength(1)
      expect(wrapper.text()).not.toContain('Network unreachable')
    })

    it('renders one card per item, named and interactive', async () => {
      const wrapper = await mount({ items: [post({ id: 'a' }), post({ id: 'b' })] })

      expect(cards(wrapper)).toHaveLength(2)
      expect(cards(wrapper)[0]!.props('authorName')).toBe('Bob')
      expect(cards(wrapper)[0]!.props('interactive')).toBe(true)
      expect(cards(wrapper)[0]!.props('showFollow')).toBe(true)
    })

    it('falls back to the username, then to a placeholder name', async () => {
      const wrapper = await mount({
        items: [
          post({ id: 'a', author_display_name: null }),
          post({ id: 'b', author_display_name: null, author_username: null })
        ]
      })

      expect(cards(wrapper)[0]!.props('authorName')).toBe('bob')
      expect(cards(wrapper)[1]!.props('authorName')).toBe('Nexow user')
    })

    it('tells each card whether the viewer already follows its author', async () => {
      const wrapper = await mount({ items: [post({ following_author: true })] })

      expect(cards(wrapper)[0]!.props('following')).toBe(true)
    })

    it('shows a skeleton at the foot while paging, and says so at the end', async () => {
      const paging = await mount({ items: [post()], loadingMore: true })
      expect(paging.find('[aria-busy="true"]').exists()).toBe(true)

      const ended = await mount({ items: [post()], done: true })
      expect(ended.text()).toContain("You're all caught up.")
      expect(ended.find('[aria-busy="true"]').exists()).toBe(false)
    })

    it('highlights the focused row', async () => {
      const wrapper = await mount({ items: [post({ id: 'a' }), post({ id: 'b' })], focusedId: 'b' })
      const rows = wrapper.findAll('.cursor-pointer, [class*="ring-primary"]')

      expect(rows.some(r => r.classes().includes('bg-primary/5'))).toBe(true)
      expect(wrapper.findAll('.bg-primary\\/5')).toHaveLength(1)
    })
  })

  describe('infinite scroll', () => {
    // The sentinel appears with the items, one tick after the first load — an
    // observer attached only at mount would watch nothing forever.
    it('starts observing the sentinel once items render', async () => {
      const wrapper = await mount()
      expect(io().observed).toHaveLength(0)

      await wrapper.setProps({ items: [post()] })
      expect(io().observed).toHaveLength(1)
    })

    it('asks for the next page when the sentinel comes into view', async () => {
      const wrapper = await mount({ items: [post()] })
      io().fire()

      expect(wrapper.emitted('load-more')).toHaveLength(1)
    })

    it('ignores the sentinel leaving the viewport', async () => {
      const wrapper = await mount({ items: [post()] })
      io().fire(false)

      expect(wrapper.emitted('load-more')).toBeUndefined()
    })

    // Firing again mid-page would request the same page twice and duplicate rows.
    it.each([
      ['a page is already in flight', { loadingMore: true }],
      ['the first load is still running', { loading: true }],
      ['the feed has reached its end', { done: true }]
    ])('does not ask for more while %s', async (_label, state) => {
      const wrapper = await mount({ items: [post()], ...state })
      io().fire()

      expect(wrapper.emitted('load-more')).toBeUndefined()
    })

    // Pre-loading before the sentinel is actually visible is what makes the feed
    // feel endless rather than stuttering at every page boundary.
    it('triggers ahead of the viewport edge', async () => {
      await mount({ items: [post()] })

      expect(io().options).toEqual({ rootMargin: '200px' })
    })

    it('stops observing a sentinel that was replaced', async () => {
      const wrapper = await mount({ items: [post()] })
      await wrapper.setProps({ items: [] })
      await wrapper.setProps({ items: [post()] })

      expect(io().unobserved).toHaveLength(1)
    })

    it('disconnects when the feed goes away', async () => {
      const wrapper = await mount({ items: [post()] })
      wrapper.unmount()

      expect(io().disconnected).toBe(true)
    })

    // Server-rendered or in an environment without the API: the feed still has to
    // render, just without auto-paging.
    it('renders without an IntersectionObserver at all', async () => {
      globals.IntersectionObserver = undefined
      const wrapper = await mount({ items: [post()] })

      expect(cards(wrapper)).toHaveLength(1)
    })
  })

  describe('opening a post', () => {
    it('does nothing on click unless the list is selectable', async () => {
      const wrapper = await mount({ items: [post()] })
      await wrapper.find('div > div').trigger('click')

      expect(wrapper.emitted('open-post')).toBeUndefined()
    })

    it('opens the clicked post in place', async () => {
      const p = post()
      const wrapper = await mount({ items: [p], selectable: true })
      await wrapper.find('.cursor-pointer').trigger('click')

      expect(wrapper.emitted('open-post')).toEqual([[p]])
    })

    // ⌘-click is "open in a new tab"; hijacking it would break the one gesture
    // people use to keep the feed open.
    it.each(['metaKey', 'ctrlKey', 'shiftKey', 'altKey'] as const)('leaves a %s click alone', async (key) => {
      const wrapper = await mount({ items: [post()], selectable: true })
      await wrapper.find('.cursor-pointer').trigger('click', { [key]: true })

      expect(wrapper.emitted('open-post')).toBeUndefined()
    })

    // Everything interactive inside a card — like, follow, the author link, a
    // menu — must keep its own click.
    it.each([
      ['a link', '<a href="#">x</a>'],
      ['a button', '<button>x</button>'],
      ['an input', '<input>'],
      ['a textarea', '<textarea></textarea>'],
      ['a menu', '<div role="menu"><span id="inner">x</span></div>']
    ])('leaves a click on %s to the card', async (_label, html) => {
      const wrapper = await mount({ items: [post()], selectable: true })
      const row = wrapper.find('.cursor-pointer')
      row.element.insertAdjacentHTML('beforeend', html)

      const target = row.element.lastElementChild!.querySelector('#inner') ?? row.element.lastElementChild!
      target.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      expect(wrapper.emitted('open-post')).toBeUndefined()
    })
  })

  it('passes a follow up to the parent, which owns the graph', async () => {
    const p = post()
    const wrapper = await mount({ items: [p] })

    cards(wrapper)[0]!.vm.$emit('follow')
    expect(wrapper.emitted('follow')).toEqual([[p]])
  })
})
