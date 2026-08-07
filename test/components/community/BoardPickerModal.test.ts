// CommunityBoardPickerModal — "Save to board". Mounted once per feed surface
// and driven by a useBoardPicker request rather than by a prop, so the first
// thing it has to get right is opening for the post that was actually asked
// for. After that: an already-pinned post is an ordinary answer (not an error)
// and must not read as a failure; a real failure keeps the dialog up so the
// pick can be retried; and creating a board from the footer must SAVE, not just
// create — otherwise the post the user came here for is quietly dropped.
//
// UiModal teleports its body to document.body.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import BoardPickerModal from '~/components/community/BoardPickerModal.vue'
import type { ProfileBoard } from '~/types/boards'

// Only vi.mock's factory is hoisted above the imports, so `notify` is the one
// mock that must come from vi.hoisted; `ref` would be undefined up there.
const { notifyMock } = vi.hoisted(() => ({ notifyMock: vi.fn() }))

const request = ref<{ postId: string, nonce: number } | null>(null)
const boards = ref<ProfileBoard[]>([])
const clearRequestMock = vi.fn()
const loadOwnBoardsMock = vi.fn(async () => ({}))
const pinPostMock = vi.fn(async (_boardId: string, _postId: string) => ({}) as { error?: string })
const createBoardMock = vi.fn(
  async (_title: string) => ({}) as { board?: ProfileBoard, error?: string }
)

mockNuxtImport('useBoardPicker', () => () => ({
  boardPickerRequest: request,
  requestSaveToBoard: vi.fn(),
  clearBoardPickerRequest: clearRequestMock
}))

mockNuxtImport('useProfileBoards', () => () => ({
  boards,
  loadOwnBoards: loadOwnBoardsMock,
  pinPost: pinPostMock,
  createBoard: createBoardMock
}))

vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

// UiModal teleports its body; render the #body slot inline so happy-dom never
// fights a portal, and so afterEach does not need to wipe document.body.
const stubs = {
  UiModal: {
    props: ['open', 'title'],
    template: '<div v-if="open" class="dialog"><h2>{{ title }}</h2><slot name="body" /></div>'
  }
}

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

const dialog = (wrapper: VueWrapper) => wrapper.find('.dialog')
const bodyText = (wrapper: VueWrapper) => dialog(wrapper).text()
const boardRows = (wrapper: VueWrapper) =>
  dialog(wrapper).findAll('li button')
const buttons = (wrapper: VueWrapper) => dialog(wrapper).findAll('button')

function clickBoard(wrapper: VueWrapper, title: string) {
  const row = boardRows(wrapper).find((b) => b.text().includes(title))
  if (!row) throw new Error(`no board row matching ${title}`)
  return row.trigger('click')
}

async function typeNewTitle(wrapper: VueWrapper, value: string) {
  const input = dialog(wrapper).find('input')
  if (!input.exists()) throw new Error('no new-board input rendered')
  await input.setValue(value)
}

async function clickCreate(wrapper: VueWrapper) {
  const create = buttons(wrapper).find((b) => b.text().includes('New board'))
  if (!create) throw new Error('no create button rendered')
  await create.trigger('click')
}

async function settle(wrapper: VueWrapper) {
  for (let i = 0; i < 5; i++) {
    await wrapper.vm.$nextTick()
    await Promise.resolve()
  }
}

/** The modal is closed until a request arrives — that request IS the open. */
async function openFor(postId = 'post-7'): Promise<VueWrapper> {
  const wrapper = (await mountSuspended(BoardPickerModal, { global: { stubs } })) as VueWrapper
  request.value = { postId, nonce: 1 }
  await settle(wrapper)
  return wrapper
}

beforeEach(() => {
  request.value = null
  boards.value = [board()]
  pinPostMock.mockResolvedValue({})
  createBoardMock.mockResolvedValue({ board: board({ id: 'b9', title: 'Fresh' }) })
  vi.clearAllMocks()
})

