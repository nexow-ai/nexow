// The Screens tab of the Library panel: live screens you can archive, plus the
// archive itself, which is also the publish surface.
//
// The load-bearing behaviour is LINEAGE. Publishing an entry that already carries
// an origin must continue that asset's chain (parentAssetId + a re-stamp), not
// start a second listing of the same screen. Get that wrong and every republish
// forks the marketplace.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import LibraryScreensTab from '~/components/library/LibraryScreensTab.vue'

const { store, notify } = vi.hoisted(() => ({
  notify: vi.fn(),
  store: {
    dashboards: [] as unknown[],
    screenLibrary: [] as unknown[],
    username: 'ada',
    account: true,
    mine: false,
    publishResult: { assetId: 'a1', version: 2 } as unknown,
    publishError: null as string | null,
    setActive: vi.fn(),
    addWidget: vi.fn(),
    saveScreen: vi.fn(async () => ({ id: 'e-new' })),
    renameScreenEntry: vi.fn(),
    removeScreenEntry: vi.fn(async () => {}),
    stampScreenOrigin: vi.fn(async () => {}),
    installScreen: vi.fn(async () => 'd-new'),
    renameDashboard: vi.fn(),
    pictures: {} as Record<string, string>,
    outdated: [] as string[],
    requestShot: vi.fn(),
    backfillEntry: vi.fn(async () => {}),
    publish: vi.fn(async () => ({ result: store.publishResult, error: store.publishError })),
    originFromPublish: vi.fn(() => ({ kind: 'screen', assetId: 'a1', version: 2 })),
    openAuth: vi.fn()
  }
}))

vi.mock('~/utils/notify', () => ({ notify }))

// What the dialog shows: the drawing itself is ~/marketplace/layoutPicture's to test; here it
// is a picture the test lands by hand.
const drawing = vi.hoisted(() => ({ screens: null as unknown, land: (_src: string) => {} }))
vi.mock('~/marketplace/layoutPicture', async () => {
  const { markRaw, ref } = await import('vue')
  return {
    screensPicture: vi.fn((screens: unknown) => {
      drawing.screens = screens
      const src = ref<string | null>(null)
      const pending = ref(true)
      drawing.land = (value: string) => { src.value = value; pending.value = false }
      return markRaw({ src, pending, version: null, canRetake: false, retake: () => {}, settled: async () => src.value })
    }),
    // The listing budget is layoutPicture's to test; here a picture fits as it is.
    fitListingPicture: vi.fn(async (value: string | null | undefined) => value ?? null)
  }
})

// The pictures: keyed `screen:<id>` / `screen-lib:<id>` like the real store.
vi.mock('~/composables/library/useScreenPictures', () => ({
  useScreenPictures: () => ({
    pictureForScreen: (id: string) => store.pictures[`screen:${id}`],
    pictureForEntry: (id: string) => store.pictures[`screen-lib:${id}`],
    isShooting: () => false,
    isFreshScreen: () => false,
    isFreshEntry: () => false,
    isScreenOutdated: (d: { id: string }) => store.outdated.includes(d.id),
    requestShot: store.requestShot,
    backfillEntry: store.backfillEntry
  })
}))

mockNuxtImport('useDashboards', () => () => ({
  dashboards: ref(store.dashboards),
  activeWorkspace: ref({ id: 'ws1', name: 'Desk' }),
  activeDashboard: ref({ id: 'd1' }),
  setActive: store.setActive,
  addWidget: store.addWidget,
  renameDashboard: store.renameDashboard
}))
mockNuxtImport('useScreenLibrary', () => () => ({
  screenLibrary: ref(store.screenLibrary),
  saveScreen: store.saveScreen,
  renameScreenEntry: store.renameScreenEntry,
  removeScreenEntry: store.removeScreenEntry,
  stampScreenOrigin: store.stampScreenOrigin
}))
mockNuxtImport('useAssetInstall', () => () => ({ installScreen: store.installScreen }))
mockNuxtImport('useAssetPublish', () => () => ({
  publish: store.publish,
  publishing: ref(false),
  originFromPublish: store.originFromPublish
}))
mockNuxtImport('useShareDialog', () => () => ({
  savedWallet: ref(null),
  requireAccount: () => store.account,
  originIsMine: () => store.mine,
  username: ref(store.username)
}))
mockNuxtImport('useAuthModal', () => () => ({ openAuth: store.openAuth }))

