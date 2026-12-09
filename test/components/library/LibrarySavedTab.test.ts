// The Library tab: persisted widget entries. This list AUTO-FILLS — every closed
// non-empty widget lands here — so it is the one tab that has to survive being
// large, which is where its search / sort / category / bulk-select kit comes from.
//
// The two things that would quietly do the wrong thing:
//
//   * A DRAFT HAS NO CODE. It is a conversation archived mid-build, so it is
//     RESUMED, not copied, and it cannot be published at all — a published draft
//     would install as a widget that renders nothing.
//   * PUBLISH PROJECTS THE ENTRY THROUGH THE AUTHOR'S SCOPE. What isn't ticked in
//     the dialog must never reach the payload; the versions and the build
//     conversation are opt-in.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { useState } from '#app'
import LibrarySavedTab from '~/components/library/LibrarySavedTab.vue'
import { versionPicture, type VersionPictureOptions } from '~/marketplace/versionPicture'

const { store, notify, stampLibraryEntryOrigin, publishWidgetArtifact } = vi.hoisted(() => ({
  notify: vi.fn(),
  stampLibraryEntryOrigin: vi.fn(async () => {}),
  publishWidgetArtifact: vi.fn((artifact: unknown) => artifact),
  store: {
    library: [] as unknown[],
    account: true,
    mine: false,
    /** The panel is drag-resizable; the meta columns appear as it widens. */
    panelWidth: 320,
    /** Most saved widgets have no capture — that is the whole reason for the list. */
    thumbnail: null as string | null,
    publishResult: { assetId: 'a1', version: 2 } as unknown,
    publishError: null as string | null,
    addWidget: vi.fn(),
    deployFromLibrary: vi.fn(),
    /** Canvas widgets by id: a card whose instance is here offers "See", not Add. */
    placed: [] as Array<{ id: string; hidden?: boolean }>,
    focusWidget: vi.fn(),
    loadLibrary: vi.fn(async () => {}),
    renameLibrary: vi.fn(),
    removeFromLibrary: vi.fn(async () => {}),
    // Organisation: favorites, folders, saved versions, the cleanup of old copies.
    setFavorite: vi.fn(async () => {}),
    keepEntry: vi.fn(async () => {}),
    setInFolder: vi.fn(async () => {}),
    forgetFolder: vi.fn(async () => {}),
    pinVersion: vi.fn(async () => ({ id: 'pinned' })),
    cleanUpRedundantCopies: vi.fn(async () => 0),
    redundant: [] as unknown[],
    startDrag: vi.fn(),
    endLibraryDrag: vi.fn(),
    publish: vi.fn(async () => ({ result: store.publishResult, error: store.publishError })),
    originFromPublish: vi.fn(() => ({ kind: 'widget', assetId: 'a1', version: 2 })),
    openAuth: vi.fn(),
    // The two publish doors: the Sell dialog may refuse (a starter, a compiled copy),
    // and the community icon hands the entry to the post modal.
    canSellLibraryWidget: vi.fn(() => true),
    postLibraryWidget: vi.fn()
  }
}))

vi.mock('~/utils/notify', () => ({ notify }))
vi.mock('~/utils/community/widgetArtifact', () => ({ publishWidgetArtifact }))
vi.mock('~/widgets/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/widgets/db')>()),
  stampLibraryEntryOrigin
}))

mockNuxtImport('useDashboards', () => () => ({
  activeDashboard: ref({ id: 'd1' }),
  addWidget: store.addWidget,
  deployFromLibrary: store.deployFromLibrary,
  workspaces: ref([{ id: 'ws1', name: 'Workspace', dashboards: [{ id: 'd1', name: 'Sport', widgets: store.placed }] }]),
  activeWorkspaceId: ref('ws1'),
  setActiveWorkspace: vi.fn(),
  focusWidget: store.focusWidget,
  toggleWidgetHidden: vi.fn()
}))
mockNuxtImport('useWidgetLibrary', () => () => ({
  library: ref(store.library),
  loadLibrary: store.loadLibrary,
  renameLibrary: store.renameLibrary,
  removeFromLibrary: store.removeFromLibrary,
  setFavorite: store.setFavorite,
  keepEntry: store.keepEntry,
  setInFolder: store.setInFolder,
  forgetFolder: store.forgetFolder,
  pinVersion: store.pinVersion,
  redundantCopies: ref(store.redundant),
  cleanUpRedundantCopies: store.cleanUpRedundantCopies
}))
// The rows show the chosen icon before the captured preview (pictureFor).
mockNuxtImport('useWidgetThumbnails', () => () => ({ thumbnailFor: () => store.thumbnail, pictureFor: () => store.thumbnail, isFresh: () => false, setThumbnail: async () => {} }))
mockNuxtImport('useWidgetDnD', () => () => ({ startDrag: store.startDrag, endLibraryDrag: store.endLibraryDrag, readDrop: () => null }))
mockNuxtImport('useAssetPublish', () => () => ({
  publish: store.publish,
  publishing: ref(false),
  originFromPublish: store.originFromPublish
}))
mockNuxtImport('useShareDialog', () => () => ({
  savedWallet: ref(null),
  requireAccount: () => store.account,
  originIsMine: () => store.mine,
  username: ref('ada')
}))
mockNuxtImport('useAuthModal', () => () => ({ openAuth: store.openAuth }))
// The real useLibraryLayout reads this to decide which columns fit.
mockNuxtImport('usePanelBehavior', () => () => ({ widthFor: () => store.panelWidth }))
mockNuxtImport('useShareHost', () => () => ({
  canSellLibraryWidget: store.canSellLibraryWidget,
  postLibraryWidget: store.postLibraryWidget,
  // The real picture helper, minus the uploaded-picture read (no network in tests).
  versionPictureFor: (_holder: unknown, opts: VersionPictureOptions) => versionPicture({ ...opts, version: 1 })
}))

