// CommunityBoardView: tile kinds render from board items, spans map to grid
// classes, and the add/manage/resize chrome is owner-only.

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import BoardView from '~/components/community/BoardView.vue'
import type { ProfileBoard, ProfileBoardItem } from '~/types/boards'

enableAutoUnmount(afterEach)

const { authMock, state } = vi.hoisted(() => ({
  authMock: { userId: { value: 'uid-1' as string | null } },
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
  from: vi.fn((table: string) => ({
    select: () => chain(table),
    insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { message: 'nope' } }) }) }),
    update: () => chain(table),
    delete: () => chain(table)
  })),
  storage: {
    from: vi.fn(() => ({
      upload: async () => ({ error: null }),
      getPublicUrl: () => ({ data: { publicUrl: 'https://cdn.test/x' } }),
      remove: async () => ({ error: null })
    }))
  }
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)
mockNuxtImport('useAuthModal', () => () => ({ openAuth: vi.fn() }))

function board(over: Partial<ProfileBoard> = {}): ProfileBoard {
  return {
    id: 'b1',
    profile_id: 'uid-1',
    title: 'Inspiration',
    description: null,
    visibility: 'public',
    position: 0,
    cover_url: null,
    is_featured: false,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    ...over
  }
}

function item(id: string, over: Partial<ProfileBoardItem> = {}): ProfileBoardItem {
  return {
    id,
    board_id: 'b1',
    profile_id: 'uid-1',
    kind: 'image',
    url: 'https://cdn.test/pic.jpg',
    storage_path: 'uid-1/boards/b1/0.jpg',
    artifact: null,
    meta: null,
    post_id: null,
    position: 0,
    span_x: 1,
    span_y: 1,
    created_at: '2026-07-01T00:00:00Z',
    ...over
  }
}

describe('CommunityBoardView', () => {
  beforeEach(() => {
    authMock.userId.value = 'uid-1'
    state.selectByTable = {}
    vi.clearAllMocks()
  })

  it('renders tile kinds and maps item spans to grid classes', async () => {
    const items = [
      item('i1', { span_x: 2, span_y: 2 }),
      item('i2', {
        kind: 'widget',
        url: null,
        storage_path: null,
        artifact: { kind: 'widget', title: 'Board widget', versions: [], activeVersionId: null }
      }),
      item('i3', { kind: 'post', url: null, storage_path: null, post_id: 'post-gone' })
    ]
    const wrapper = await mountSuspended(BoardView, {
      props: { board: board(), items, owner: true }
    })
    const tiles = wrapper.findAll('[data-board-tile]')
    expect(tiles).toHaveLength(3)
    expect(tiles[0]!.classes()).toContain('col-span-2')
    expect(tiles[0]!.classes()).toContain('row-span-2')
    expect(wrapper.find('img[src="https://cdn.test/pic.jpg"]').exists()).toBe(true)
    // Hydration found no live post for the pin → removed placeholder.
    expect(wrapper.text()).toContain('This post was removed.')
  })

  it('owner mode shows the add/manage/resize chrome', async () => {
    const wrapper = await mountSuspended(BoardView, {
      props: { board: board(), items: [item('i1')], owner: true }
    })
    expect(wrapper.find('button[aria-label="Resize tile"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Remove from board"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Board options"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Feature on profile"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Add widget')
  })

  it('viewer mode keeps local resize but no owner chrome', async () => {
    // Visitors may rearrange tiles for this visit only; remove / menu / add stay owner-only.
    const wrapper = await mountSuspended(BoardView, {
      props: { board: board(), items: [item('i1')] }
    })
    expect(wrapper.find('button[aria-label="Resize tile"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Remove from board"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Board options"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Add widget')
  })

  it('shows the owner empty state with the save-from-feed hint', async () => {
    const wrapper = await mountSuspended(BoardView, {
      props: { board: board(), items: [], owner: true }
    })
    expect(wrapper.text()).toContain('save posts from the feed')
  })
})