describe('CommunityBoardPickerModal', () => {
  it('renders nothing until a save is requested', async () => {
    const wrapper = await mountSuspended(BoardPickerModal, { global: { stubs } }) as VueWrapper
    expect(dialog(wrapper).exists()).toBe(false)
    expect(loadOwnBoardsMock).not.toHaveBeenCalled()
  })

  it('opens on a request and refreshes the viewer’s own boards', async () => {
    const wrapper = await openFor()
    expect(bodyText(wrapper)).toContain('Save to board')
    expect(loadOwnBoardsMock).toHaveBeenCalled()
    expect(boardRows(wrapper)).toHaveLength(1)
    expect(bodyText(wrapper)).toContain('Inspiration')
  })

  it('marks a private board as private in the list', async () => {
    boards.value = [board(), board({ id: 'b2', title: 'Secret', visibility: 'private' })]
    const wrapper = await openFor()
    expect(boardRows(wrapper)).toHaveLength(2)
    expect(dialog(wrapper).findAll('[name="i-lucide-lock"]')).toHaveLength(1)
  })

  it('invites a first board instead of showing an empty list', async () => {
    boards.value = []
    const wrapper = await openFor()
    expect(bodyText(wrapper)).toContain('No boards yet — create your first one below.')
    expect(boardRows(wrapper)).toHaveLength(0)
    // The create row is always there, so an empty account is never stuck.
    expect(dialog(wrapper).find('input').exists()).toBe(true)
  })

  it('pins the requested post to the picked board, names it, and closes', async () => {
    const wrapper = await openFor('post-42')
    await clickBoard(wrapper, 'Inspiration')
    await settle(wrapper)

    expect(pinPostMock).toHaveBeenCalledWith('b1', 'post-42')
    expect(notifyMock).toHaveBeenCalledWith({
      level: 'success',
      title: 'Saved to Inspiration.'
    })
    expect(clearRequestMock).toHaveBeenCalled()
  })

  it('treats an already-pinned post as done, not as a failure', async () => {
    pinPostMock.mockResolvedValue({ error: 'alreadyPinned' })
    const wrapper = await openFor()
    await clickBoard(wrapper, 'Inspiration')
    await settle(wrapper)

    expect(notifyMock).toHaveBeenCalledWith({ level: 'info', title: 'Already on Inspiration.' })
    expect(clearRequestMock).toHaveBeenCalled()
  })

  it('keeps the picker up after a real failure so the pick can be retried', async () => {
    pinPostMock.mockResolvedValue({ error: 'Could not save the post' })
    const wrapper = await openFor()
    await clickBoard(wrapper, 'Inspiration')
    await settle(wrapper)

    expect(notifyMock).toHaveBeenCalledWith({ level: 'error', title: 'Could not save the post.' })
    expect(clearRequestMock).not.toHaveBeenCalled()
    expect(bodyText(wrapper)).toContain('Save to board')
  })

  it('stays silent when the answer is just "sign in first"', async () => {
    pinPostMock.mockResolvedValue({ error: 'notSignedIn' })
    const wrapper = await openFor()
    await clickBoard(wrapper, 'Inspiration')
    await settle(wrapper)

    expect(notifyMock).not.toHaveBeenCalled()
    expect(clearRequestMock).not.toHaveBeenCalled()
  })

  it('creates a board from the footer and saves the post into it', async () => {
    // Creating without saving would drop the post the user came here for.
    const wrapper = await openFor('post-42')
    await typeNewTitle(wrapper, 'Fresh')
    await clickCreate(wrapper)
    await settle(wrapper)

    expect(createBoardMock).toHaveBeenCalledWith('Fresh')
    expect(pinPostMock).toHaveBeenCalledWith('b9', 'post-42')
    expect(notifyMock).toHaveBeenCalledWith({ level: 'success', title: 'Saved to Fresh.' })
  })

  it('refuses to create a board from whitespace', async () => {
    const wrapper = await openFor()
    await typeNewTitle(wrapper, '   ')
    await clickCreate(wrapper)
    await settle(wrapper)

    expect(createBoardMock).not.toHaveBeenCalled()
  })

  it('reports a failed create without pinning anything', async () => {
    createBoardMock.mockResolvedValue({ error: 'Could not create the board' })
    const wrapper = await openFor()
    await typeNewTitle(wrapper, 'Fresh')
    await clickCreate(wrapper)
    await settle(wrapper)

    expect(notifyMock).toHaveBeenCalledWith({ level: 'error', title: 'Could not create the board.' })
    expect(pinPostMock).not.toHaveBeenCalled()
  })

  it('forgets the previous post when it closes', async () => {
    // A stale postId would pin the wrong post the next time it opens.
    const wrapper = await openFor('post-42')
    await clickBoard(wrapper, 'Inspiration')
    await settle(wrapper)
    expect(clearRequestMock).toHaveBeenCalled()

    pinPostMock.mockClear()
    request.value = { postId: 'post-99', nonce: 2 }
    await settle(wrapper)
    await clickBoard(wrapper, 'Inspiration')
    await settle(wrapper)
    expect(pinPostMock).toHaveBeenCalledWith('b1', 'post-99')
  })
})
