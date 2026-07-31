// CommunityBoardLinkModal: the in-app "Add link" path — the desktop twin of
// /share, same endpoint and same write path. Two behaviours make or break it:
// a link must still save when the page refuses to unfurl (most of them do), and
// pasted prose must be mined for its URL rather than rejected.
//
// The modal teleports its body to document.body.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import BoardLinkModal from '~/components/community/BoardLinkModal.vue'
import type { ProfileBoard } from '~/types/boards'

// No enableAutoUnmount here (the ShareAssetModal precedent): wiping the teleport
// target in afterEach and THEN auto-unmounting makes Vue walk nodes that are
// already gone — "Cannot read properties of null (reading 'nextSibling')".
// Clearing document.body is the teardown.

const { addLinkItemMock, notifyMock, fetchMock } = vi.hoisted(() => ({
  addLinkItemMock: vi.fn(),
  notifyMock: vi.fn(),
  fetchMock: vi.fn()
}))

mockNuxtImport('useProfileBoards', () => () => ({ addLinkItem: addLinkItemMock }))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

const board: ProfileBoard = {
  id: 'b1',
  profile_id: 'uid-1',
  title: 'Inspiration',
  description: null,
  visibility: 'public',
  position: 0,
  cover_url: null,
  is_featured: false,
  created_at: '2026-07-01T00:00:00Z',
  updated_at: '2026-07-01T00:00:00Z'
}

const inputs = () => [...document.body.querySelectorAll('input')] as HTMLInputElement[]
const buttons = () => [...document.body.querySelectorAll('button')]

function type(value: string) {
  const input = inputs()[0]
  if (!input) throw new Error('no url input rendered')
  input.value = value
  input.dispatchEvent(new Event('input'))
}

function clickSave() {
  const button = buttons().find((b) => (b.textContent ?? '').trim() === 'Save')
  if (!button) throw new Error('no Save button rendered')
  button.dispatchEvent(new Event('click'))
}

/** Let the click's promise chain (resolve → insert → notify) settle. */
async function settle(wrapper: { vm: { $nextTick: () => Promise<unknown> } }) {
  for (let i = 0; i < 4; i++) {
    await wrapper.vm.$nextTick()
    await Promise.resolve()
  }
}

async function mountModal() {
  return await mountSuspended(BoardLinkModal, { props: { board, open: true } })
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('CommunityBoardLinkModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    addLinkItemMock.mockResolvedValue({ item: {} })
    fetchMock.mockResolvedValue({ url: 'x', provider: 'tiktok', title: 'A dance' })
    vi.stubGlobal('$fetch', fetchMock)
  })

  it('resolves a preview and saves the link with it', async () => {
    const wrapper = await mountModal()
    type('https://www.tiktok.com/@a/video/1')
    await wrapper.vm.$nextTick()
    clickSave()
    await settle(wrapper)

    expect(fetchMock).toHaveBeenCalledWith('/api/boards/resolve-link', expect.objectContaining({
      method: 'POST',
      body: { url: 'https://www.tiktok.com/@a/video/1' }
    }))
    expect(addLinkItemMock).toHaveBeenCalledWith(
      'b1',
      'https://www.tiktok.com/@a/video/1',
      { provider: 'tiktok', title: 'A dance' }
    )
    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'success' }))
  })

  it('still saves when the preview cannot be resolved', async () => {
    fetchMock.mockRejectedValue(new Error('403'))
    const wrapper = await mountModal()
    type('https://www.instagram.com/reel/abc/')
    await wrapper.vm.$nextTick()
    clickSave()
    await settle(wrapper)

    expect(addLinkItemMock).toHaveBeenCalledWith('b1', 'https://www.instagram.com/reel/abc/', null)
    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'success' }))
  })

  it('mines a url out of pasted prose', async () => {
    const wrapper = await mountModal()
    type('look at this https://youtu.be/abc great')
    await wrapper.vm.$nextTick()
    clickSave()
    await settle(wrapper)

    expect(addLinkItemMock).toHaveBeenCalledWith('b1', 'https://youtu.be/abc', expect.anything())
  })

  it('refuses text with no link in it', async () => {
    const wrapper = await mountModal()
    type('no link here')
    await wrapper.vm.$nextTick()
    clickSave()
    await settle(wrapper)

    expect(addLinkItemMock).not.toHaveBeenCalled()
    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }))
  })

  it('reports a duplicate without treating it as a failure', async () => {
    addLinkItemMock.mockResolvedValue({ error: 'alreadySaved' })
    const wrapper = await mountModal()
    type('https://youtu.be/abc')
    await wrapper.vm.$nextTick()
    clickSave()
    await settle(wrapper)

    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'info' }))
  })
})
