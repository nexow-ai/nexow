// The share-target landing route — the page a TikTok/Instagram/YouTube share
// opens. What matters here is tap count and reversibility: a repeat share
// auto-lands on the last board used (zero taps inside Nexow), and Undo takes it
// straight back off. A first-ever share has no last board, so it must fall back
// to asking rather than guessing.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import { ref } from 'vue'
import SharePage from '~/pages/share.vue'
import type { ProfileBoard } from '~/types/boards'

enableAutoUnmount(afterEach)

const { boardsMock, routeMock, fetchMock, notifyMock } = vi.hoisted(() => ({
  boardsMock: {
    addLinkItem: vi.fn(),
    removeItem: vi.fn(),
    createBoard: vi.fn(),
    loadOwnBoards: vi.fn()
  },
  routeMock: { path: '/share', query: {} as Record<string, unknown> },
  fetchMock: vi.fn(),
  notifyMock: vi.fn()
}))

const board = (id: string, title: string): ProfileBoard => ({
  id,
  profile_id: 'uid-1',
  title,
  description: null,
  visibility: 'public',
  position: 0,
  cover_url: null,
  is_featured: false,
  created_at: '2026-07-01T00:00:00Z',
  updated_at: '2026-07-01T00:00:00Z'
})

const boards = ref<ProfileBoard[]>([])

mockNuxtImport('useRoute', () => () => routeMock)
mockNuxtImport('useAuth', () => () => ({ isAuthenticated: ref(true), userId: ref('uid-1') }))
mockNuxtImport('useAuthModal', () => () => ({ openAuth: vi.fn() }))
mockNuxtImport('useProfileBoards', () => () => ({
  ...boardsMock,
  boards,
  loading: ref(false)
}))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

// The page renders inline (only modals teleport to document.body), so drive it
// through the wrapper rather than the document.
function click(wrapper: { findAll: (s: string) => Array<{ text: () => string, trigger: (e: string) => Promise<void> }> }, label: string) {
  const button = wrapper.findAll('button').find((b) => b.text().includes(label))
  if (!button) {
    throw new Error(`no button matching "${label}" in: ${wrapper.findAll('button').map((b) => b.text()).join(' | ')}`)
  }
  return button.trigger('click')
}

async function settle(wrapper: { vm: { $nextTick: () => Promise<unknown> } }) {
  for (let i = 0; i < 6; i++) {
    await wrapper.vm.$nextTick()
    await Promise.resolve()
  }
}

async function mountShare() {
  const wrapper = await mountSuspended(SharePage, {
    global: { stubs: { AccountAuthModal: true } }
  })
  await settle(wrapper)
  return wrapper
}

describe('share target page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    localStorage.clear()
    boards.value = [board('b1', 'Inspiration'), board('b2', 'Recipes')]
    routeMock.query = { url: 'https://vm.tiktok.com/ZMabc/', title: 'A dance' }
    boardsMock.addLinkItem.mockResolvedValue({ item: { id: 'item-1', board_id: 'b1' } })
    boardsMock.removeItem.mockResolvedValue({})
    boardsMock.loadOwnBoards.mockResolvedValue({})
    fetchMock.mockResolvedValue({ url: 'x', provider: 'tiktok', title: 'The real caption' })
    vi.stubGlobal('$fetch', fetchMock)
  })

  afterEach(() => {
    // enableAutoUnmount owns teardown here — clearing document.body first would
    // pull the DOM out from under the unmount it is about to run.
    vi.unstubAllGlobals()
  })

  it('auto-saves to the last board used — zero taps inside Nexow', async () => {
    localStorage.setItem('nexow-share-last-board', 'b2')
    const wrapper = await mountShare()

    expect(boardsMock.addLinkItem).toHaveBeenCalledWith(
      'b2',
      'https://vm.tiktok.com/ZMabc/',
      expect.objectContaining({ provider: 'tiktok', title: 'The real caption' })
    )
    expect(wrapper.text()).toContain('Recipes')
    expect(wrapper.text()).toContain('Undo')
  })

  it('asks which board when there is no last board to guess from', async () => {
    const wrapper = await mountShare()
    expect(boardsMock.addLinkItem).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Choose a board')
  })

  it('undo takes the item straight back off the board and reopens the picker', async () => {
    localStorage.setItem('nexow-share-last-board', 'b1')
    const wrapper = await mountShare()
    expect(boardsMock.addLinkItem).toHaveBeenCalledTimes(1)

    await click(wrapper, 'Undo')
    await settle(wrapper)

    expect(boardsMock.removeItem).toHaveBeenCalledWith(expect.objectContaining({ id: 'item-1' }))
    expect(wrapper.text()).toContain('Choose a board')
    // …and it must not immediately auto-save the same link again.
    expect(boardsMock.addLinkItem).toHaveBeenCalledTimes(1)
  })

  it('saves without a preview when the resolver refuses the page', async () => {
    localStorage.setItem('nexow-share-last-board', 'b1')
    fetchMock.mockRejectedValue(new Error('403'))
    await mountShare()

    expect(boardsMock.addLinkItem).toHaveBeenCalledWith(
      'b1',
      'https://vm.tiktok.com/ZMabc/',
      // Falls back to the share sheet's own title rather than nothing.
      expect.objectContaining({ provider: 'web', title: 'A dance' })
    )
  })

  it('keeps a signed-out share instead of dropping it', async () => {
    routeMock.query = { text: 'look at this https://youtu.be/abc' }
    await mountShare()
    expect(JSON.parse(sessionStorage.getItem('nexow-share-pending') || '{}')).toMatchObject({
      url: 'https://youtu.be/abc'
    })
  })
})