const HOUR = 3_600_000

function entry(over: Record<string, unknown> = {}) {
  return {
    id: 'e1',
    title: 'BTC chart',
    versions: [{ id: 'v1', code: 'export function render(){}' }],
    activeVersionId: 'v1',
    updatedAt: Date.now() - HOUR,
    createdAt: Date.now() - 2 * HOUR,
    ...over
  }
}

/** Archived mid-conversation: chat but no built version. */
function draft(over: Record<string, unknown> = {}) {
  return entry({ id: 'draft1', title: 'Half-built', versions: [], activeVersionId: null, chat: [{ role: 'user', content: 'a chart' }], ...over })
}

const META = {
  description: 'd',
  category: 'trading',
  subcategory: '',
  tags: ['x'],
  body: '',
  listInMarketplace: true,
  shareToFeed: false,
  feedVisibility: 'public' as const,
  priceUsdc: 0,
  sellerWallet: null,
  media: [],
  scope: { versions: 'head', chat: false },
  royaltyBps: 0
}

beforeEach(() => {
  store.library = [entry()]
  store.account = true
  store.mine = false
  store.panelWidth = 320
  store.thumbnail = null
  store.publishResult = { assetId: 'a1', version: 2 }
  store.publishError = null
  store.redundant = []
  // Persisted prefs live in useState for the app's lifetime, not just in localStorage:
  // reset them, or one test's folder/view/sort leaks into the next.
  useState('nexow-library-view').value = 'all'
  useState('nexow-library-sort').value = 'recent'
  useState('nexow-library-folders').value = []
  publishWidgetArtifact.mockImplementation((artifact: unknown) => artifact)
  localStorage.clear()
  vi.clearAllMocks()
})

// The off-screen capture stage is real infrastructure (mounts a live widget
// runtime to rasterize a picture) that has nothing to do with what this file
// tests — publish projection — so it's stubbed out rather than given a fake
// runtime to drive. onPublish's optional chaining (`captureCode?.(code)`)
// handles the stub not exposing the method, and just skips the capture.
const mount = () => mountSuspended(LibrarySavedTab, { global: { stubs: { WidgetsThumbnailStage: true } } })
const rows = (w: Awaited<ReturnType<typeof mount>>) => w.findAllComponents({ name: 'LibraryRow' })
const titles = (w: Awaited<ReturnType<typeof mount>>) => rows(w).map(r => r.props('title'))
const share = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'MarketplaceShareAssetModal' })
/** A confirm dialog by its title — the tab owns several, and their order is not a contract. */
const confirmModal = (w: Awaited<ReturnType<typeof mount>>, title: string) =>
  w.findAllComponents({ name: 'UiConfirmModal' }).find(m => m.props('title') === title)!
/** Pick an entry of the toolbar's sort-and-filter menu by its label. */
async function pickFilter(w: Awaited<ReturnType<typeof mount>>, label: string) {
  const menu = w.findAllComponents({ name: 'UDropdownMenu' }).find(m => m.find('[data-testid="library-filter"]').exists())!
  const items = (menu.props('items') as Array<Array<{ label: string; onSelect?: () => void }>>).flat()
  items.find(i => i.label === label)!.onSelect!()
  await w.vm.$nextTick()
}
const history = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'LibraryHistoryModal' })

type MenuHost = { findAllComponents: (q: { name: string }) => Array<{ find: (s: string) => { exists: () => boolean }, props: (k: string) => unknown }> }

/** The labels in the first card's ⋯ menu (install, the publish doors, delete). */
function menuLabels(wrapper: MenuHost): string[] {
  const menu = wrapper.findAllComponents({ name: 'UDropdownMenu' }).find(m => m.find('[data-testid="card-more"]').exists())
  if (!menu) return []
  return (menu.props('items') as Array<Array<{ label: string }>>).flat().map(i => i.label)
}

/** Pick an item of the first card's ⋯ menu the way the menu would. */
async function pickMenu(wrapper: MenuHost, label: string) {
  const menu = wrapper.findAllComponents({ name: 'UDropdownMenu' }).find(m => m.find('[data-testid="card-more"]').exists())!
  const items = (menu.props('items') as Array<Array<{ label: string; onSelect?: () => void }>>).flat()
  items.find(i => i.label === label)!.onSelect!()
  await nextTick()
}
const pickDelete = (wrapper: MenuHost) => pickMenu(wrapper, 'Delete saved widget')

