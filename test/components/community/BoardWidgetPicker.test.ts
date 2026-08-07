// CommunityBoardWidgetPicker — pick a saved library widget to drop onto a
// moodboard. The list is deliberately not the whole library: a DRAFT (a chat
// with no built version) has nothing runnable to show, so offering it would put
// an empty frame on a public board. The other things worth guarding are the
// board's live-widget cap, which is an ordinary "no" rather than a failure, and
// the fact that only a genuine success closes the dialog.
//
// UiModal teleports its body to document.body.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import BoardWidgetPicker from '~/components/community/BoardWidgetPicker.vue'
import type { LibraryEntry } from '~/widgets/db'

// Only vi.mock's factory is hoisted above the imports, so `notify` is the one
// mock that must come from vi.hoisted; `ref` would be undefined up there.
const { notifyMock } = vi.hoisted(() => ({ notifyMock: vi.fn() }))

const library = ref<LibraryEntry[]>([])
const loadLibraryMock = vi.fn(async () => {})
const addWidgetItemMock = vi.fn(
  async (_boardId: string, _entry: LibraryEntry) => ({}) as { error?: string }
)

mockNuxtImport('useWidgetLibrary', () => () => ({
  library,
  loadLibrary: loadLibraryMock
}))

mockNuxtImport('useProfileBoards', () => () => ({
  addWidgetItem: addWidgetItemMock
}))

vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

function entry(over: Partial<LibraryEntry> = {}): LibraryEntry {
  return {
    id: 'w1',
    title: 'BTC chart',
    versions: [{ id: 'v1', prompt: 'chart btc', code: '<div/>', createdAt: 1 }],
    activeVersionId: 'v1',
    createdAt: 1,
    updatedAt: 1,
    ...over
  }
}

/** A conversation with no built version — resumable, not deployable. */
function draft(over: Partial<LibraryEntry> = {}): LibraryEntry {
  return entry({
    versions: [],
    activeVersionId: null,
    chat: [{ id: 'm1', role: 'user', content: 'build me something' }],
    ...over
  })
}

const bodyText = () => document.body.textContent ?? ''
const rows = () => [...document.body.querySelectorAll('li button')] as HTMLButtonElement[]

function pick(label: string) {
  const row = rows().find((b) => (b.textContent ?? '').includes(label))
  if (!row) throw new Error(`no library row matching ${label}`)
  row.dispatchEvent(new Event('click'))
}

/** Mount closed, then open — the load is driven by the open WATCH, not by mount. */
async function openPicker(): Promise<VueWrapper> {
  const wrapper = await mountSuspended(BoardWidgetPicker, {
    props: { boardId: 'b1', open: false }
  })
  await wrapper.setProps({ open: true })
  await wrapper.vm.$nextTick()
  return wrapper as VueWrapper
}

async function settle(wrapper: VueWrapper) {
  for (let i = 0; i < 4; i++) {
    await wrapper.vm.$nextTick()
    await Promise.resolve()
  }
}

afterEach(() => {
  document.body.innerHTML = ''
})

beforeEach(() => {
  library.value = [entry()]
  addWidgetItemMock.mockResolvedValue({})
  vi.clearAllMocks()
})

describe('CommunityBoardWidgetPicker', () => {
  it('loads the library the moment it opens, not before', async () => {
    const wrapper = await mountSuspended(BoardWidgetPicker, {
      props: { boardId: 'b1', open: false }
    })
    expect(loadLibraryMock).not.toHaveBeenCalled()
    await wrapper.setProps({ open: true })
    expect(loadLibraryMock).toHaveBeenCalledTimes(1)
  })

  it('lists the saved widgets under the add-widget title', async () => {
    library.value = [entry(), entry({ id: 'w2', title: 'Funding heatmap' })]
    await openPicker()
    expect(bodyText()).toContain('Add widget')
    expect(rows()).toHaveLength(2)
    expect(bodyText()).toContain('BTC chart')
    expect(bodyText()).toContain('Funding heatmap')
  })

  it('hides drafts, which have no runnable version to show', async () => {
    library.value = [entry(), draft({ id: 'w2', title: 'Half-built idea' })]
    await openPicker()
    expect(rows()).toHaveLength(1)
    expect(bodyText()).not.toContain('Half-built idea')
  })

  it('says there is nothing saved rather than showing an empty list', async () => {
    library.value = []
    await openPicker()
    expect(bodyText()).toContain('No saved widgets yet.')
    expect(rows()).toHaveLength(0)
  })

  it('counts a library of drafts alone as nothing to offer', async () => {
    library.value = [draft()]
    await openPicker()
    expect(bodyText()).toContain('No saved widgets yet.')
  })

  it('adds the picked widget to this board and closes', async () => {
    const wrapper = await openPicker()
    pick('BTC chart')
    await settle(wrapper)

    expect(addWidgetItemMock).toHaveBeenCalledTimes(1)
    expect(addWidgetItemMock.mock.calls[0]![0]).toBe('b1')
    expect(addWidgetItemMock.mock.calls[0]![1]).toMatchObject({ id: 'w1', title: 'BTC chart' })
    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
  })

  it('reports the board cap as a limit, not a failure, and stays open', async () => {
    addWidgetItemMock.mockResolvedValue({ error: 'widgetLimit' })
    const wrapper = await openPicker()
    pick('BTC chart')
    await settle(wrapper)

    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({
      level: 'info',
      title: 'This board is at its live-widget limit.'
    }))
    expect(wrapper.emitted('update:open')?.at(-1)).not.toEqual([false])
  })

  it('reports a real failure and keeps the picker up to try again', async () => {
    addWidgetItemMock.mockResolvedValue({ error: 'Could not add the widget' })
    const wrapper = await openPicker()
    pick('BTC chart')
    await settle(wrapper)

    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }))
    expect(wrapper.emitted('update:open')?.at(-1)).not.toEqual([false])
  })

  it('stays silent when the answer is just "sign in first"', async () => {
    // The auth modal is already on screen; a second toast is noise.
    addWidgetItemMock.mockResolvedValue({ error: 'notSignedIn' })
    const wrapper = await openPicker()
    pick('BTC chart')
    await settle(wrapper)

    expect(notifyMock).not.toHaveBeenCalled()
    expect(wrapper.emitted('update:open')?.at(-1)).not.toEqual([false])
  })

  it('accepts only one pick while an add is in flight', async () => {
    let release: (value: { error?: string }) => void = () => {}
    addWidgetItemMock.mockReturnValue(new Promise((resolve) => { release = resolve }))
    library.value = [entry(), entry({ id: 'w2', title: 'Funding heatmap' })]
    const wrapper = await openPicker()

    pick('BTC chart')
    await wrapper.vm.$nextTick()
    expect(rows().every((b) => b.hasAttribute('disabled'))).toBe(true)

    pick('Funding heatmap')
    await settle(wrapper)
    expect(addWidgetItemMock).toHaveBeenCalledTimes(1)

    release({})
    await settle(wrapper)
  })
})
