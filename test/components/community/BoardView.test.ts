// CommunityBoardView: tile kinds render from board items, spans map to grid
// classes, every tile wears the phone card (fitted pictures, details on the
// glass), and the add/manage/resize chrome is owner-only.

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import BoardView from '~/components/community/BoardView.vue'
import CommunityWidgetPreview from '~/components/community/CommunityWidgetPreview.vue'
import LinkTile from '~/components/community/LinkTile.vue'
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

  it('dresses every tile as a phone card, dealt in one after another', async () => {
    const items = [item('i1'), item('i2', { span_x: 3, span_y: 2 }), item('i3')]
    const wrapper = await mountSuspended(BoardView, {
      props: { board: board(), items }
    })
    const tiles = wrapper.findAll('[data-board-tile]')
    expect(tiles).toHaveLength(3)
    for (const tile of tiles) {
      expect(tile.classes()).toEqual(expect.arrayContaining(['board-tile', 'phone-card', 'rounded-2xl']))
    }
    // The entrance stagger rides the shared `--d` var.
    expect(tiles[0]!.attributes('style')).toContain('--d: 0ms')
    expect(tiles[2]!.attributes('style')).toContain('--d: 70ms')
    // The owner's span survives on the phone grid.
    expect(tiles[1]!.classes()).toEqual(expect.arrayContaining(['col-span-3', 'row-span-2']))
    // Media fills the card edge to edge.
    expect(wrapper.find('img[src="https://cdn.test/pic.jpg"]').classes())
      .toEqual(expect.arrayContaining(['absolute', 'inset-0', 'object-cover']))
  })

  it('keeps a widget live in its tile and fits its capture rather than cropping it', async () => {
    const wrapper = await mountSuspended(BoardView, {
      props: {
        board: board(),
        items: [item('w1', {
          kind: 'widget',
          url: null,
          storage_path: null,
          artifact: { kind: 'widget', title: 'Board widget', versions: [], activeVersionId: null }
        })]
      }
    })
    const preview = wrapper.findComponent(CommunityWidgetPreview)
    expect(preview.exists()).toBe(true)
    expect(preview.props('fitPicture')).toBe(true)
    expect(preview.props('postId')).toBe('board:w1')
  })

  it('hands saved links the phone card', async () => {
    const wrapper = await mountSuspended(BoardView, {
      props: {
        board: board(),
        items: [item('l1', { kind: 'link', url: 'https://example.com/a', storage_path: null })]
      }
    })
    expect(wrapper.findComponent(LinkTile).props('phone')).toBe(true)
    expect(wrapper.find('[data-testid="link-tile-glass"]').exists()).toBe(true)
  })

  it('shows pinned posts as phone cards: fitted capture or generated art, details on the glass', async () => {
    const row = {
      profile_id: 'uid-2',
      visibility: 'public',
      comment_count: 0,
      install_count: 0,
      view_count: 0,
      created_at: '2026-07-01T00:00:00Z',
      updated_at: '2026-07-01T00:00:00Z'
    }
    state.selectByTable = {
      profile_posts: [
        {
          ...row,
          id: 'p-widget',
          kind: 'widget',
          body: 'Look at this',
          like_count: 7,
          artifact: {
            kind: 'widget',
            title: 'Order book',
            versions: [],
            activeVersionId: null,
            thumbnail: 'data:image/png;base64,abc'
          }
        },
        { ...row, id: 'p-text', kind: 'text', body: 'Markets are open', like_count: 2, artifact: null }
      ],
      profile_post_media: [],
      profiles: [{ id: 'uid-2', username: 'ana', display_name: 'Ana', avatar_url: null }]
    }
    const wrapper = await mountSuspended(BoardView, {
      props: {
        board: board(),
        items: [
          item('i-w', { kind: 'post', url: null, storage_path: null, post_id: 'p-widget' }),
          item('i-t', { kind: 'post', url: null, storage_path: null, post_id: 'p-text' })
        ]
      }
    })
    await flushPromises()

    const pins = wrapper.findAll('[data-testid="board-pinned-post"]')
    expect(pins).toHaveLength(2)

    // A widget's capture is not ours to crop: fitted over a blurred copy of itself.
    const [backdrop, fitted] = pins[0]!.findAll('img[src="data:image/png;base64,abc"]')
    expect(backdrop!.classes()).toContain('phone-backdrop')
    expect(backdrop!.attributes('aria-hidden')).toBe('true')
    expect(fitted!.classes()).toContain('object-contain')
    const widgetGlass = pins[0]!.find('[data-testid="board-pinned-glass"]')
    expect(widgetGlass.classes()).toContain('phone-glass')
    expect(widgetGlass.text()).toContain('Order book')
    expect(widgetGlass.text()).toContain('Ana')
    expect(widgetGlass.text()).toContain('7')

    // No picture at all: the words become generated art; the glass names the author.
    expect(pins[1]!.find('[data-testid="board-pinned-art"]').text()).toContain('Markets are open')
    expect(pins[1]!.find('img').exists()).toBe(false)
    const textGlass = pins[1]!.find('[data-testid="board-pinned-glass"]')
    expect(textGlass.text()).toContain('Ana')
    expect(textGlass.text()).not.toContain('Markets are open')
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
