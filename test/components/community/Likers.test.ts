// CommunityLikers: the like COUNT as a button that answers "who?". It is a
// lazy two-step read (likes → profiles) whose promise is that the list is the
// most recent likers IN THAT ORDER, that a liker with no handle still shows up
// (just not as a link), and that a plain click on a liker peeks their profile
// in-app instead of navigating away. One component serves posts and comments,
// so it must also read the RIGHT table for the kind it was given.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import Likers from '~/components/community/Likers.vue'

enableAutoUnmount(afterEach)

// UPopover teleports #content; render it inline. The count button uses
// @click.stop, so open on the trigger slot click never bubbles — open when
// the default slot is mounted instead (tests click the count to "ask").
const popoverStub = {
  UPopover: {
    props: ['open'],
    emits: ['update:open'],
    template: `<div>
      <div class="likers-trigger" @click.capture="$emit('update:open', true)"><slot /></div>
      <div v-if="open" class="likers-pop"><slot name="content" /></div>
    </div>`
  }
}

interface LikeRow { profile_id: string, created_at: string }
interface ProfileRow { id: string, username: string | null, display_name: string | null, avatar_url: string | null }

const state = {
  likes: [] as LikeRow[],
  profiles: [] as ProfileRow[],
  filters: [] as Array<{ table: string, method: string, column: string, value: unknown }>,
  limits: [] as number[]
}

function rowsFor(table: string): unknown[] {
  return table === 'profiles' ? state.profiles : state.likes
}

function chain(table: string) {
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => {
      state.filters.push({ table, method: 'eq', column, value })
      return links
    },
    in: (column: string, value: unknown) => {
      state.filters.push({ table, method: 'in', column, value })
      return links
    },
    order: () => links,
    limit: (n: number) => {
      state.limits.push(n)
      return links
    },
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: rowsFor(table), error: null }).then(...args)
  }
  return links
}

const client = {
  from: vi.fn((table: string) => ({ select: () => chain(table) })),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)

const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

beforeEach(() => {
  state.likes = []
  state.profiles = []
  state.filters = []
  state.limits = []
  vi.clearAllMocks()
})

const mountLikers = (props: { kind?: 'post' | 'comment', id: string, count: number }) =>
  mountSuspended(Likers, { props: { kind: 'post', ...props }, global: { stubs: popoverStub } })

