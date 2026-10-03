// @vitest-environment nuxt
//
// The empty-widget hero's "Load my Library" tile: a square, scrollable gallery
// of the user's own saved widgets that lives INSIDE the widget box — it must
// never open the side panel — and applies the picked entry's code straight onto
// the widget the same way the photo/camera/embed tiles do (applyStarterCode).
// The tile itself only appears when the library already has applyable widgets.
//
// useWidgetLibrary/useWidgetThumbnails are mocked (same pattern as
// LibrarySavedTab.test.ts) — the real composables share a cached IndexedDB
// connection across tests in one file, which leaks entries between cases.
// useDashboards stays real, same as EmptyHero.test.ts's "Insert website" suite,
// so applyStarterCode's write is verified against the real widget record.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import EmptyHero from '~/components/widgets/EmptyHero.vue'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { getWidgetRecord, isDraftEntry, type LibraryEntry } from '~/widgets/db'

const store = vi.hoisted(() => ({
  library: [] as LibraryEntry[],
  libraryOpen: false,
  loadLibrary: vi.fn(async () => {})
}))

mockNuxtImport('useWidgetLibrary', () => () => ({
  library: ref(store.library),
  libraryOpen: ref(store.libraryOpen),
  loadLibrary: store.loadLibrary,
  // useRecycleBin (wired into useDashboards.clearWidgets) archives every removed
  // widget through this same composable — beforeEach's clearWidgets() would throw
  // in the background without it, even though this suite never asserts on it.
  archiveWidget: vi.fn(async () => {})
}))
mockNuxtImport('useWidgetThumbnails', () => () => ({
  thumbnailFor: () => undefined,
  pictureFor: () => undefined,
  loadThumbnails: vi.fn(async () => {})
}))

function activeScreen() {
  const d = useDashboards().activeDashboard.value
  if (!d) throw new Error('no active screen')
  return d
}

/** A fresh empty widget on the active screen — applyStarterCode's precondition. */
function makeEmptyWidget(): string {
  const { addWidget } = useDashboards()
  const d = activeScreen()
  const id = addWidget(d.id)
  if (!id) throw new Error('addWidget refused')
  return id
}

function clickButton(wrapper: Awaited<ReturnType<typeof mountSuspended>>, label: string) {
  const btn = wrapper.findAll('button').find((b: { text: () => string }) => b.text().trim() === label)
  if (!btn) throw new Error(`no "${label}" button`)
  return btn.trigger('click')
}

function libraryEntry(over: Partial<LibraryEntry> = {}): LibraryEntry {
  return {
    id: 'e1',
    title: 'BTC ticker',
    versions: [{ id: 'v1', prompt: 'BTC ticker', code: 'export function render(ctx){ ctx.mount.textContent = "btc" }', createdAt: Date.now() }],
    activeVersionId: 'v1',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...over
  }
}

let wrapper: Awaited<ReturnType<typeof mountSuspended>> | null = null

