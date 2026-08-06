// AccountProfileTab: the signed-out prompt, and the signed-in profile surface —
// the public hero + public tab set, plus the owner-only tabs and the in-place
// profile editor.

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import ProfileTab from '~/components/account/ProfileTab.vue'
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
  // `count: 0` rides along for the hero/reputation head-count queries.
  const result = () => Promise.resolve({ data: state.selectByTable[table] ?? [], count: 0, error: null })
  const links: Record<string, unknown> = {
    eq: () => links,
    in: () => links,
    or: () => links,
    order: () => links,
    limit: () => links,
    maybeSingle: () => result(),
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

const OWNER = {
  id: 'uid-1',
  username: 'ada',
  display_name: 'Ada',
  avatar_url: null,
  description: null,
  accent_color: null,
  banner_url: null,
  country_code: null,
  show_country_on_posts: true,
  show_accent_on_posts: true
}

function signIn() {
  authMock.isAuthenticated.value = true
  authMock.userId.value = 'uid-1'
  authMock.profile.value = { ...OWNER }
}

/** Mount, then let the snapshot fetch, the board load and the feed read settle. */
async function mountProfileTab() {
  const wrapper = await mountSuspended(ProfileTab)
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
  return wrapper
}

describe('AccountProfileTab', () => {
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
    const wrapper = await mountSuspended(ProfileTab)
    expect(wrapper.text()).toContain('Your profile')
    await wrapper.find('button').trigger('click')
    expect(openAuthMock).toHaveBeenCalledWith('email')
  })

  it('signed in: the public hero and the public tab set, plus the owner tabs', async () => {
    signIn()
    const wrapper = await mountProfileTab()

    // The same hero the public page shows: identity + social counts.
    expect(wrapper.text()).toContain('Ada')
    expect(wrapper.text()).toContain('@ada')
    expect(wrapper.text()).toContain('followers')

    // The public tab set, in the public order…
    for (const label of ['Posts', 'Widgets', 'Activity', 'Boards', 'Replies', 'Likes']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(true)
    }
    // …then the owner surfaces that have no public equivalent. Badges is one of
    // them by necessity: reputation is computed from data only the owner can read.
    for (const label of ['Inbox', 'Requests', 'Saved', 'Badges']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(true)
    }
    // The merged-activity filter row is gone — Posts/Replies/Likes are tabs now.
    expect(wrapper.find('button[aria-label="All"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="New board"]').exists()).toBe(true)

    // Posts is the landing tab: the owner's empty-feed prompt.
    expect(wrapper.text()).toContain('Your public feed is empty')

    // The reputation strip still sits under the hero (spans supabase mocks + an
    // IndexedDB library read — poll). Its chrome opens the Badges tab of this same
    // surface, so it is labelled for that rather than for the Account panel.
    await vi.waitFor(() => expect(wrapper.find('button[aria-label="Open your badges"]').exists()).toBe(true))
    expect(wrapper.text()).toContain('pts')
  })

  it('opens the badges wall from the strip, without leaving Profile', async () => {
    signIn()
    const wrapper = await mountProfileTab()

    await vi.waitFor(() => expect(wrapper.find('button[aria-label="Open your badges"]').exists()).toBe(true))
    await wrapper.find('button[aria-label="Open your badges"]').trigger('click')
    await nextTick()

    // The trophy case takes over the tab body: the wall's own chrome plus the
    // badges themselves. The feed is gone, so nothing navigated away — the
    // section opened right here.
    await vi.waitFor(() => expect(wrapper.text()).toContain('Storyteller'))
    expect(wrapper.find('input[aria-label="Search badges"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Your public feed is empty')
  })

  it('lists the owner boards under the Boards tab, private ones included', async () => {
    signIn()
    const board = (id: string, title: string, visibility: string) => ({
      id,
      profile_id: 'uid-1',
      title,
      description: null,
      visibility,
      position: 0,
      cover_url: null,
      is_featured: false,
      created_at: '2026-07-01T00:00:00Z',
      updated_at: '2026-07-01T00:00:00Z'
    })
    state.selectByTable.profile_boards = [
      board('b1', 'Inspiration', 'private'),
      board('b2', 'Références', 'public')
    ]

    const wrapper = await mountProfileTab()
    await wrapper.find('button[aria-label="Boards"]').trigger('click')
    await nextTick()

    // One Boards tab holding every board — the private one included, exactly as
    // the public page lists the public ones.
    expect(wrapper.text()).toContain('Inspiration')
    expect(wrapper.text()).toContain('Références')
  })

  it('loads replies through the profile_activity rpc', async () => {
    signIn()
    const wrapper = await mountProfileTab()
    client.rpc.mockClear()

    await wrapper.find('button[aria-label="Replies"]').trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    expect(client.rpc).toHaveBeenCalledWith(
      'profile_activity',
      expect.objectContaining({ p_type: 'comment' })
    )
    expect(wrapper.text()).toContain('No replies yet.')
  })

  it('expands the profile editor full-panel — the surface hides until done', async () => {
    signIn()
    const wrapper = await mountProfileTab()

    expect(wrapper.find('button[aria-label="Posts"]').exists()).toBe(true)

    const edit = wrapper.findAll('button').find((button) => button.text().includes('Edit profile'))
    expect(edit).toBeTruthy()
    await edit!.trigger('click')
    await nextTick()

    // Editing gets the whole panel: nothing competes with the form.
    expect(wrapper.find('button[aria-label="Posts"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="New board"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Profile theme')
  })

  it('lets the owner delete a post from the Posts tab after confirming', async () => {
    signIn()
    state.selectByTable.profile_posts = [{
      id: 'post-1',
      profile_id: 'uid-1',
      body: 'my own post',
      kind: 'text',
      artifact: null,
      visibility: 'public',
      like_count: 1,
      comment_count: 0,
      install_count: 0,
      pinned_at: null,
      created_at: '2026-07-01T00:00:00Z',
      updated_at: '2026-07-01T00:00:00Z'
    }]
    state.selectByTable.profile_post_media = [{
      id: 'm1',
      post_id: 'post-1',
      profile_id: 'uid-1',
      url: 'u',
      storage_path: 'uid-1/post-1/0.jpg',
      media_type: 'image',
      position: 0,
      created_at: 'x'
    }]

    const wrapper = await mountProfileTab()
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