describe('CommunityLikers', () => {
  it('is inert text when nobody has liked the post', async () => {
    const wrapper = await mountLikers({ id: 'p1', count: 0 })
    expect(wrapper.text()).toBe('0')
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('turns the count into a labelled button once there are likes', async () => {
    const wrapper = await mountLikers({ id: 'p1', count: 3 })
    const button = wrapper.find('button[aria-label="Liked by"]')
    expect(button.exists()).toBe(true)
    expect(button.text()).toBe('3')
    // Nothing is fetched until it is asked for.
    expect(client.from).not.toHaveBeenCalled()
  })

  it('lists the most recent likers in like order, not in profile-query order', async () => {
    state.likes = [
      { profile_id: 'u-3', created_at: '2026-07-03T00:00:00Z' },
      { profile_id: 'u-1', created_at: '2026-07-02T00:00:00Z' },
      { profile_id: 'u-2', created_at: '2026-07-01T00:00:00Z' }
    ]
    // Deliberately scrambled: PostgREST gives no ordering guarantee on `in`.
    state.profiles = [
      { id: 'u-1', username: 'ada', display_name: 'Ada', avatar_url: null },
      { id: 'u-2', username: 'bob', display_name: null, avatar_url: null },
      { id: 'u-3', username: 'cy', display_name: 'Cy', avatar_url: null }
    ]
    const wrapper = await mountLikers({ id: 'p1', count: 3 })
    await wrapper.find('button[aria-label="Liked by"]').trigger('click')
    await settle()

    const links = wrapper.findAll('.likers-pop a[href^="/"]').map((a) => a.attributes('href'))
    expect(links).toEqual(['/cy', '/ada', '/bob'])
    const text = wrapper.find('.likers-pop').text()
    expect(text).toContain('Liked by')
    expect(text).toContain('Ada')
    // No display name falls back to the handle.
    expect(text).toContain('bob')
    // Scoped to this post, and capped.
    expect(state.filters).toContainEqual({ table: 'profile_post_likes', method: 'eq', column: 'post_id', value: 'p1' })
    expect(state.limits).toEqual([12])
  })

  it('reads the comment like table, keyed on the comment, for kind="comment"', async () => {
    state.likes = [{ profile_id: 'u-1', created_at: '2026-07-02T00:00:00Z' }]
    state.profiles = [{ id: 'u-1', username: 'ada', display_name: 'Ada', avatar_url: null }]
    const wrapper = await mountLikers({ kind: 'comment', id: 'c1', count: 1 })
    await wrapper.find('button[aria-label="Liked by"]').trigger('click')
    await settle()

    expect(wrapper.find('.likers-pop').text()).toContain('Ada')
    // Comment likes key on comment_id in their own table. Querying the post
    // shape here would answer with the wrong people rather than fail loudly.
    expect(state.filters).toContainEqual({
      table: 'profile_post_comment_likes', method: 'eq', column: 'comment_id', value: 'c1'
    })
    expect(client.from).not.toHaveBeenCalledWith('profile_post_likes')
  })

  it('says how many likers it is not showing', async () => {
    state.likes = [{ profile_id: 'u-1', created_at: '2026-07-02T00:00:00Z' }]
    state.profiles = [{ id: 'u-1', username: 'ada', display_name: 'Ada', avatar_url: null }]
    const wrapper = await mountLikers({ id: 'p1', count: 40 })
    await wrapper.find('button[aria-label="Liked by"]').trigger('click')
    await settle()
    expect(wrapper.find('.likers-pop').text()).toContain('and 39 more')
  })

  it('still shows a liker who has no public handle, but not as a link', async () => {
    state.likes = [{ profile_id: 'u-9', created_at: '2026-07-02T00:00:00Z' }]
    state.profiles = [{ id: 'u-9', username: null, display_name: null, avatar_url: null }]
    const wrapper = await mountLikers({ id: 'p1', count: 1 })
    await wrapper.find('button[aria-label="Liked by"]').trigger('click')
    await settle()
    expect(wrapper.find('.likers-pop').text()).toContain('Nexow user')
    expect(wrapper.find('.likers-pop a[href^="/"]').exists()).toBe(false)
  })

  it('drops a liker whose profile row did not come back', async () => {
    state.likes = [
      { profile_id: 'u-1', created_at: '2026-07-02T00:00:00Z' },
      { profile_id: 'u-gone', created_at: '2026-07-01T00:00:00Z' }
    ]
    state.profiles = [{ id: 'u-1', username: 'ada', display_name: 'Ada', avatar_url: null }]
    const wrapper = await mountLikers({ id: 'p1', count: 2 })
    await wrapper.find('button[aria-label="Liked by"]').trigger('click')
    await settle()
    expect(wrapper.findAll('.likers-pop a[href^="/"]')).toHaveLength(1)
    expect(wrapper.find('.likers-pop').text()).toContain('and 1 more')
  })

  it('peeks a liker in-app on a plain click and closes the list', async () => {
    state.likes = [{ profile_id: 'u-1', created_at: '2026-07-02T00:00:00Z' }]
    state.profiles = [{ id: 'u-1', username: 'ada', display_name: 'Ada', avatar_url: null }]
    const wrapper = await mountLikers({ id: 'p1', count: 1 })
    await wrapper.find('button[aria-label="Liked by"]').trigger('click')
    await settle()

    const link = wrapper.find('.likers-pop a[href="/ada"]')
    expect(link.exists()).toBe(true)
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    link.element.dispatchEvent(event)
    await settle()

    // Plain click is intercepted — no navigation — and routed to the profile peek.
    expect(event.defaultPrevented).toBe(true)
    expect(useCommunity().profilePeekHandle.value).toBe('ada')
    expect(wrapper.find('.likers-pop a[href="/ada"]').exists()).toBe(false)
  })

  it('leaves a modified click to the browser (open in a new tab)', async () => {
    state.likes = [{ profile_id: 'u-1', created_at: '2026-07-02T00:00:00Z' }]
    state.profiles = [{ id: 'u-1', username: 'ada', display_name: 'Ada', avatar_url: null }]
    const wrapper = await mountLikers({ id: 'p1', count: 1 })
    await wrapper.find('button[aria-label="Liked by"]').trigger('click')
    await settle()

    const link = wrapper.find('.likers-pop a[href="/ada"]')
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })
    link.element.dispatchEvent(event)
    await settle()
    expect(event.defaultPrevented).toBe(false)
    // The popover stays open — the click was never ours to handle.
    expect(wrapper.find('.likers-pop a[href="/ada"]').exists()).toBe(true)
  })
})
