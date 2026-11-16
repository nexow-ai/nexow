// CommunitySavedLinksGrid — "Saved": every link shared into Nexow from another
// app, across every board, newest first. It is a CROSS-BOARD view, so what it
// has to get right is: load on arrival, say something useful when there is
// nothing yet, honour the span each tile was given on its own board, and label
// which board a tile came from. The tile itself is CommunityLinkTile's job (own
// suite) and is stubbed here.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import SavedLinksGrid from '~/components/community/SavedLinksGrid.vue'
import type { ProfileBoard, ProfileBoardItem } from '~/types/boards'

// `ref` is not available inside vi.hoisted (it runs before imports), so the
// reactive fixtures live at module scope and the mock factory reads them lazily.
const loadSavedLinksMock = vi.fn(async () => ({}))
const store = {
  savedLinks: ref<ProfileBoardItem[]>([]),
  boards: ref<ProfileBoard[]>([]),
  loading: ref(false)
}

mockNuxtImport('useProfileBoards', () => () => ({
  savedLinks: store.savedLinks,
  boards: store.boards,
  loading: store.loading,
  loadSavedLinks: loadSavedLinksMock
}))

function board(over: Partial<ProfileBoard> = {}): ProfileBoard {
  return {
    id: 'b1',
    profile_id: 'uid-1',
    title: 'Recipes',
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

function link(id: string, over: Partial<ProfileBoardItem> = {}): ProfileBoardItem {
  return {
    id,
    board_id: 'b1',
    profile_id: 'uid-1',
    kind: 'link',
    url: `https://example.com/${id}`,
    storage_path: null,
    artifact: null,
    meta: { provider: 'web' },
    post_id: null,
    position: 0,
    span_x: 1,
    span_y: 1,
    created_at: '2026-07-01T00:00:00Z',
    ...over
  }
}

const stubs = { CommunityLinkTile: { template: '<div class="link-tile" />' } }
const mount = () => mountSuspended(SavedLinksGrid, { global: { stubs } })
const TILE = '.link-tile'

beforeEach(() => {
  store.savedLinks.value = []
  store.boards.value = []
  store.loading.value = false
  vi.clearAllMocks()
})

describe('CommunitySavedLinksGrid', () => {
  it('asks for the saved links as soon as it is shown', async () => {
    await mount()
    expect(loadSavedLinksMock).toHaveBeenCalledTimes(1)
  })

  it('spins only while the first load is still empty-handed', async () => {
    store.loading.value = true
    const wrapper = await mount()
    expect(wrapper.find('[aria-busy="true"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Nothing saved from other apps yet.')
  })

  it('keeps showing what it has while a refresh is in flight', async () => {
    // A background refresh must not blank the grid the user is looking at.
    store.loading.value = true
    store.savedLinks.value = [link('i1')]
    const wrapper = await mount()
    expect(wrapper.find('[aria-busy="true"]').exists()).toBe(false)
    expect(wrapper.findAll(TILE)).toHaveLength(1)
  })

  it('explains how links get here when nothing has been saved yet', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Nothing saved from other apps yet.')
    expect(wrapper.text()).toContain('Share a TikTok, a Reel or a video into Nexow')
    expect(wrapper.findAll(TILE)).toHaveLength(0)
  })

  it('renders one tile per saved link, in the order it was given', async () => {
    store.savedLinks.value = [link('i1'), link('i2'), link('i3')]
    const wrapper = await mount()
    expect(wrapper.findAll(TILE)).toHaveLength(3)
    expect(wrapper.find('.saved-grid').exists()).toBe(true)
  })

  it('carries over the span each tile was given on its own board', async () => {
    store.savedLinks.value = [
      link('i1', { span_x: 2, span_y: 2 }),
      link('i2', { span_x: 3, span_y: 1 }),
      link('i3')
    ]
    const wrapper = await mount()
    const cells = wrapper.findAll('.saved-grid > div')
    expect(cells[0]!.classes()).toContain('col-span-2')
    expect(cells[0]!.classes()).toContain('row-span-2')
    expect(cells[1]!.classes()).toContain('col-span-3')
    expect(cells[1]!.classes()).not.toContain('row-span-2')
    // A 1×1 tile takes no span class at all.
    expect(cells[2]!.classes().some((c) => c.startsWith('col-span'))).toBe(false)
  })

  it('clamps a corrupted span rather than emitting a broken grid class', async () => {
    store.savedLinks.value = [link('i1', { span_x: 9, span_y: 0 })]
    const wrapper = await mount()
    const cell = wrapper.findAll('.saved-grid > div')[0]!
    expect(cell.classes()).toContain('col-span-3')
    expect(cell.classes().some((c) => c.startsWith('row-span'))).toBe(false)
  })

  it('labels each tile with the board it came from', async () => {
    // The whole point of a cross-board view: "where did I put this?"
    store.boards.value = [board(), board({ id: 'b2', title: 'Workouts' })]
    store.savedLinks.value = [link('i1'), link('i2', { board_id: 'b2' })]
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Recipes')
    expect(wrapper.text()).toContain('Workouts')
  })

  it('omits the label rather than showing a blank chip for an unknown board', async () => {
    store.savedLinks.value = [link('i1', { board_id: 'gone' })]
    const wrapper = await mount()
    expect(wrapper.findAll('.saved-grid > div span')).toHaveLength(0)
  })

  it('reports scrolling up so the host can collapse its hero', async () => {
    store.savedLinks.value = [link('i1')]
    const wrapper = await mount()
    await wrapper.find('.saved-scroller').trigger('scroll')
    expect(wrapper.emitted('scroll')).toHaveLength(1)
  })
})