const widget = (id: string, over: Record<string, unknown> = {}) =>
  ({ id, title: id, fx: 0, fy: 0, fw: 1, fh: 1, ...over })

function screenPayload(over: Record<string, unknown> = {}) {
  return { title: 'S', widgets: [{ ref: 'w1', fx: 0, fy: 0, fw: 1, fh: 1 }], groups: [], links: [], ...over }
}

function entry(over: Record<string, unknown> = {}) {
  return { id: 'e1', title: 'Saved desk', screen: screenPayload(), ...over }
}

const ORIGIN = {
  kind: 'screen',
  assetId: 'a-old',
  rootId: 'r1',
  version: 3,
  authorId: 'u1',
  authorUsername: 'ada',
  originAuthorUsername: 'bob',
  installedAt: 1_754_000_000_000
}

const META = { description: 'd', category: 'trading', subcategory: '', tags: ['x'], body: '', listInMarketplace: true, shareToFeed: false, feedVisibility: 'public' as const, priceUsdc: 0, sellerWallet: null, media: [], royaltyBps: 0 }

beforeEach(() => {
  store.dashboards = [{ id: 'd1', name: 'Markets', widgets: [widget('w1')], groups: [] }]
  store.screenLibrary = []
  store.account = true
  store.mine = false
  store.publishResult = { assetId: 'a1', version: 2 }
  store.publishError = null
  store.pictures = {}
  store.outdated = []
  drawing.screens = null
  vi.clearAllMocks()
})

const mount = () => mountSuspended(LibraryScreensTab)
const rows = (w: Awaited<ReturnType<typeof mount>>) => w.findAllComponents({ name: 'LibraryScreenCard' })
const share = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'MarketplaceShareAssetModal' })

