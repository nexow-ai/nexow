// CommunityYouTab: signed-out prompt, and the signed-in hero + feed/boards tab
// row with inline board creation.

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import YouTab from '~/components/community/YouTab.vue'
import { useProfileBoards } from '~/composables/account/useProfileBoards'

enableAutoUnmount(afterEach)

const { authMock, openAuthMock, state } = vi.hoisted(() => ({
  authMock: {
    isAuthenticated: { value: false },
    userId: { value: null as string | null },
    profile: { value: null as Record<string, unknown> | null }
  },
  openAuthMock: vi.fn(),
  state: {
    selectByTable: {} as Record<string, unknown[]>,
    rpcRows: [] as unknown[],
    writes: [] as Array<{ table: string, op: string }>,
    removed: [] as string[][]
  }
}))

function chain(table: string) {
  // `count: 0` rides along for the reputation strip's head-count queries.
  const result = () => Promise.resolve({ data: state.selectByTable[table] ?? [], count: 0, error: null })
  const links: Record<string, unknown> = {
    eq: () => links,
    in: () => links,
    or: () => links,
    order: () => links,
    limit: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

const client = {
  from: vi.fn((table: string) => ({
    select: () => chain(table),
    delete: () => {
      state.writes.push({ table, op: 'delete' })
      return chain(table)
    }
  })),
  rpc: vi.fn(async () => ({ data: state.rpcRows, error: null })),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn(),
  storage: {
    from: vi.fn(() => ({
      remove: async (paths: string[]) => {
        state.removed.push(paths)
        return { error: null }
      }
    }))
  }
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)
mockNuxtImport('useAuthModal', () => () => ({ openAuth: openAuthMock }))

describe('CommunityYouTab', () => {
  beforeEach(() => {
    authMock.isAuthenticated.value = false
    authMock.userId.value = null
    authMock.profile.value = null
    state.selectByTable = {}
    state.rpcRows = []
    state.writes = []
    state.removed = []
    vi.clearAllMocks()
    const store = useProfileBoards()
    store.boards.value = []
    store.itemsByBoard.value = {}
  })

  it('prompts anonymous viewers to sign in', async () => {
    const wrapper = await mountSuspended(YouTab)
    expect(wrapper.text()).toContain('Your corner of the community')
    await wrapper.find('button').trigger('click')
    expect(openAuthMock).toHaveBeenCalledWith('email')
  })

  it('signed in: renders the hero and the feed + boards tab row', async () => {
    authMock.isAuthenticated.value = true
    authMock.userId.value = 'uid-1'
    authMock.profile.value = { id: 'uid-1', username: 'ada', display_name: 'Ada', avatar_url: null, description: null, accent_color: null, banner_url: null }
    // Boards arrive through loadOwnBoards (fired by the auth watcher on mount).
    state.selectByTable.profile_boards = [{
      id: 'b1',
      profile_id: 'uid-1',
      title: 'Inspiration',
      description: null,
      visibility: 'private',
      position: 0,
      cover_url: null,
      is_featured: false,
      created_at: '2026-07-01T00:00:00Z',
      updated_at: '2026-07-01T00:00:00Z'
    }]

    const wrapper = await mountSuspended(YouTab)
    // loadOwnBoards resolves async after the auth watcher fires on mount.
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()
    expect(wrapper.text()).toContain('Ada')
    expect(wrapper.find('button[aria-label="Feed"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Inspiration"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="New board"]').exists()).toBe(true)
    // The reputation strip renders under the hero once its stats load (spans
    // supabase mocks + an IndexedDB library read — poll). Its chrome opens the
    // Badges section in this tab, so it is labelled for that, not for Account.
    await vi.waitFor(() => expect(wrapper.find('button[aria-label="Open your badges"]').exists()).toBe(true))
    expect(wrapper.text()).toContain('pts')
    // Feed tab active by default → empty activity state (mocked rpc is empty).
    expect(wrapper.text()).toContain('Your posts and interactions will show up here.')
  })

  it('opens the badges section from the strip, without leaving Community', async () => {
    authMock.isAuthenticated.value = true
    authMock.userId.value = 'uid-1'
    authMock.profile.value = { id: 'uid-1', username: 'ada', display_name: 'Ada', avatar_url: null, description: null, accent_color: null, banner_url: null }

    const wrapper = await mountSuspended(YouTab)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    await vi.waitFor(() => expect(wrapper.find('button[aria-label="Open your badges"]').exists()).toBe(true))
    await wrapper.find('button[aria-label="Open your badges"]').trigger('click')
    await nextTick()

    // The trophy case takes over the tab body: the wall's own chrome plus the
    // badges themselves. The feed is gone, so nothing navigated away — the
    // section opened right here.
    await vi.waitFor(() => expect(wrapper.text()).toContain('Storyteller'))
    expect(wrapper.find('input[aria-label="Search badges"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Your posts and interactions will show up here.')
  })

  it('filters the feed by activity kind through the profile_activity rpc', async () => {
    authMock.isAuthenticated.value = true
    authMock.userId.value = 'uid-1'
    authMock.profile.value = { id: 'uid-1', username: 'ada', display_name: 'Ada', avatar_url: null, description: null, accent_color: null, banner_url: null }

    const wrapper = await mountSuspended(YouTab)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    // The filter row renders on the feed tab, "All" selected by default.
    expect(wrapper.find('button[aria-label="All"]').exists()).toBe(true)
    client.rpc.mockClear()

    const likes = wrapper.find('button[aria-label="Likes"]')
    expect(likes.exists()).toBe(true)
    await likes.trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    expect(client.rpc).toHaveBeenCalledWith(
      'profile_activity',
      expect.objectContaining({ p_type: 'like' })
    )
    // Empty result under an active filter → the filter-specific empty state.
    expect(wrapper.text()).toContain('No activity of this kind yet.')
  })

  it('expands the profile editor full-panel — reputation, tabs and feed hide until done', async () => {
    authMock.isAuthenticated.value = true
    authMock.userId.value = 'uid-1'
    authMock.profile.value = { id: 'uid-1', username: 'ada', display_name: 'Ada', avatar_url: null, description: null, accent_color: null, banner_url: null }

    const wrapper = await mountSuspended(YouTab)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    // Before editing, the inner tab row is there.
    expect(wrapper.find('button[aria-label="Feed"]').exists()).toBe(true)

    const edit = wrapper.findAll('button').find((button) => button.text().includes('Edit profile'))
    expect(edit).toBeTruthy()
    await edit!.trigger('click')
    await nextTick()

    // Editing gets the whole panel: reputation strip, tab row, composer and feed
    // are hidden so nothing competes with the form.
    expect(wrapper.find('button[aria-label="Feed"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="New board"]').exists()).toBe(false)
    // The compact hero swapped for the expanded editor region.
    expect(wrapper.findAll('button').some((button) => button.text().includes('Edit profile'))).toBe(false)
  })

  it('lets the owner delete a post from the feed after confirming', async () => {
    authMock.isAuthenticated.value = true
    authMock.userId.value = 'uid-1'
    authMock.profile.value = { id: 'uid-1', username: 'ada', display_name: 'Ada', avatar_url: null, description: null, accent_color: null, banner_url: null }
    state.rpcRows = [{
      activity_type: 'post',
      activity_at: '2026-07-01T00:00:00Z',
      activity_id: 'act-1',
      comment_body: null,
      post_id: 'post-1',
      post_body: 'my own post',
      post_kind: 'text',
      post_created_at: '2026-07-01T00:00:00Z',
      like_count: 1,
      comment_count: 0,
      is_own_post: true,
      author_id: 'uid-1',
      author_username: 'ada',
      author_display_name: 'Ada',
      author_avatar_url: null,
      author_country_code: null,
      author_accent_color: null,
      author_profile_theme: null,
      media: [{ id: 'm1', post_id: 'post-1', profile_id: 'uid-1', url: 'u', storage_path: 'uid-1/post-1/0.jpg', media_type: 'image', position: 0, created_at: 'x' }]
    }]

    const wrapper = await mountSuspended(YouTab)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    expect(wrapper.text()).toContain('my own post')
    const remove = wrapper.find('button[aria-label="Delete post"]')
    expect(remove.exists()).toBe(true)
    await remove.trigger('click')
    await nextTick()

    // Confirm modal teleports to the body.
    expect(document.body.textContent).toContain('Delete post?')
    const confirm = [...document.body.querySelectorAll('button')]
      .find((button) => button.textContent?.trim() === 'Delete post')
    expect(confirm).toBeTruthy()
    confirm!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    expect(state.writes).toContainEqual({ table: 'profile_posts', op: 'delete' })
    expect(state.removed).toEqual([['uid-1/post-1/0.jpg']])
    expect(wrapper.text()).not.toContain('my own post')
  })
})
