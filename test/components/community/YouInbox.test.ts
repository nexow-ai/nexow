// CommunityYouInbox: the You tab's answer surface — filters the shared
// notifications store down to comments/replies/mentions, quotes the triggering
// comment, and replies inline (threading under the notifying comment + marking
// the row read).

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import YouInbox from '~/components/community/YouInbox.vue'
import { useCommunityNotifications } from '~/composables/community/useCommunityNotifications'
import type { CommunityNotification } from '~/types/profileFeed'

enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())

const { authMock, state, fetchMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(async () => ({})),
  authMock: {
    isAuthenticated: { value: true },
    userId: { value: 'uid-1' as string | null },
    profile: { value: { id: 'uid-1', username: 'ada' } as Record<string, unknown> | null }
  },
  state: {
    selectByTable: {} as Record<string, unknown[]>,
    writes: [] as Array<{ table: string, op: string, payload?: unknown }>
  }
}))

function chain(table: string) {
  const result = () => Promise.resolve({ data: state.selectByTable[table] ?? [], error: null })
  const links: Record<string, unknown> = {
    eq: () => links,
    in: () => links,
    order: () => links,
    limit: () => links,
    lt: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

const client = {
  from: vi.fn((table: string) => ({
    select: () => chain(table),
    insert: (payload: unknown) => {
      state.writes.push({ table, op: 'insert', payload })
      const done = { data: { id: 'c-new' }, error: null }
      return { select: () => ({ single: () => Promise.resolve(done) }) }
    },
    update: (payload: unknown) => {
      state.writes.push({ table, op: 'update', payload })
      return chain(table)
    }
  })),
  rpc: vi.fn(async () => ({ data: [], error: null })),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)

function notification(patch: Partial<CommunityNotification>): CommunityNotification {
  return {
    id: 'n-1',
    recipient_id: 'uid-1',
    actor_id: 'uid-2',
    type: 'comment',
    post_id: 'p1',
    comment_id: 'c1',
    read: false,
    created_at: new Date().toISOString(),
    actor: { username: 'bob', display_name: 'Bob', avatar_url: null },
    ...patch
  } as CommunityNotification
}

describe('CommunityYouInbox', () => {
  beforeEach(() => {
    state.selectByTable = {}
    state.writes = []
    vi.clearAllMocks()
    vi.stubGlobal('$fetch', fetchMock)
    const store = useCommunityNotifications()
    store.items.value = []
    store.hasMore.value = false
  })

  it('shows only answerable rows, quoting the triggering comment', async () => {
    const store = useCommunityNotifications()
    store.items.value = [
      notification({ id: 'n-1', type: 'comment', comment_id: 'c1' }),
      notification({ id: 'n-2', type: 'like', comment_id: null })
    ]
    state.selectByTable.profile_post_comments = [{ id: 'c1', body: 'nice chart' }]

    const wrapper = await mountSuspended(YouInbox)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    expect(wrapper.text()).toContain('commented on your post')
    expect(wrapper.text()).toContain('nice chart')
    expect(wrapper.text()).not.toContain('liked your post')
  })

  it('replies inline: threads under the notifying comment and marks the row read', async () => {
    const store = useCommunityNotifications()
    store.items.value = [notification({ id: 'n-1', type: 'comment', comment_id: 'c1' })]
    state.selectByTable.profile_post_comments = [{ id: 'c1', body: 'nice chart' }]

    const wrapper = await mountSuspended(YouInbox)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    const reply = wrapper.findAll('button').find((button) => button.text().includes('Reply'))
    expect(reply).toBeTruthy()
    await reply!.trigger('click')
    await nextTick()

    // The draft opens pre-addressed to the actor.
    const input = wrapper.find('input')
    expect(input.exists()).toBe(true)
    expect((input.element as HTMLInputElement).value).toBe('@bob ')

    await input.setValue('thanks!')
    await input.trigger('keydown', { key: 'Enter' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    const insert = state.writes.find((w) => w.op === 'insert')
    expect(insert).toBeTruthy()
    expect(insert!.table).toBe('profile_post_comments')
    expect(insert!.payload).toMatchObject({ post_id: 'p1', parent_id: 'c1', body: 'thanks!' })
    // Reply marks the notification read through the shared store.
    expect(store.items.value[0]!.read).toBe(true)
    expect(state.writes).toContainEqual(expect.objectContaining({ table: 'profile_notifications', op: 'update' }))
    // The editor collapses and the row shows the answered state.
    expect(wrapper.find('input').exists()).toBe(false)
    expect(wrapper.text()).toContain('Answered')
    // No @nexow in the text: nothing to start.
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('starts the @nexow reply right away when the inline reply calls it', async () => {
    const store = useCommunityNotifications()
    // A reply from @nexow itself: the draft opens pre-addressed to it.
    store.items.value = [notification({ id: 'n-1', type: 'comment', comment_id: 'c1', actor: { username: 'nexow', display_name: 'Nexow', avatar_url: null } as CommunityNotification['actor'] })]
    state.selectByTable.profile_post_comments = [{ id: 'c1', body: 'Here is how it works.' }]

    const wrapper = await mountSuspended(YouInbox)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    const reply = wrapper.findAll('button').find((button) => button.text().includes('Reply'))
    await reply!.trigger('click')
    await nextTick()
    const input = wrapper.find('input')
    expect((input.element as HTMLInputElement).value).toBe('@nexow ')
    await input.setValue('@nexow and on mobile?')
    await input.trigger('keydown', { key: 'Enter' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(fetchMock).toHaveBeenCalledWith('/api/nexow/replies/kick', { method: 'POST', body: { commentId: 'c-new' } })
  })

  it('degrades to a top-level comment when the notifying comment was deleted', async () => {
    const store = useCommunityNotifications()
    store.items.value = [notification({ id: 'n-1', type: 'mention', comment_id: 'c-gone' })]
    state.selectByTable.profile_post_comments = []

    const wrapper = await mountSuspended(YouInbox)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    expect(wrapper.text()).toContain('This comment is no longer available.')

    const reply = wrapper.findAll('button').find((button) => button.text().includes('Reply'))
    await reply!.trigger('click')
    await nextTick()
    const input = wrapper.find('input')
    await input.setValue('over here')
    await input.trigger('keydown', { key: 'Enter' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const insert = state.writes.find((w) => w.op === 'insert')
    expect(insert!.payload).toMatchObject({ post_id: 'p1', parent_id: null, body: 'over here' })
  })
})
