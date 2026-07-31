// CommunityReactionPeople: the hover card behind a reaction chip. It must stay
// out of the way — the chip it wraps keeps its own click (toggling the
// reaction) — and only when hovered does it pay for the two-step read of who
// reacted WITH THIS EMOJI (both filters matter; without the emoji filter the
// card would show everyone who reacted with anything).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, type VueWrapper } from '@vue/test-utils'
import ReactionPeople from '~/components/community/ReactionPeople.vue'

enableAutoUnmount(afterEach)

interface ReactionRow { profile_id: string, created_at: string }
interface ProfileRow { id: string, username: string | null, display_name: string | null, avatar_url: string | null }

const state = {
  reactions: [] as ReactionRow[],
  profiles: [] as ProfileRow[],
  filters: [] as Array<{ table: string, column: string, value: unknown }>
}

function chain(table: string) {
  const links: Record<string, unknown> = {
    eq: (column: string, value: unknown) => {
      state.filters.push({ table, column, value })
      return links
    },
    in: (column: string, value: unknown) => {
      state.filters.push({ table, column, value })
      return links
    },
    order: () => links,
    limit: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({
        data: table === 'profile_post_reactions' ? state.reactions : state.profiles,
        error: null
      }).then(...args)
  }
  return links
}

const client = {
  from: vi.fn((table: string) => ({ select: () => chain(table) })),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)

const chip = '<button type="button" class="chip">🔥 3</button>'

function mount(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  return mountSuspended(ReactionPeople, {
    props: { postId: 'p1', emoji: '🔥', count: 3, ...props },
    slots: { default: chip }
  }) as unknown as Promise<VueWrapper>
}

/** Hover the chip and wait past the 300ms open delay. */
async function hover(wrapper: VueWrapper) {
  await wrapper.find('button.chip').trigger('pointerenter')
  await new Promise((resolve) => setTimeout(resolve, 450))
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

beforeEach(() => {
  state.reactions = []
  state.profiles = []
  state.filters = []
  vi.clearAllMocks()
})

describe('CommunityReactionPeople', () => {
  it('renders the chip it wraps and reads nothing until hovered', async () => {
    const wrapper = await mount()
    expect(wrapper.find('button.chip').exists()).toBe(true)
    expect(wrapper.text()).toContain('🔥')
    expect(client.from).not.toHaveBeenCalled()
  })

  it('names the emoji and lists who used it, in reaction order', async () => {
    state.reactions = [
      { profile_id: 'u-2', created_at: '2026-07-03T00:00:00Z' },
      { profile_id: 'u-1', created_at: '2026-07-02T00:00:00Z' }
    ]
    state.profiles = [
      { id: 'u-1', username: 'ada', display_name: 'Ada', avatar_url: null },
      { id: 'u-2', username: 'bob', display_name: 'Bob', avatar_url: null }
    ]
    const wrapper = await mount()
    await hover(wrapper)

    const text = document.body.textContent ?? ''
    expect(text).toContain('Reacted with 🔥')
    expect(text).toContain('Bob')
    expect(text).toContain('Ada')
    const links = [...document.body.querySelectorAll('a[href^="/"]')].map((a) => a.getAttribute('href'))
    expect(links).toEqual(['/bob', '/ada'])
  })

  it('asks for this post AND this emoji', async () => {
    state.reactions = [{ profile_id: 'u-1', created_at: '2026-07-02T00:00:00Z' }]
    state.profiles = [{ id: 'u-1', username: 'ada', display_name: 'Ada', avatar_url: null }]
    const wrapper = await mount({ emoji: '🎉' })
    await hover(wrapper)

    expect(state.filters).toContainEqual({ table: 'profile_post_reactions', column: 'post_id', value: 'p1' })
    expect(state.filters).toContainEqual({ table: 'profile_post_reactions', column: 'emoji', value: '🎉' })
  })

  it('counts the reactors it could not fit', async () => {
    state.reactions = [{ profile_id: 'u-1', created_at: '2026-07-02T00:00:00Z' }]
    state.profiles = [{ id: 'u-1', username: 'ada', display_name: 'Ada', avatar_url: null }]
    const wrapper = await mount({ count: 30 })
    await hover(wrapper)
    expect(document.body.textContent).toContain('and 29 more')
  })

  it('shows a handle-less reactor as plain text, not a dead link', async () => {
    state.reactions = [{ profile_id: 'u-9', created_at: '2026-07-02T00:00:00Z' }]
    state.profiles = [{ id: 'u-9', username: null, display_name: null, avatar_url: null }]
    const wrapper = await mount({ count: 1 })
    await hover(wrapper)
    expect(document.body.textContent).toContain('Nexow user')
    expect(document.body.querySelector('a[href^="/"]')).toBeNull()
  })

  it('peeks a reactor in-app on a plain click', async () => {
    state.reactions = [{ profile_id: 'u-1', created_at: '2026-07-02T00:00:00Z' }]
    state.profiles = [{ id: 'u-1', username: 'zoe', display_name: 'Zoe', avatar_url: null }]
    const wrapper = await mount({ count: 1 })
    await hover(wrapper)

    const link = document.body.querySelector('a[href="/zoe"]') as HTMLAnchorElement
    expect(link).toBeTruthy()
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    link.dispatchEvent(event)
    await nextTick()
    expect(event.defaultPrevented).toBe(true)
    expect(useCommunity().profilePeekHandle.value).toBe('zoe')
  })
})