describe('LibrarySavedTab', () => {
  describe('with an empty library', () => {
    it('welcomes instead of showing an empty toolbar', async () => {
      store.library = []
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Your widget library')
      expect(wrapper.find('input').exists()).toBe(false)
    })

    it('adds a widget to the active screen', async () => {
      store.library = []
      const wrapper = await mount()
      await wrapper.findAll('button').find(b => b.text().includes('Add widget'))!.trigger('click')

      expect(store.addWidget).toHaveBeenCalledWith('d1')
    })
  })

  describe('searching', () => {
    beforeEach(() => {
      store.library = [
        entry({ id: 'a', title: 'BTC chart', meta: { description: 'candles', tags: ['crypto'] } }),
        entry({ id: 'b', title: 'Order book', meta: { description: 'depth', tags: ['trading'] } })
      ]
    })

    it('matches on the title', async () => {
      const wrapper = await mount()
      await wrapper.find('input').setValue('order')

      expect(titles(wrapper)).toEqual(['Order book'])
    })

    it('matches on the description and the tags too', async () => {
      const wrapper = await mount()

      await wrapper.find('input').setValue('candles')
      expect(titles(wrapper)).toEqual(['BTC chart'])

      await wrapper.find('input').setValue('trading')
      expect(titles(wrapper)).toEqual(['Order book'])
    })

    // Typing "grafico" should still find "Gráfico" — a search that respected
    // accents would look broken to anyone typing without a compose key.
    it('ignores accents and case', async () => {
      store.library = [entry({ title: 'Gráfico BTC' })]
      const wrapper = await mount()
      await wrapper.find('input').setValue('GRAFICO')

      expect(titles(wrapper)).toEqual(['Gráfico BTC'])
    })

    it('says so when nothing matches', async () => {
      const wrapper = await mount()
      await wrapper.find('input').setValue('nothing here')

      expect(wrapper.text()).toContain('No saved widget matches your search.')
      expect(rows(wrapper)).toHaveLength(0)
    })
  })

  describe('sorting', () => {
    beforeEach(() => {
      store.library = [
        entry({ id: 'a', title: 'Zebra', updatedAt: Date.now() - 5 * HOUR, versions: [{ id: 'v1', code: 'c' }, { id: 'v2', code: 'c' }] }),
        entry({ id: 'b', title: 'Alpha', updatedAt: Date.now() - HOUR, versions: [{ id: 'v1', code: 'c' }] })
      ]
    })

    // "What was I just working on" is the question this list is usually asked.
    it('defaults to most recently edited first', async () => {
      const wrapper = await mount()

      expect(titles(wrapper)).toEqual(['Alpha', 'Zebra'])
    })

    it('sorts by name', async () => {
      const wrapper = await mount()
      await pickFilter(wrapper, 'Name')

      expect(titles(wrapper)).toEqual(['Alpha', 'Zebra'])
    })

    it('sorts by version count, deepest first', async () => {
      const wrapper = await mount()
      await pickFilter(wrapper, 'Versions')

      expect(titles(wrapper)).toEqual(['Zebra', 'Alpha'])
    })

    // The sort is a preference, not session state — it survives a reload.
    it('remembers the sort across mounts', async () => {
      const first = await mount()
      await pickFilter(first, 'Name')

      expect(localStorage.getItem('nexow-library-sort')).toContain('name')
    })
  })

  // A live widget owns ONE card, refreshed by every build; its versions live inside it.
  // Older automatic copies (filed before that) fold under the card of the same widget —
  // `lineage.id` is what says "same widget" — unless the owner starred, filed or saved
  // them, in which case they are cards of their own.
  describe('cards and history', () => {
    const WEATHER = { id: 'lin-weather', createdAt: 1 }

    beforeEach(() => {
      store.library = [
        entry({ id: 'w2', title: 'Weather Savigny-vd', updatedAt: Date.now() - 24 * 60_000, lineage: WEATHER, versions: [{ id: 'v1', code: 'c', prompt: 'a weather widget' }, { id: 'v2', code: 'c2', prompt: 'make it blue' }], activeVersionId: 'v2' }),
        entry({ id: 'w1', title: 'Weather Savigny-vd', updatedAt: Date.now() - 27 * 60_000, lineage: WEATHER, versions: [{ id: 'v1', code: 'c' }] }),
        entry({ id: 'other', title: 'Widget 1', updatedAt: Date.now() - 2 * 60 * 60_000 })
      ]
    })

    it('shows one card per widget, headed by the most recent entry', async () => {
      const wrapper = await mount()

      expect(titles(wrapper)).toEqual(['Weather Savigny-vd', 'Widget 1'])
      // One badge per card: the version count is no longer stamped on the picture —
      // the history chip holds the versions.
      expect(rows(wrapper)[0]!.props('version')).toBeUndefined()
    })

    it('says how many older copies sit behind the card', async () => {
      const wrapper = await mount()

      expect(wrapper.find('[data-testid="card-history"]').text()).toBe('+1')
    })

    // One version and no older copies: there is no history to open.
    it('gives a lone single-version entry no history button', async () => {
      store.library = [entry()]
      const wrapper = await mount()

      expect(wrapper.find('[data-testid="card-history"]').exists()).toBe(false)
    })

    it('opens the history of the card it was asked from', async () => {
      const wrapper = await mount()
      expect(history(wrapper).props('open')).toBe(false)

      await wrapper.find('[data-testid="card-history"]').trigger('click')
      expect(history(wrapper).props('open')).toBe(true)
      expect(history(wrapper).props('entry')).toMatchObject({ id: 'w2' })
      expect(history(wrapper).props('olderCopies').map((e: { id: string }) => e.id)).toEqual(['w1'])
    })

    it('saves a version as its own card, named after the widget and its number', async () => {
      const wrapper = await mount()
      await wrapper.find('[data-testid="card-history"]').trigger('click')

      history(wrapper).vm.$emit('pin', 'v1', 1)
      await vi.waitFor(() => expect(store.pinVersion).toHaveBeenCalled())
      expect(store.pinVersion).toHaveBeenCalledWith(expect.objectContaining({ id: 'w2' }), 'v1', 'Weather Savigny-vd · v1')
    })

    it('deploys the exact older copy picked in the history', async () => {
      const wrapper = await mount()
      await wrapper.find('[data-testid="card-history"]').trigger('click')

      history(wrapper).vm.$emit('deploy', store.library[1])
      expect(store.deployFromLibrary).toHaveBeenCalledWith(expect.objectContaining({ id: 'w1' }))
    })

    it('keeps an older copy on request', async () => {
      const wrapper = await mount()
      await wrapper.find('[data-testid="card-history"]').trigger('click')

      history(wrapper).vm.$emit('keep', store.library[1])
      await vi.waitFor(() => expect(store.keepEntry).toHaveBeenCalledWith('w1'))
    })

    // Something the owner chose to keep is never hidden behind another card.
    it('shows a starred, filed or saved older copy as a card of its own', async () => {
      for (const mark of [{ favorite: true }, { folderIds: ['f1'] }, { pinned: true }]) {
        store.library = [
          entry({ id: 'w2', title: 'Weather', updatedAt: 2, lineage: WEATHER }),
          entry({ id: 'w1', title: 'Weather v1', updatedAt: 1, lineage: WEATHER, ...mark })
        ]
        const wrapper = await mount()
        expect(titles(wrapper).sort()).toEqual(['Weather', 'Weather v1'])
      }
    })

    // Two widgets can share a name and have nothing else in common; a fork MINTS a new
    // lineage precisely because it has stopped being the same widget.
    it('does not group by name', async () => {
      store.library = [
        entry({ id: 'a', title: 'Weather', updatedAt: 2 }),
        entry({ id: 'b', title: 'Weather', updatedAt: 1 })
      ]
      const wrapper = await mount()

      expect(rows(wrapper)).toHaveLength(2)
    })

    it('treats a fork as its own widget', async () => {
      store.library = [
        entry({ id: 'a', title: 'Weather', updatedAt: 2, lineage: { id: 'lin-a', createdAt: 1 } }),
        entry({ id: 'b', title: 'Weather (fork)', updatedAt: 1, lineage: { id: 'lin-b', createdAt: 2, forkedFrom: { lineageId: 'lin-a', atVersion: 1, at: 1 } } })
      ]
      const wrapper = await mount()

      expect(rows(wrapper)).toHaveLength(2)
    })

    // Selection mode turns a card into a checkbox; buttons on it would be a second
    // meaning for the same click.
    it('hides the star and history while selecting', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Select widgets"]').trigger('click')

      expect(wrapper.find('[data-testid="card-history"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="card-favorite"]').exists()).toBe(false)
    })
  })

  describe('favorites, folders and saved versions', () => {
    beforeEach(() => {
      useState('nexow-library-folders').value = [{ id: 'f1', name: 'Trabajo', color: 0 }]
      store.library = [
        entry({ id: 'a', title: 'Starred', favorite: true, updatedAt: 3 }),
        entry({ id: 'b', title: 'Filed', folderIds: ['f1'], updatedAt: 2 }),
        entry({ id: 'c', title: 'Saved v3', pinned: true, updatedAt: 1 })
      ]
    })

    it('stars and unstars a card', async () => {
      const wrapper = await mount()
      const stars = wrapper.findAll('[data-testid="card-favorite"]')

      await stars[0]!.trigger('click')
      expect(store.setFavorite).toHaveBeenCalledWith('a', false)
      await stars[1]!.trigger('click')
      expect(store.setFavorite).toHaveBeenCalledWith('b', true)
    })

    it('narrows to favorites, to saved versions, and back to everything', async () => {
      const wrapper = await mount()

      await wrapper.find('[data-testid="rail-favorites"]').trigger('click')
      expect(titles(wrapper)).toEqual(['Starred'])
      await wrapper.find('[data-testid="rail-saved"]').trigger('click')
      expect(titles(wrapper)).toEqual(['Saved v3'])
      await wrapper.find('[data-testid="rail-all"]').trigger('click')
      expect(titles(wrapper)).toEqual(['Starred', 'Filed', 'Saved v3'])
    })

    it('opens a folder and shows only what is filed in it', async () => {
      const wrapper = await mount()
      await wrapper.find('[data-testid="rail-folder"] button').trigger('click')

      expect(titles(wrapper)).toEqual(['Filed'])
    })

    it('says what an empty mailbox is for, rather than "no match"', async () => {
      store.library = [entry()]
      const wrapper = await mount()
      await wrapper.find('[data-testid="rail-favorites"]').trigger('click')

      expect(wrapper.find('[data-testid="library-empty-view"]').text()).toContain('Star the widgets')
    })

    it('badges a saved version as saved', async () => {
      const wrapper = await mount()

      expect(rows(wrapper)[2]!.props('badge')).toBe('Saved')
    })

    it('shows the folders a card is filed in', async () => {
      const wrapper = await mount()

      expect(wrapper.findAll('[data-testid="card-folder"]').map(f => f.text())).toEqual(['Trabajo'])
    })

    it('files a card from its folder menu', async () => {
      const wrapper = await mount()
      const menu = wrapper.findAllComponents({ name: 'UDropdownMenu' }).find(m => m.find('[data-testid="card-folders"]').exists())!
      const items = (menu.props('items') as Array<Array<{ label: string; onUpdateChecked?: (v: boolean) => void }>>).flat()

      items.find(i => i.label === 'Trabajo')!.onUpdateChecked!(true)
      expect(store.setInFolder).toHaveBeenCalledWith('a', 'f1', true)
    })
  })

  describe('cleaning up old automatic copies', () => {
    it('offers nothing when no copy is redundant', async () => {
      const wrapper = await mount()

      expect(wrapper.find('[data-testid="library-cleanup-banner"]').exists()).toBe(false)
    })

    it('counts the redundant copies and asks before deleting them', async () => {
      store.redundant = [entry({ id: 'old1' }), entry({ id: 'old2' })]
      const wrapper = await mount()

      expect(wrapper.find('[data-testid="library-cleanup-banner"]').text()).toContain('2 repeated automatic copies')
      await wrapper.find('[data-testid="library-cleanup"]').trigger('click')
      const modal = confirmModal(wrapper, 'Clean up repeated copies?')
      expect(modal.props('open')).toBe(true)
      expect(store.cleanUpRedundantCopies).not.toHaveBeenCalled()

      modal.vm.$emit('confirm')
      await vi.waitFor(() => expect(store.cleanUpRedundantCopies).toHaveBeenCalled())
    })
  })

  // A widget is the 9:16 phone card of Discover and the Store at every panel width:
  // two columns in a slim panel, more as it widens. A card without a capture wears
  // generated art and the widget's glyph rather than an empty frame.
  describe('shape', () => {
    it('is a grid of phone cards in a slim panel and a wide one', async () => {
      const wrapper = await mount()
      expect(wrapper.findAll('[data-testid="library-phone-card"]')).toHaveLength(1)
      expect(wrapper.find('.lib-line').exists()).toBe(false)
      expect(wrapper.find('.grid-cols-2').exists()).toBe(true)

      store.panelWidth = 960
      const wide = await mount()
      expect(wide.findAll('[data-testid="library-phone-card"]')).toHaveLength(1)
      expect(wide.find('.lib-tile').exists()).toBe(false)
      expect(wide.find('.grid-cols-6').exists()).toBe(true)
    })

    // The filter chips are `button.capitalize` and carry the same words, so match
    // the column itself (`span.capitalize`) rather than the panel's whole text.
    it('shows the category once there is room for the column', async () => {
      store.library = [entry({ meta: { category: 'trading' } })]

      const narrow = await mount()
      expect(narrow.find('span.capitalize').exists()).toBe(false)

      store.panelWidth = 640
      const wide = await mount()
      expect(wide.find('span.capitalize').text()).toBe('Trading')
    })

    // An uncategorised entry leaves the column empty rather than inventing a label.
    it('leaves the column out for an entry with no category', async () => {
      store.panelWidth = 640
      const wrapper = await mount()

      expect(wrapper.find('span.capitalize').exists()).toBe(false)
    })

    // The capture IS the card: it fills it, fitted over a blur of itself, so there
    // is no separate preview to open. No capture → generated art, not a blank.
    it('fills the card with the capture, or with generated art when there is none', async () => {
      const bare = await mount()
      expect(bare.find('[data-testid="library-phone-art"]').exists()).toBe(true)
      expect(bare.find('button.lib-phone__site').exists()).toBe(false)

      store.thumbnail = 'data:image/png;base64,x'
      const captured = await mount()
      expect(captured.find('[data-testid="library-phone-art"]').exists()).toBe(false)
      expect(captured.find('img.phone-backdrop').attributes('src')).toBe('data:image/png;base64,x')
      expect(captured.find('img[alt="BTC chart"]').classes()).toContain('object-contain')
    })
  })

  // A widget that embeds a site paints NOTHING itself: the host lays the real page
  // over the sandbox, and the capture is taken inside that sandbox — so its stored
  // thumbnail is a white rectangle. These rows drop it and wear the site instead.
  describe('embedded sites', () => {
    const embedEntry = (url: string) => entry({
      title: 'bloomberg.com',
      versions: [{ id: 'v1', code: `await ctx.embed.web({ url: "${url}", title: "bloomberg.com" })` }]
    })

    it('drops the blank capture and wears the site mark', async () => {
      store.thumbnail = 'data:image/png;base64,blank'
      store.library = [embedEntry('https://www.bloomberg.com/markets')]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.props('thumbnail')).toBeUndefined()
      expect(wrapper.findComponent({ name: 'LibrarySiteIcon' }).exists()).toBe(true)
    })

    // The point of the exercise: the box still opens something — the site — where
    // before it opened a white image.
    it('keeps the preview button, showing the site behind it', async () => {
      store.library = [embedEntry('https://www.bloomberg.com/markets')]
      const wrapper = await mount()

      expect(wrapper.find('button.lib-phone__site').attributes('aria-label'))
        .toBe('Show a preview of bloomberg.com')
      expect(rows(wrapper)[0]!.vm.$slots.preview).toBeTypeOf('function')
    })

    // A click on the card means "tick this" while selecting. Asking to see the site
    // must not also pick it for a bulk delete.
    it('opening the site preview does not select the card', async () => {
      store.library = [embedEntry('https://www.bloomberg.com/markets')]
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Select widgets"]').trigger('click')

      await wrapper.find('button.lib-phone__site').trigger('click')
      expect(wrapper.text()).toContain('0 selected')
    })

    // A widget that renders its own DOM must keep its capture — this path must not
    // become "widgets whose code mentions a URL lose their preview".
    it('leaves an ordinary widget’s capture alone', async () => {
      store.thumbnail = 'data:image/png;base64,x'
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.props('thumbnail')).toBe('data:image/png;base64,x')
      expect(wrapper.findComponent({ name: 'LibrarySiteIcon' }).exists()).toBe(false)
    })
  })

  describe('category filter', () => {
    const categoryLabels = (w: Awaited<ReturnType<typeof mount>>) => {
      const menu = w.findAllComponents({ name: 'UDropdownMenu' }).find(m => m.find('[data-testid="library-filter"]').exists())!
      return (menu.props('items') as Array<Array<{ label: string; type?: string }>>).slice(2).flat()
        .filter(i => i.type === 'checkbox').map(i => i.label)
    }

    // A filter that can only ever narrow to nothing is noise.
    it('offers no categories when nothing is categorised', async () => {
      const wrapper = await mount()

      expect(categoryLabels(wrapper)).toEqual([])
    })

    it('offers one per category actually present, sorted, after "All categories"', async () => {
      store.library = [
        entry({ id: 'a', title: 'A', meta: { category: 'trading' } }),
        entry({ id: 'b', title: 'B', meta: { category: 'markets' } }),
        entry({ id: 'c', title: 'C', meta: { category: 'trading' } }),
        entry({ id: 'd', title: 'D' })
      ]
      const wrapper = await mount()

      expect(categoryLabels(wrapper)).toHaveLength(3)
      expect(categoryLabels(wrapper)[0]).toBe('All categories')
    })

    it('filters to one category and back', async () => {
      store.library = [
        entry({ id: 'a', title: 'A', meta: { category: 'trading' } }),
        entry({ id: 'b', title: 'B', meta: { category: 'markets' } })
      ]
      const wrapper = await mount()

      await pickFilter(wrapper, categoryLabels(wrapper)[1]!)
      expect(titles(wrapper)).toEqual(['B'])

      await pickFilter(wrapper, 'All categories')
      expect(titles(wrapper)).toEqual(['A', 'B'])
    })
  })

  // The line's right-hand column is a column, not a sentence: twenty rows each
  // spelling out "edited 6m ago" is exactly the noise the list is meant to remove.
  // The full phrase survives in the expanded family, which is read, not scanned.
  describe('the edited stamp', () => {
    it.each([
      [30_000, 'now'],
      [5 * 60_000, '5m'],
      [3 * HOUR, '3h'],
      [3 * 24 * HOUR, '3d']
    ])('renders %ims ago as "%s"', async (ago, expected) => {
      store.library = [entry({ updatedAt: Date.now() - ago })]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.props('subtitle')).toBe(expected)
    })

    // Past a week a relative stamp stops meaning anything.
    it('falls back to a date beyond a week', async () => {
      const then = Date.now() - 30 * 24 * HOUR
      store.library = [entry({ updatedAt: then })]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.props('subtitle')).toContain(new Date(then).toLocaleDateString())
    })

    it('falls back to the created time when never edited', async () => {
      store.library = [entry({ updatedAt: undefined, createdAt: Date.now() - 2 * HOUR })]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.props('subtitle')).toBe('2h')
    })

    it('shows nothing for an entry with no timestamps at all', async () => {
      store.library = [entry({ updatedAt: undefined, createdAt: undefined })]
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.props('subtitle')).toBe('')
    })
  })

  describe('drafts', () => {
    beforeEach(() => {
      store.library = [draft()]
    })

    // Deploying a draft as a copy would put a codeless widget on the canvas, so
    // the action is Resume — the same call, a different promise to the user.
    it('offers Resume rather than Add copy', async () => {
      const wrapper = await mount()

      expect(wrapper.find('button[aria-label="Resume conversation on canvas"]').exists()).toBe(true)
      expect(wrapper.find('button[aria-label="Add copy to canvas"]').exists()).toBe(false)
    })

    it('badges it as a draft', async () => {
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.props('badge')).toBe('Draft')
    })

    // There is no code to publish; either door would fail on submit.
    it('cannot be published', async () => {
      const wrapper = await mount()

      expect(menuLabels(wrapper as never)).not.toContain('Sell on Marketplace')
      expect(menuLabels(wrapper as never)).not.toContain('Post to community')
    })

    it('a built entry offers Add copy and both publish doors', async () => {
      store.library = [entry()]
      const wrapper = await mount()

      expect(wrapper.find('button[aria-label="Add copy to canvas"]').exists()).toBe(true)
      expect(menuLabels(wrapper as never)).toContain('Post to community')
      expect(menuLabels(wrapper as never)).toContain('Sell on Marketplace')
      expect(rows(wrapper)[0]!.props('badge')).toBeUndefined()
    })
  })

  describe('entry actions', () => {
    it('renames an entry', async () => {
      const wrapper = await mount()

      rows(wrapper)[0]!.vm.$emit('rename', 'Renamed')
      expect(store.renameLibrary).toHaveBeenCalledWith('e1', 'Renamed')
    })

    it('deploys a copy onto the canvas', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Add copy to canvas"]').trigger('click')

      expect(store.deployFromLibrary).toHaveBeenCalledWith(store.library[0])
    })

    it('offers See instead of Add when the widget is already on a screen, and never places a second one', async () => {
      const first = store.library[0] as { sourceWidgetId?: string }
      first.sourceWidgetId = 'live-1'
      store.placed.splice(0, store.placed.length, { id: 'live-1' })
      try {
        const wrapper = await mount()
        expect(wrapper.find('[data-testid="card-placement"]').text()).toContain('Sport')
        await wrapper.find('[data-testid="card-see-on-screen"]').trigger('click')
        expect(store.focusWidget).toHaveBeenCalledWith('d1', 'live-1')
        expect(store.deployFromLibrary).not.toHaveBeenCalled()
      } finally {
        delete first.sourceWidgetId
        store.placed.splice(0)
      }
    })

    it('heads the plain view with drafts and the six most recent, then the rest', async () => {
      const saved = store.library
      store.library = [
        ...Array.from({ length: 8 }, (_, i) => entry({ id: `w${i}`, title: `W${i}`, sourceWidgetId: `src${i}`, updatedAt: Date.now() - i * HOUR })),
        entry({ id: 'd', title: 'Draft', versions: [], activeVersionId: null, chat: [{ role: 'user', content: 'hi' }], sourceWidgetId: 'srcd' })
      ]
      try {
        const wrapper = await mount()
        expect(wrapper.findAll('[data-testid="library-section"]').map((h) => h.text())).toEqual(['Drafts', 'Recent', 'All widgets'])
        // A search is not the plain view: one flat list.
        await wrapper.find('input').setValue('W1')
        await nextTick()
        expect(wrapper.findAll('[data-testid="library-section"]')).toHaveLength(0)
      } finally {
        store.library = saved
      }
    })

    it('switches between the cards and a list', async () => {
      const wrapper = await mount()
      await wrapper.find('[data-testid="library-display-list"]').trigger('click')
      expect(rows(wrapper)[0]!.props('layout')).toBe('row')
      await wrapper.find('[data-testid="library-display-grid"]').trigger('click')
      expect(rows(wrapper)[0]!.props('layout')).toBe('phone')
    })

    it('duplicates only on purpose, from the menu', async () => {
      const wrapper = await mount()
      await pickMenu(wrapper as never, 'Duplicate')
      expect(store.deployFromLibrary).toHaveBeenCalledWith(store.library[0], undefined, { duplicate: true })
    })

    it('drags an entry onto the canvas', async () => {
      const wrapper = await mount()
      const evt = { dataTransfer: {} }

      rows(wrapper)[0]!.vm.$emit('dragstart', evt)
      expect(store.startDrag).toHaveBeenCalledWith(evt, 'library', 'e1', 'BTC chart')
    })

    it('asks before deleting, naming the entry', async () => {
      const wrapper = await mount()
      await pickDelete(wrapper as never)

      const modal = confirmModal(wrapper, 'Delete saved widget?')
      expect(modal.props('open')).toBe(true)
      expect(modal.props('description')).toContain('BTC chart')
      expect(store.removeFromLibrary).not.toHaveBeenCalled()
    })

    it('deletes once confirmed', async () => {
      const wrapper = await mount()
      await pickDelete(wrapper as never)
      confirmModal(wrapper, 'Delete saved widget?').vm.$emit('confirm')

      expect(store.removeFromLibrary).toHaveBeenCalledWith('e1')
    })
  })

  describe('selection mode', () => {
    beforeEach(() => {
      store.library = [entry({ id: 'a', title: 'A' }), entry({ id: 'b', title: 'B' })]
    })

    const enterSelect = (w: Awaited<ReturnType<typeof mount>>) =>
      w.find('button[aria-label="Select widgets"]').trigger('click')

    it('swaps the per-row actions for a checkbox', async () => {
      const wrapper = await mount()
      await enterSelect(wrapper)

      expect(wrapper.find('[data-testid="card-more"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('0 selected')
    })

    // A row click means "select" in this mode, so dragging one to the canvas or
    // renaming it in place would be an accident waiting to happen.
    it('turns off dragging and inline rename while selecting', async () => {
      const wrapper = await mount()
      await enterSelect(wrapper)

      expect(rows(wrapper)[0]!.props('draggable')).toBe(false)
      expect(rows(wrapper)[0]!.props('editable')).toBe(false)
    })

    it('selects and deselects by clicking a row', async () => {
      const wrapper = await mount()
      await enterSelect(wrapper)

      rows(wrapper)[0]!.vm.$emit('click')
      await wrapper.vm.$nextTick()
      expect(wrapper.text()).toContain('1 selected')

      rows(wrapper)[0]!.vm.$emit('click')
      await wrapper.vm.$nextTick()
      expect(wrapper.text()).toContain('0 selected')
    })

    it('selects all and then none', async () => {
      const wrapper = await mount()
      await enterSelect(wrapper)

      await wrapper.findAll('button').find(b => b.text() === 'Select all')!.trigger('click')
      expect(wrapper.text()).toContain('2 selected')

      await wrapper.findAll('button').find(b => b.text() === 'Select none')!.trigger('click')
      expect(wrapper.text()).toContain('0 selected')
    })

    // "All" means all VISIBLE — with a filter on, the button must not silently
    // select the entries the search is hiding.
    it('select-all covers only what the filter left showing', async () => {
      const wrapper = await mount()
      await wrapper.find('input').setValue('A')
      await enterSelect(wrapper)

      await wrapper.findAll('button').find(b => b.text() === 'Select all')!.trigger('click')
      expect(wrapper.text()).toContain('1 selected')
    })

    it('cannot delete with nothing selected', async () => {
      const wrapper = await mount()
      await enterSelect(wrapper)
      const del = wrapper.findAllComponents({ name: 'UButton' }).find(b => b.props('label') === 'Delete')!

      expect(del.props('disabled')).toBe(true)
    })

    it('bulk-deletes every selected entry and leaves the mode', async () => {
      const wrapper = await mount()
      await enterSelect(wrapper)
      await wrapper.findAll('button').find(b => b.text() === 'Select all')!.trigger('click')
      await wrapper.findAll('button').find(b => b.text() === 'Delete')!.trigger('click')

      confirmModal(wrapper, 'Delete selected widgets').vm.$emit('confirm')
      await vi.waitFor(() => expect(store.removeFromLibrary).toHaveBeenCalledTimes(2))

      expect(store.removeFromLibrary).toHaveBeenCalledWith('a')
      expect(store.removeFromLibrary).toHaveBeenCalledWith('b')
      await vi.waitFor(() => expect(wrapper.text()).not.toContain('selected'))
    })

    // Leaving and re-entering must not carry a stale selection into a bulk delete.
    it('clears the selection when the mode is left', async () => {
      const wrapper = await mount()
      await enterSelect(wrapper)
      await wrapper.findAll('button').find(b => b.text() === 'Select all')!.trigger('click')

      await enterSelect(wrapper)
      await enterSelect(wrapper)
      expect(wrapper.text()).toContain('0 selected')
    })
  })

  describe('publishing', () => {
    /** The marketplace icon: the Sell dialog. */
    const openPublish = async (w: Awaited<ReturnType<typeof mount>>) =>
      pickMenu(w as never, 'Sell on Marketplace')

    it('will not open the dialog without an account', async () => {
      store.account = false
      const wrapper = await mount()
      await openPublish(wrapper)

      expect(share(wrapper).props('open')).toBe(false)
    })

    it('primes the dialog with what the author can choose to include', async () => {
      store.library = [entry({
        versions: [{ id: 'v1', code: 'a' }, { id: 'v2', code: 'b' }],
        activeVersionId: 'v2',
        chat: [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'y' }]
      })]
      const wrapper = await mount()
      await openPublish(wrapper)

      expect(share(wrapper).props('open')).toBe(true)
      expect(share(wrapper).props('versionCount')).toBe(2)
      expect(share(wrapper).props('chatCount')).toBe(2)
      expect(share(wrapper).props('isWebsite')).toBe(false)
    })

    // A website (or photo, or video) is someone else's content: the host refuses the
    // sale out loud, and the Sell dialog never opens.
    it('does not open the Sell dialog when the host refuses the sale', async () => {
      const { embedWidgetCode } = await import('~/utils/dashboard/embedWidget')
      const website = entry({
        versions: [{ id: 'v1', code: embedWidgetCode({ url: 'https://example.com/' }) }],
        activeVersionId: 'v1'
      })
      store.library = [website]
      store.canSellLibraryWidget.mockReturnValueOnce(false)
      const wrapper = await mount()
      await openPublish(wrapper)

      expect(store.canSellLibraryWidget).toHaveBeenCalledWith(website)
      expect(share(wrapper).props('open')).toBe(false)
    })

    it('posts from the community icon, without opening the Sell dialog', async () => {
      const { imageWidgetCode } = await import('~/utils/dashboard/imageWidget')
      const photo = entry({
        title: 'Mood board',
        versions: [{ id: 'v1', code: imageWidgetCode({ url: 'https://cdn.example/mood.png', title: 'Mood board' }) }],
        activeVersionId: 'v1'
      })
      store.library = [photo]
      const wrapper = await mount()
      await pickMenu(wrapper as never, 'Post to community')

      // With the off-screen capture the post uses when the entry has no picture yet.
      expect(store.postLibraryWidget).toHaveBeenCalledWith(photo, expect.any(Function))
      expect(share(wrapper).props('open')).toBe(false)
    })

    // The author confirms the picture the listing will carry, so it is the one that ships.
    it('shows the row picture with its version number, and ships it', async () => {
      store.thumbnail = 'data:image/jpeg;base64,cm93'
      const wrapper = await mount()
      await openPublish(wrapper)

      expect(share(wrapper).props()).toMatchObject({
        thumbnail: 'data:image/jpeg;base64,cm93',
        versionNumber: 1,
        canRetakeThumbnail: true
      })

      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(publishWidgetArtifact).toHaveBeenCalled())
      expect(publishWidgetArtifact).toHaveBeenCalledWith(
        expect.objectContaining({ thumbnail: 'data:image/jpeg;base64,cm93' }),
        META.scope
      )
    })

    // The scope is the whole point of the dialog: what isn't ticked never leaves
    // the device.
    it('projects the entry through the chosen scope', async () => {
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(publishWidgetArtifact).toHaveBeenCalled())

      expect(publishWidgetArtifact).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'widget', title: 'BTC chart' }),
        META.scope
      )
    })

    // The projection returns null when there is nothing runnable to ship.
    it('refuses to publish when the projection comes back empty', async () => {
      publishWidgetArtifact.mockReturnValueOnce(null as never)
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' })))

      expect(store.publish).not.toHaveBeenCalled()
    })

    it('publishes the projected payload', async () => {
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.publish).toHaveBeenCalled())

      expect(store.publish).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'widget',
        description: 'd',
        parentAssetId: null,
        sourcePostId: null
      }))
    })

    it('continues the lineage of an entry that came from the marketplace', async () => {
      const origin = { assetId: 'a-old', sourcePostId: 'p-old', version: 3, authorUsername: 'bob' }
      store.library = [entry({ origin })]
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.publish).toHaveBeenCalled())

      expect(store.publish).toHaveBeenCalledWith(expect.objectContaining({
        parentAssetId: 'a-old',
        sourcePostId: 'p-old'
      }))
      expect(store.originFromPublish).toHaveBeenCalledWith('widget', store.publishResult, 'ada', origin)
    })

    // The list is rebuilt from the DB, so the new version badge only appears if
    // the stamp is followed by a reload.
    it('stamps the origin and reloads the list', async () => {
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.loadLibrary).toHaveBeenCalled())

      expect(stampLibraryEntryOrigin).toHaveBeenCalledWith('e1', { kind: 'widget', assetId: 'a1', version: 2 })
      await vi.waitFor(() => expect(share(wrapper).props('open')).toBe(false))
    })

    // A stamp is bookkeeping; the asset is already live, so a failed write must
    // not present the publish as failed.
    it('still reports success when the stamp write fails', async () => {
      stampLibraryEntryOrigin.mockRejectedValueOnce(new Error('idb closed'))
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() =>
        expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'success' })))
    })

    it('opens auth when the publish is rejected as signed-out', async () => {
      store.publishError = 'notSignedIn'
      store.publishResult = null
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.openAuth).toHaveBeenCalledWith('email'))

      expect(stampLibraryEntryOrigin).not.toHaveBeenCalled()
    })

    it('leaves the entry unstamped and the dialog open when publishing fails', async () => {
      store.publishError = 'failed'
      store.publishResult = null
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' })))

      expect(stampLibraryEntryOrigin).not.toHaveBeenCalled()
      expect(share(wrapper).props('open')).toBe(true)
    })
  })
})