describe('EmptyHero — Load my Library', () => {
  beforeEach(() => {
    const { clearWidgets, setCanvasSize } = useDashboards()
    const d = activeScreen()
    d.locked = false
    clearWidgets(d.id)
    setCanvasSize(1200, 800)
    store.library = []
    store.libraryOpen = false
    store.loadLibrary.mockClear()
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  it('hides Load my Library when the library is empty', async () => {
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })

    expect(wrapper.text()).not.toContain('Load my Library')
    expect(store.loadLibrary).toHaveBeenCalled()
  })

  it('hides Load my Library when the library only has drafts', async () => {
    const draft = libraryEntry({ id: 'd1', title: 'Unfinished chat', versions: [], activeVersionId: null, chat: [{ id: 'm1', role: 'user', content: 'hi' }] })
    expect(isDraftEntry(draft)).toBe(true)
    store.library = [draft]
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })

    expect(wrapper.text()).not.toContain('Load my Library')
    expect(wrapper.text()).not.toContain('Unfinished chat')
  })

  it('shows Load my Library once saved widgets exist', async () => {
    store.library = [libraryEntry({ title: 'Weather panel' })]
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })

    expect(wrapper.text()).toContain('Load my Library')
  })

  it('lists saved widgets, most recent first, and applies the picked one onto this widget', async () => {
    store.library = [
      libraryEntry({ id: 'old', title: 'Older widget', updatedAt: 1000 }),
      libraryEntry({ id: 'new', title: 'BTC ticker', updatedAt: 2000 })
    ]
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })

    await clickButton(wrapper, 'Load my Library')
    expect(wrapper.text()).toContain('BTC ticker')
    expect(wrapper.text()).toContain('Older widget')

    const tiles = wrapper.findAll('.empty-hero-library-tile')
    expect(tiles[0]?.exists()).toBe(true)
    expect(wrapper.find('[title="BTC ticker"]').exists()).toBe(true)

    await tiles[0]!.trigger('click')

    const record = await vi.waitFor(async () => {
      const r = await getWidgetRecord(widgetId)
      if (!r?.versions.length) throw new Error('not written yet')
      return r
    })
    const active = record.versions.find((v) => v.id === record.activeVersionId)
    expect(active?.code).toContain('btc')
  })

  // A library entry archived from a widget the agent had SPLIT is a file tree. Copying its
  // entry alone produced a widget whose index.js imported files that never came across —
  // "index.js imports './lib/x.js' but there is no lib/x.js in this widget" on first render.
  it('copies a multi-file entry as a whole tree, not just its entry module', async () => {
    const entry = "import { label } from './lib/sunMoon.js'\nexport function render(ctx){ ctx.mount.textContent = label() }"
    store.library = [libraryEntry({
      id: 'multi',
      title: 'Sun & moon',
      versions: [{
        id: 'v1',
        prompt: 'sun and moon',
        code: entry,
        files: [
          { path: 'index.js', code: entry },
          { path: 'lib/sunMoon.js', code: "export const label = () => 'sun+moon'" }
        ],
        createdAt: Date.now()
      }],
      activeVersionId: 'v1'
    })]
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })
    await clickButton(wrapper, 'Load my Library')
    await wrapper.findAll('.empty-hero-library-tile')[0]!.trigger('click')

    const record = await vi.waitFor(async () => {
      const r = await getWidgetRecord(widgetId)
      if (!r?.versions.length) throw new Error('not written yet')
      return r
    })
    const active = record.versions.find((v) => v.id === record.activeVersionId)
    expect(active?.code).toBe(entry)
    expect(active?.files?.map((f) => f.path)).toEqual(['index.js', 'lib/sunMoon.js'])
  })

  it('a single-file entry still copies with no files key at all', async () => {
    store.library = [libraryEntry({ id: 'single', title: 'BTC ticker' })]
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })
    await clickButton(wrapper, 'Load my Library')
    await wrapper.findAll('.empty-hero-library-tile')[0]!.trigger('click')
    const record = await vi.waitFor(async () => {
      const r = await getWidgetRecord(widgetId)
      if (!r?.versions.length) throw new Error('not written yet')
      return r
    })
    expect(record.versions[0]).not.toHaveProperty('files')
  })

  it('never opens the side panel — the gallery renders inside the widget box', async () => {
    store.library = [libraryEntry({ title: 'Weather panel' })]
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })

    await clickButton(wrapper, 'Load my Library')

    expect(wrapper.text()).toContain('Weather panel')
    expect(store.libraryOpen).toBe(false)
  })

  it('scrolls the gallery inside a wrapper so a large library keeps square tiles', async () => {
    store.library = Array.from({ length: 12 }, (_, i) => (
      libraryEntry({ id: `w${i}`, title: `Widget ${i}`, updatedAt: 1000 + i })
    ))
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })

    await clickButton(wrapper, 'Load my Library')

    expect(wrapper.find('.empty-hero-library-scroll').exists()).toBe(true)
    expect(wrapper.findAll('.empty-hero-library-tile')).toHaveLength(12)
    // Max-height must live on the scrollport, not the grid — otherwise CSS grid
    // compresses every row into the stacked-sliver look from the screenshot.
    expect(wrapper.find('.empty-hero-library-grid').classes()).not.toContain('max-h-56')
    expect(wrapper.find('.empty-hero-library-scroll').classes()).toContain('overflow-y-auto')
  })
})
