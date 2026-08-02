// The Workspaces tab of the Library panel — the same archive/publish shape as
// Screens, one level up. What differs and matters:
//
//   * A workspace is SEVERAL screens, so its preview is several wireframes and the
//     count of them has to be capped by the layout: four fit a full-width row, two
//     fit a grid tile, and the overflow is shown as "+n" rather than clipped.
//   * Installing one OPENS A NEW WORKSPACE — it never merges into the current one.
//   * The active workspace has nowhere to switch to, so it gets no jump button.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import LibraryWorkspacesTab from '~/components/library/LibraryWorkspacesTab.vue'

const { store, notify } = vi.hoisted(() => ({
  notify: vi.fn(),
  store: {
    workspaces: [] as unknown[],
    workspaceLibrary: [] as unknown[],
    layout: 'row' as 'row' | 'tile',
    account: true,
    mine: false,
    publishResult: { assetId: 'a1', version: 2 } as unknown,
    publishError: null as string | null,
    setActiveWorkspace: vi.fn(),
    addWidget: vi.fn(),
    saveWorkspace: vi.fn(async () => ({ id: 'e-new' })),
    renameWorkspaceEntry: vi.fn(),
    removeWorkspaceEntry: vi.fn(async () => {}),
    stampWorkspaceOrigin: vi.fn(async () => {}),
    installWorkspace: vi.fn(async () => 'ws-new'),
    publish: vi.fn(async (_input: { payload: Record<string, unknown> }) =>
      ({ result: store.publishResult, error: store.publishError })),
    originFromPublish: vi.fn(() => ({ kind: 'workspace', assetId: 'a1', version: 2 })),
    openAuth: vi.fn()
  }
}))

vi.mock('~/utils/notify', () => ({ notify }))

mockNuxtImport('useDashboards', () => () => ({
  workspaces: ref(store.workspaces),
  activeWorkspaceId: ref('ws1'),
  activeDashboard: ref({ id: 'd1' }),
  setActiveWorkspace: store.setActiveWorkspace,
  addWidget: store.addWidget
}))
mockNuxtImport('useWorkspaceLibrary', () => () => ({
  workspaceLibrary: ref(store.workspaceLibrary),
  saveWorkspace: store.saveWorkspace,
  renameWorkspaceEntry: store.renameWorkspaceEntry,
  removeWorkspaceEntry: store.removeWorkspaceEntry,
  stampWorkspaceOrigin: store.stampWorkspaceOrigin
}))
mockNuxtImport('useAssetInstall', () => () => ({ installWorkspace: store.installWorkspace }))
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
mockNuxtImport('useLibraryLayout', () => () => ({
  layout: ref(store.layout),
  gridClass: ref('grid')
}))

const widget = (id: string) => ({ id, title: id, fx: 0, fy: 0, fw: 1, fh: 1 })

const screen = (n = 1) => ({
  title: 'S',
  widgets: Array.from({ length: n }, (_, i) => ({ ref: `w${i}`, fx: 0, fy: 0, fw: 1, fh: 1 })),
  groups: [],
  links: []
})

function entry(over: Record<string, unknown> = {}) {
  return { id: 'e1', title: 'Saved desk', screens: [screen(2)], ...over }
}

const ORIGIN = {
  kind: 'workspace',
  assetId: 'a-old',
  rootId: 'r1',
  version: 3,
  authorId: 'u1',
  authorUsername: 'ada',
  originAuthorUsername: 'bob',
  installedAt: 1_754_000_000_000
}

const META = { description: 'd', category: 'trading', subcategory: '', tags: ['x'], body: '', shareToFeed: false, priceUsdc: 0, sellerWallet: null, media: [] }

beforeEach(() => {
  store.workspaces = [{ id: 'ws1', name: 'Desk', dashboards: [{ id: 'd1', widgets: [widget('w1')] }] }]
  store.workspaceLibrary = []
  store.layout = 'row'
  store.account = true
  store.mine = false
  store.publishResult = { assetId: 'a1', version: 2 }
  store.publishError = null
  vi.clearAllMocks()
})

const mount = () => mountSuspended(LibraryWorkspacesTab)
const rows = (w: Awaited<ReturnType<typeof mount>>) => w.findAllComponents({ name: 'LibraryRow' })
const share = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'MarketplaceShareAssetModal' })

