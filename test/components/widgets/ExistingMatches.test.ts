// Search-before-create sits directly above the composer, so its visibility rule is
// as much an accessibility concern as a product one: it used to render on
// `hasMatches || searching`, and the library half of `hasMatches` was a plain
// computed over the RAW draft. Between the two, an empty box opened and shut on
// every keystroke and every debounce tick — a strobe over the text the user was
// typing. These tests pin the fix: the panel only ever renders when there is
// something to click, it settles on the debounce rather than the keystroke, and it
// closes lazily so a prompt that crosses in and out of matching does not blink.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import ExistingMatches from '~/components/widgets/ExistingMatches.vue'
import type { LibraryEntry } from '~/widgets/db'

const PANEL_TITLE = 'Existing widgets match your idea'
/** Debounce (350) plus a beat for the awaited RPC. */
const SETTLE_MS = 400
/** The lazy-close grace (1200) plus a beat. */
const GRACE_MS = 1300

function entry(id: string, title: string, description = ''): LibraryEntry {
  return {
    id,
    title,
    versions: [{ id: `${id}-v1`, code: 'export function render() {}', prompt: '', createdAt: 0 }],
    activeVersionId: `${id}-v1`,
    createdAt: 0,
    updatedAt: 0,
    meta: { description, category: 'other', tags: [] }
  } as unknown as LibraryEntry
}

const { state } = vi.hoisted(() => ({
  state: {} as { library: Ref<LibraryEntry[]>; rpc: ReturnType<typeof vi.fn> }
}))
state.library = ref<LibraryEntry[]>([])
state.rpc = vi.fn(async () => ({ data: [] as unknown[] }))

mockNuxtImport('useSupabaseClient', () => () => ({ rpc: state.rpc }))
mockNuxtImport('useWidgetLibrary', () => () => ({
  library: state.library,
  loadLibrary: vi.fn(async () => {})
}))
mockNuxtImport('useWidgetThumbnails', () => () => ({
  thumbnailFor: () => '',
  // The cards show the chosen icon before the captured preview (pictureFor).
  pictureFor: () => '',
  copyThumbnailTo: vi.fn(async () => {})
}))

describe('WidgetsExistingMatches', () => {
  beforeEach(() => {
    state.library.value = []
    state.rpc.mockClear()
    state.rpc.mockResolvedValue({ data: [] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  async function mount(query = '') {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    return mountSuspended(ExistingMatches, { props: { widgetId: 'w1', query } })
  }

  const isOpen = (wrapper: { text: () => string }) => wrapper.text().includes(PANEL_TITLE)

  /** Advance past the debounce and let the awaited RPC + render settle. */
  async function settle(ms = SETTLE_MS) {
    await vi.advanceTimersByTimeAsync(ms)
    await nextTick()
    await nextTick()
  }

  it('stays closed while a search that finds nothing runs', async () => {
    const wrapper = await mount()

    await wrapper.setProps({ query: 'something nobody has ever built' })
    await settle()

    expect(state.rpc).toHaveBeenCalled()
    expect(isOpen(wrapper)).toBe(false)
  })

  it('does not open on a keystroke — only once the draft settles', async () => {
    state.library.value = [entry('a', 'Bitcoin price')]
    const wrapper = await mount()

    // Mid-word: the library filter used to match here synchronously and open the
    // panel, which the next keystroke then closed again.
    await wrapper.setProps({ query: 'bitcoin' })
    await nextTick()
    expect(isOpen(wrapper)).toBe(false)

    await settle()
    expect(isOpen(wrapper)).toBe(true)
    expect(wrapper.text()).toContain('Bitcoin price')
  })

  it('keeps a matching marketplace result on screen', async () => {
    state.rpc.mockResolvedValue({
      data: [{
        post_id: 'p1',
        title: 'Weather board',
        description: 'Forecast tiles',
        install_count: 3,
        author_username: 'ada',
        author_display_name: 'Ada',
        artifact: null
      }]
    })
    const wrapper = await mount()

    await wrapper.setProps({ query: 'weather' })
    await settle()

    expect(isOpen(wrapper)).toBe(true)
    expect(wrapper.text()).toContain('Weather board')
  })

  it('rides out a draft that stops matching, then closes once', async () => {
    state.library.value = [entry('a', 'Bitcoin price')]
    const wrapper = await mount()

    await wrapper.setProps({ query: 'bitcoin' })
    await settle()
    expect(isOpen(wrapper)).toBe(true)

    // Reworded past the match: the panel holds rather than snapping shut, so a
    // sentence crossing in and out of matching does not strobe.
    await wrapper.setProps({ query: 'funding rate heatmap by venue' })
    await settle()
    expect(isOpen(wrapper)).toBe(true)

    await settle(GRACE_MS)
    expect(isOpen(wrapper)).toBe(false)
  })

  it('closes immediately when the draft is cleared', async () => {
    state.library.value = [entry('a', 'Bitcoin price')]
    const wrapper = await mount()

    await wrapper.setProps({ query: 'bitcoin' })
    await settle()
    expect(isOpen(wrapper)).toBe(true)

    // No grace period here: the user emptied the box, so holding the panel open
    // would be showing matches for a prompt that no longer exists.
    await wrapper.setProps({ query: '' })
    await nextTick()
    await nextTick()
    expect(isOpen(wrapper)).toBe(false)
  })
})
