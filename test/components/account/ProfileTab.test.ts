// AccountProfileTab: the signed-out prompt, and the signed-in profile surface —
// the public hero + public tab set, plus the in-place profile editor and board
// creation. Owner-only surfaces (Inbox/Requests/Saved) live in Account → Inbox.

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import ProfileTab from '~/components/account/ProfileTab.vue'
import ExploreGrid from '~/components/community/ExploreGrid.vue'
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

  it('signed in: the same public hero and public tab set the world sees, plus editing', async () => {
    signIn()
    const wrapper = await mountProfileTab()

    // The same hero the public page shows: identity + social counts.
    expect(wrapper.text()).toContain('Ada')
    expect(wrapper.text()).toContain('@ada')
    expect(wrapper.text()).toContain('followers')

    // The public tab set, in the public order — nothing more, nothing less.
    // Replies/Likes folded into Activity.
    for (const label of ['Posts', 'Widgets', 'Activity', 'Boards']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(true)
    }
    for (const label of ['Replies', 'Likes']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(false)
    }
    // Owner-only surfaces with no public equivalent moved to Account → Inbox;
    // badges live in Account → Reputation (and optionally pinned via Edit profile).
    for (const label of ['Inbox', 'Requests', 'Saved']) {
      expect(wrapper.find(`button[aria-label="${label}"]`).exists()).toBe(false)
    }
    expect(wrapper.find('button[aria-label="Badges"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="All"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="New board"]').exists()).toBe(true)

    // Posts is the landing tab: the owner's empty-feed prompt.
    expect(wrapper.text()).toContain('Your public feed is empty')
    // Reputation strip left Profile — the trophy case is Account → Reputation.
    expect(wrapper.find('button[aria-label="Open your badges"]').exists()).toBe(false)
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

  it('loads comments and likes through the activity tab', async () => {
    signIn()
    const wrapper = await mountProfileTab()
    client.rpc.mockClear()

    await wrapper.find('button[aria-label="Activity"]').trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()

    expect(client.rpc).toHaveBeenCalledWith(
      'profile_activity',
      expect.objectContaining({ p_type: null })
    )
    expect(wrapper.find('button[aria-label="Replies"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Likes"]').exists()).toBe(false)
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
    expect(wrapper.text()).toContain('Badges on profile')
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

    // Posts are the Discover mosaic now: the open post's menu hands `delete` up
    // (covered in ExploreGrid.test.ts). This pins what the profile does with it.
    const grid = wrapper.findComponent(ExploreGrid)
    expect(grid.props('editable')).toBe(true)
    // The profile panel scrolls; the mosaic must not be a second scroller inside it.
    expect(grid.props('embedded')).toBe(true)
    const card = (grid.props('items') as Array<{ id: string }>).find((item) => item.id === 'post-1')
    expect(card).toBeTruthy()
    grid.vm.$emit('delete', card)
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