describe('LibraryWorkspacesTab', () => {
  describe('the empty state', () => {
    it('welcomes when nothing is saved and no workspace has widgets', async () => {
      store.workspaces = [{ id: 'ws1', name: 'Desk', dashboards: [{ id: 'd1', widgets: [] }] }]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Your workspaces')
      expect(rows(wrapper)).toHaveLength(0)
    })

    it('leaves the welcome behind once a workspace has widgets', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Workspaces · 1')
    })

    it('adds a widget from the welcome action', async () => {
      store.workspaces = [{ id: 'ws1', name: 'Desk', dashboards: [{ id: 'd1', widgets: [] }] }]
      const wrapper = await mount()
      await wrapper.findAll('button').find(b => b.text().includes('Add widget'))!.trigger('click')

      expect(store.addWidget).toHaveBeenCalledWith('d1')
    })
  })

  describe('the live workspaces', () => {
    beforeEach(() => {
      store.workspaces = [
        { id: 'ws1', name: 'Desk', dashboards: [{ id: 'd1', widgets: [widget('w1'), widget('w2')] }, { id: 'd2', widgets: [] }] },
        { id: 'ws2', name: 'Research', dashboards: [{ id: 'd3', widgets: [] }] }
      ]
    })

    it('counts the workspaces and describes each by its screens', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Workspaces · 2')
      expect(rows(wrapper)[0]!.props('subtitle')).toBe('2 screens')
      expect(rows(wrapper)[1]!.props('subtitle')).toBe('1 screen')
    })

    // You are already here — a jump button on the active workspace does nothing.
    it('offers no jump button for the workspace you are in', async () => {
      const wrapper = await mount()
      const jumps = wrapper.findAll('button[aria-label="Switch to workspace"]')

      expect(jumps).toHaveLength(1)
      await jumps[0]!.trigger('click')
      expect(store.setActiveWorkspace).toHaveBeenCalledWith('ws2')
    })

    it('archives a whole workspace and says which one', async () => {
      const wrapper = await mount()
      await wrapper.findAll('button[aria-label="Save workspace to library"]')[0]!.trigger('click')
      await vi.waitFor(() => expect(store.saveWorkspace).toHaveBeenCalled())

      expect(store.saveWorkspace).toHaveBeenCalledWith(store.workspaces[0])
      expect(notify).toHaveBeenCalledWith({ level: 'success', title: 'Saved “Desk”' })
    })

    it('reports when capture found nothing to save', async () => {
      store.saveWorkspace.mockResolvedValueOnce(null as never)
      const wrapper = await mount()
      await wrapper.findAll('button[aria-label="Save workspace to library"]')[0]!.trigger('click')
      await vi.waitFor(() => expect(notify).toHaveBeenCalled())

      expect(notify).toHaveBeenCalledWith({ level: 'info', title: 'Nothing to save in this workspace yet' })
    })

    // A workspace whose every screen is blank captures to nothing.
    it('cannot archive a workspace with no widgets anywhere', async () => {
      const wrapper = await mount()
      const saves = wrapper.findAllComponents({ name: 'UButton' })
        .filter(b => b.props('icon') === 'i-lucide-bookmark-plus')

      expect(saves[0]!.props('disabled')).toBe(false)
      expect(saves[1]!.props('disabled')).toBe(true)
    })
  })

  describe('the archive', () => {
    beforeEach(() => {
      store.workspaceLibrary = [entry({ screens: [screen(2), screen(1)] })]
    })

    it('explains the archive when it is empty', async () => {
      store.workspaceLibrary = []
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Saved workspaces · 0')
    })

    it('describes an entry by screens and total widgets', async () => {
      const wrapper = await mount()

      expect(rows(wrapper).at(-1)!.props('subtitle')).toBe('2 screens · 3 widgets')
    })

    it('previews one wireframe per screen', async () => {
      const wrapper = await mount()

      expect(wrapper.findAllComponents({ name: 'MarketplaceLayoutPreview' })).toHaveLength(2)
    })

    // Five wireframes in a row would each be unreadable; the fifth-onward become a
    // count so the shape of the first four stays legible.
    it('caps the row preview at four screens and counts the rest', async () => {
      store.workspaceLibrary = [entry({ screens: [screen(), screen(), screen(), screen(), screen(), screen()] })]
      const wrapper = await mount()

      expect(wrapper.findAllComponents({ name: 'MarketplaceLayoutPreview' })).toHaveLength(4)
      expect(wrapper.text()).toContain('+2')
    })

    it('caps the tile preview at two screens', async () => {
      store.layout = 'tile'
      store.workspaceLibrary = [entry({ screens: [screen(), screen(), screen()] })]
      const wrapper = await mount()

      expect(wrapper.findAllComponents({ name: 'MarketplaceLayoutPreview' })).toHaveLength(2)
      expect(wrapper.text()).toContain('+1')
    })

    it('shows no overflow chip when every screen fits', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).not.toContain('+0')
    })

    it('renames an entry', async () => {
      const wrapper = await mount()

      rows(wrapper).at(-1)!.vm.$emit('rename', 'Renamed')
      expect(store.renameWorkspaceEntry).toHaveBeenCalledWith('e1', 'Renamed')
    })

    // Installing opens a NEW workspace rather than merging into the current one,
    // so the notice has to say "opened", not "added".
    it('opens an entry as a new workspace', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Open as new workspace"]').trigger('click')
      await vi.waitFor(() => expect(store.installWorkspace).toHaveBeenCalled())

      expect(store.installWorkspace).toHaveBeenCalledWith(store.workspaceLibrary[0])
      expect(notify).toHaveBeenCalledWith({ level: 'success', title: 'Opened “Saved desk” as a new workspace' })
    })

    it('reports a failed install', async () => {
      store.installWorkspace.mockResolvedValueOnce('' as never)
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Open as new workspace"]').trigger('click')
      await vi.waitFor(() => expect(notify).toHaveBeenCalled())

      expect(notify).toHaveBeenCalledWith({ level: 'error', title: 'Couldn’t open that workspace' })
    })

    it('credits the original author of an installed entry', async () => {
      store.workspaceLibrary = [entry({ origin: ORIGIN })]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Remake of @bob')
      expect(wrapper.text()).toContain('v3')
    })

    it('asks before deleting, naming the entry', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Delete saved workspace"]').trigger('click')

      const modal = wrapper.findComponent({ name: 'UiConfirmModal' })
      expect(modal.props('open')).toBe(true)
      expect(modal.props('description')).toContain('Saved desk')
      expect(store.removeWorkspaceEntry).not.toHaveBeenCalled()
    })

    it('deletes once confirmed', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Delete saved workspace"]').trigger('click')
      wrapper.findComponent({ name: 'UiConfirmModal' }).vm.$emit('confirm')

      expect(store.removeWorkspaceEntry).toHaveBeenCalledWith('e1')
    })
  })

  describe('publishing', () => {
    beforeEach(() => {
      store.workspaceLibrary = [entry({ screens: [screen(2), screen(1)], icon: '📈' })]
    })

    const openPublish = async (w: Awaited<ReturnType<typeof mount>>) =>
      w.find('button[aria-label="Publish to marketplace"]').trigger('click')

    it('will not open the dialog without an account', async () => {
      store.account = false
      const wrapper = await mount()
      await openPublish(wrapper)

      expect(share(wrapper).props('open')).toBe(false)
    })

    // A workspace listing advertises both numbers; the widget count is the sum
    // across screens, not the count of screens.
    it('primes the dialog with both counts', async () => {
      const wrapper = await mount()
      await openPublish(wrapper)

      expect(share(wrapper).props('kind')).toBe('workspace')
      expect(share(wrapper).props('screenCount')).toBe(2)
      expect(share(wrapper).props('widgetCount')).toBe(3)
    })

    it('publishes every screen under the entry title, keeping the rail icon', async () => {
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.publish).toHaveBeenCalled())

      expect(store.publish).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'workspace',
        payload: expect.objectContaining({ kind: 'workspace', title: 'Saved desk', icon: '📈' }),
        parentAssetId: null
      }))
      expect(store.publish.mock.calls[0]![0].payload.screens).toHaveLength(2)
    })

    // An entry with no icon must not publish `icon: undefined` — the payload is
    // stored verbatim and a null icon renders as a gap in the rail.
    it('omits the icon entirely when the entry has none', async () => {
      store.workspaceLibrary = [entry()]
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.publish).toHaveBeenCalled())

      const payload = store.publish.mock.calls[0]![0].payload
      expect('icon' in payload).toBe(false)
    })

    it('continues the lineage of an entry that has an origin', async () => {
      store.workspaceLibrary = [entry({ origin: ORIGIN })]
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.publish).toHaveBeenCalled())

      expect(store.publish).toHaveBeenCalledWith(expect.objectContaining({ parentAssetId: 'a-old' }))
      expect(store.originFromPublish).toHaveBeenCalledWith('workspace', store.publishResult, 'ada', ORIGIN)
    })

    it('stamps the published origin back onto the entry and closes', async () => {
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.stampWorkspaceOrigin).toHaveBeenCalled())

      expect(store.stampWorkspaceOrigin).toHaveBeenCalledWith(
        'e1',
        { kind: 'workspace', assetId: 'a1', version: 2 },
        { description: 'd', category: 'trading', tags: ['x'] }
      )
      await vi.waitFor(() => expect(share(wrapper).props('open')).toBe(false))
    })

    it('opens auth when the publish is rejected as signed-out', async () => {
      store.publishError = 'notSignedIn'
      store.publishResult = null
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(store.openAuth).toHaveBeenCalledWith('email'))

      expect(store.stampWorkspaceOrigin).not.toHaveBeenCalled()
    })

    it('leaves the entry unstamped and the dialog open when publishing fails', async () => {
      store.publishError = 'failed'
      store.publishResult = null
      const wrapper = await mount()
      await openPublish(wrapper)
      share(wrapper).vm.$emit('publish', META)
      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' })))

      expect(store.stampWorkspaceOrigin).not.toHaveBeenCalled()
      expect(share(wrapper).props('open')).toBe(true)
    })
  })
})
