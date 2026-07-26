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
  state: { selectByTable: {} as Record<string, unknown[]> }
}))

function chain(table: string) {
  const result = () => Promise.resolve({ data: state.selectByTable[table] ?? [], error: null })
  const links: Record<string, unknown> = {
    eq: () => links,
    in: () => links,
    order: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

const client = {
  from: vi.fn((table: string) => ({ select: () => chain(table) })),
  rpc: vi.fn(async () => ({ data: [], error: null })),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn()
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
    // Feed tab active by default → empty activity state (mocked rpc is empty).
    expect(wrapper.text()).toContain('Your posts and interactions will show up here.')
  })
})