describe('LibraryScreensTab', () => {
  // "Empty" means no archive AND no screen worth archiving — a workspace full of
  // blank screens has nothing to offer yet.
  describe('the empty state', () => {
    it('welcomes when there is nothing saved and no screen has widgets', async () => {
      store.dashboards = [{ id: 'd1', name: 'Markets', widgets: [], groups: [] }]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Screens of this workspace')
      expect(rows(wrapper)).toHaveLength(0)
    })

    it('leaves the welcome behind once a screen has something on it', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('On Desk · 1')
    })

    it('stays out of the welcome when only the archive has anything', async () => {
      store.dashboards = [{ id: 'd1', name: 'Markets', widgets: [], groups: [] }]
      store.screenLibrary = [entry()]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Saved screens · 1')
    })

    it('adds a widget to the active screen from the welcome action', async () => {
      store.dashboards = [{ id: 'd1', name: 'Markets', widgets: [], groups: [] }]
      const wrapper = await mount()
      await wrapper.findAll('button').find(b => b.text().includes('Add widget'))!.trigger('click')

      expect(store.addWidget).toHaveBeenCalledWith('d1')
    })
  })

  describe('the live screens', () => {
    beforeEach(() => {
      store.dashboards = [
        { id: 'd1', name: 'Markets', widgets: [widget('w1'), widget('w2')], groups: [] },
        { id: 'd2', name: 'Empty', widgets: [], groups: [] }
      ]
    })

    it('heads the list with the workspace name and screen count', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('On Desk · 2')
      expect(rows(wrapper).map(r => r.props('title'))).toEqual(['Markets', 'Empty'])
    })

    it('counts every widget on a screen, grouped or not', async () => {
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.props('meta')).toBe('2 widgets')
    })

    it('navigates to a screen', async () => {
      const wrapper = await mount()
      await wrapper.findAll('button[aria-label="Go to screen"]')[1]!.trigger('click')

      expect(store.setActive).toHaveBeenCalledWith('d2')
    })

    it('archives a screen and says which one', async () => {
      const wrapper = await mount()
      await wrapper.findAll('button[aria-label="Save screen to library"]')[0]!.trigger('click')
      await vi.waitFor(() => expect(store.saveScreen).toHaveBeenCalled())

      expect(store.saveScreen).toHaveBeenCalledWith(store.dashboards[0])
      expect(notify).toHaveBeenCalledWith({ level: 'success', title: 'Saved “Markets”' })
    })

    // Capture drops widgets with no generated code, so a screen full of blanks
    // saves nothing — say so instead of claiming success.
    it('reports when capture found nothing to save', async () => {
      store.saveScreen.mockResolvedValueOnce(null as never)
      const wrapper = await mount()
      await wrapper.findAll('button[aria-label="Save screen to library"]')[0]!.trigger('click')
      await vi.waitFor(() => expect(notify).toHaveBeenCalled())

      expect(notify).toHaveBeenCalledWith({ level: 'info', title: 'Nothing to save on this screen yet' })
    })

    // Saving an empty screen can only ever produce the "nothing to save" notice.
    it('cannot archive a screen with nothing on it', async () => {
      const wrapper = await mount()
      const buttons = wrapper.findAllComponents({ name: 'UButton' })
        .filter(b => b.props('icon') === 'i-lucide-bookmark-plus')

      expect(buttons[1]!.props('disabled')).toBe(true)
    })

    it('marks the screen on the canvas as the current one', async () => {
      const wrapper = await mount()

      expect(rows(wrapper).map(r => r.props('current'))).toEqual([true, false])
    })

    it('shows each screen\'s picture', async () => {
      store.pictures = { 'screen:d1': 'data:image/jpeg;base64,ZDE=' }
      const wrapper = await mount()

      expect(rows(wrapper).map(r => r.props('picture'))).toEqual(['data:image/jpeg;base64,ZDE=', undefined])
    })

    // The active screen has no picture yet: ask for one now rather than after the next edit.
    it('asks for the active screen\'s picture when it has none', async () => {
      await mount()

      expect(store.requestShot).toHaveBeenCalled()
    })

    it('does not ask again when the active screen already has a picture', async () => {
      store.pictures = { 'screen:d1': 'data:image/jpeg;base64,ZDE=' }
      await mount()

      expect(store.requestShot).not.toHaveBeenCalled()
    })

    // The screen on the canvas is being retaken; only the others can be behind.
    it('flags a screen changed since its picture, never the current one', async () => {
      store.outdated = ['d1', 'd2']
      const wrapper = await mount()

      expect(rows(wrapper).map(r => r.props('outdated'))).toEqual([false, true])
    })

    it('renames a screen in place', async () => {
      const wrapper = await mount()

      rows(wrapper)[0]!.vm.$emit('rename', 'Desk 2')
      expect(store.renameDashboard).toHaveBeenCalledWith('d1', 'Desk 2')
    })
  })

  describe('the archive', () => {
    beforeEach(() => {
      store.screenLibrary = [entry({
        screen: screenPayload({
          widgets: [{ ref: 'w1' }, { ref: 'w2' }],
          links: [{ id: 'l1' }]
        })
      })]
    })

    it('explains the archive when it is empty', async () => {
      store.screenLibrary = []
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Saved screens · 0')
      expect(wrapper.findAllComponents({ name: 'LibraryWelcomePanel' }).length).toBeGreaterThan(0)
    })

    it('describes an entry by its widgets and wires', async () => {
      const wrapper = await mount()

      expect(rows(wrapper).at(-1)!.props('meta')).toBe('2 widgets · 1 wire')
    })

    // A screen with no wires reads better without a trailing "· 0 wires".
    it('omits the wire count when there are none', async () => {
      store.screenLibrary = [entry()]
      const wrapper = await mount()

      expect(rows(wrapper).at(-1)!.props('meta')).toBe('1 widget')
    })

    it('shows a saved screen\'s picture, enlarged on click', async () => {
      store.pictures = { 'screen-lib:e1': 'data:image/jpeg;base64,ZTE=' }
      const wrapper = await mount()

      const card = rows(wrapper).at(-1)!
      expect(card.props('picture')).toBe('data:image/jpeg;base64,ZTE=')
      expect(card.props('zoom')).toBe(true)
      expect(store.backfillEntry).not.toHaveBeenCalled()
    })

    // Saved before pictures existed, or installed from the marketplace: draw one.
    it('draws a picture for a saved screen that has none', async () => {
      const wrapper = await mount()

      expect(rows(wrapper).at(-1)!.props('picture')).toBeUndefined()
      expect(store.backfillEntry).toHaveBeenCalledWith(store.screenLibrary[0])
    })

    it('renames an entry', async () => {
      const wrapper = await mount()

      rows(wrapper).at(-1)!.vm.$emit('rename', 'Renamed')
      expect(store.renameScreenEntry).toHaveBeenCalledWith('e1', 'Renamed')
    })

    it('installs an entry as a new screen', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Add as new screen"]').trigger('click')
      await vi.waitFor(() => expect(store.installScreen).toHaveBeenCalled())

      expect(notify).toHaveBeenCalledWith({ level: 'success', title: 'Added “Saved desk” as a new screen' })
    })

    it('reports a failed install', async () => {
      store.installScreen.mockResolvedValueOnce('' as never)
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Add as new screen"]').trigger('click')
      await vi.waitFor(() => expect(notify).toHaveBeenCalled())

      expect(notify).toHaveBeenCalledWith({ level: 'error', title: 'Couldn’t add that screen' })
    })

    it('credits the original author of an installed entry', async () => {
      store.screenLibrary = [entry({ origin: ORIGIN })]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Remake of @bob')
      expect(wrapper.text()).toContain('v3')
    })

    it('asks before deleting, naming the entry', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Delete saved screen"]').trigger('click')

      const modal = wrapper.findComponent({ name: 'UiConfirmModal' })
      expect(modal.props('open')).toBe(true)
      expect(modal.props('description')).toContain('Saved desk')
      expect(store.removeScreenEntry).not.toHaveBeenCalled()
    })

    it('deletes once confirmed', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Delete saved screen"]').trigger('click')
      wrapper.findComponent({ name: 'UiConfirmModal' }).vm.$emit('confirm')

      expect(store.removeScreenEntry).toHaveBeenCalledWith('e1')
    })
  })

  describe('publishing', () => {
    beforeEach(() => {
      store.screenLibrary = [entry()]
    })

    const openPublish = async (w: Awaited<ReturnType<typeof mount>>) =>
      w.find('button[aria-label="Publish to marketplace"]').trigger('click')

    // Publishing writes to a public shelf under your handle — a signed-out user has
    // to land in the auth flow, not a dialog that will fail on submit.
    it('shows what the screen looks like, drawn once the dialog is open', async () => {
      const wrapper = await mount()
      await openPublish(wrapper)

      expect(drawing.screens).toEqual([entry().screen])
      expect(share(wrapper).props('thumbnail')).toBeNull()
      expect(share(wrapper).props('thumbnailPending')).toBe(true)

      drawing.land('data:image/jpeg;base64,ZHJhd24=')
      await vi.waitFor(() => expect(share(wrapper).props('thumbnail')).toBe('data:image/jpeg;base64,ZHJhd24='))
      expect(share(wrapper).props('thumbnailPending')).toBe(false)
    })

    // The card's picture is what the listing should look like.
    it('uses the saved screen\'s own picture when it has one', async () => {
      store.pictures = { 'screen-lib:e1': 'data:image/jpeg;base64,ZTE=' }
      const wrapper = await mount()
      await openPublish(wrapper)

      expect(drawing.screens).toBeNull()
      expect(share(wrapper).props('thumbnail')).toBe('data:image/jpeg;base64,ZTE=')
      expect(share(wrapper).props('thumbnailPending')).toBe(false)
    })

    // What the dialog showed ships with the listing.
    it('ships the picture with the listing', async () => {
      store.pictures = { 'screen-lib:e1': 'data:image/jpeg;base64,ZTE=' }
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.publish).toHaveBeenCalled())

      expect(store.publish).toHaveBeenCalledWith(expect.objectContaining({
        payload: expect.objectContaining({ kind: 'screen', thumbnail: 'data:image/jpeg;base64,ZTE=' })
      }))
    })

    it('ships no thumbnail key when there is no picture', async () => {
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.publish).toHaveBeenCalled())

      const payload = (store.publish.mock.calls[0] as unknown as [{ payload: Record<string, unknown> }])[0].payload
      expect('thumbnail' in payload).toBe(false)
    })

    it('will not open the dialog without an account', async () => {
      store.account = false
      const wrapper = await mount()
      await openPublish(wrapper)

      expect(share(wrapper).props('open')).toBe(false)
    })

    it('opens the dialog primed with the entry', async () => {
      const wrapper = await mount()
      await openPublish(wrapper)

      expect(share(wrapper).props('open')).toBe(true)
      expect(share(wrapper).props('title')).toBe('Saved desk')
      expect(share(wrapper).props('widgetCount')).toBe(1)
      expect(share(wrapper).props('kind')).toBe('screen')
    })

    it('publishes the screen payload under the entry title', async () => {
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.publish).toHaveBeenCalled())

      expect(store.publish).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'screen',
        payload: expect.objectContaining({ kind: 'screen', title: 'Saved desk' }),
        description: 'd',
        parentAssetId: null
      }))
    })

    // The chain: an entry that came from the marketplace publishes as a CHILD of
    // the asset it came from, then re-stamps so the next publish chains again.
    it('continues the lineage of an entry that has an origin', async () => {
      store.screenLibrary = [entry({ origin: ORIGIN })]
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.publish).toHaveBeenCalled())

      expect(store.publish).toHaveBeenCalledWith(expect.objectContaining({ parentAssetId: 'a-old' }))
      expect(store.originFromPublish).toHaveBeenCalledWith('screen', store.publishResult, 'ada', ORIGIN)
    })

    it('stamps the published origin and its metadata back onto the entry', async () => {
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.stampScreenOrigin).toHaveBeenCalled())

      expect(store.stampScreenOrigin).toHaveBeenCalledWith(
        'e1',
        { kind: 'screen', assetId: 'a1', version: 2 },
        { description: 'd', category: 'trading', tags: ['x'] }
      )
      expect(notify).toHaveBeenCalledWith({ level: 'success', title: expect.stringContaining('2') })
    })

    it('closes the dialog on success', async () => {
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(share(wrapper).props('open')).toBe(false))
    })

    // A session that expired between opening the dialog and submitting: send them
    // to sign in rather than showing a generic failure.
    it('opens auth when the publish is rejected as signed-out', async () => {
      store.publishError = 'notSignedIn'
      store.publishResult = null
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.openAuth).toHaveBeenCalledWith('email'))

      expect(store.stampScreenOrigin).not.toHaveBeenCalled()
    })

    // A failed publish must not stamp an origin — the entry would then claim to be
    // a version of an asset that does not exist.
    it('leaves the entry unstamped and the dialog open when publishing fails', async () => {
      store.publishError = 'failed'
      store.publishResult = null
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' })))

      expect(store.stampScreenOrigin).not.toHaveBeenCalled()
      expect(share(wrapper).props('open')).toBe(true)
    })

    it('tells the dialog whether the parent version is the viewer\'s own', async () => {
      store.mine = true
      store.screenLibrary = [entry({ origin: ORIGIN })]
      const wrapper = await mount()
      await openPublish(wrapper)

      expect(share(wrapper).props('originIsMine')).toBe(true)
    })
  })
})
