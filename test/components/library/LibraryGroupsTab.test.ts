// The Groups tab of the Library panel. It shows TWO lists that mean different
// things and must not be conflated:
//
//   * ON CANVAS — groups that exist right now, on some screen. Acting on one
//     navigates to it.
//   * SAVED — archived groups. Adding one RECREATES its widgets; deleting one is
//     permanent, which is why it is the only action here behind a confirm.
//
// Each list has its own empty state, so "no groups anywhere" and "none on canvas
// but some archived" are different screens.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import LibraryGroupsTab from '~/components/library/LibraryGroupsTab.vue'

const { store } = vi.hoisted(() => ({
  store: {
    dashboards: [] as unknown[],
    groupLibrary: [] as unknown[],
    addWidget: vi.fn(),
    deployGroup: vi.fn(),
    updateGroup: vi.fn(),
    setActive: vi.fn(),
    renameGroupLibrary: vi.fn(),
    removeFromGroupLibrary: vi.fn(async () => {})
  }
}))

mockNuxtImport('useDashboards', () => () => ({
  dashboards: ref(store.dashboards),
  activeDashboard: ref({ id: 'd1' }),
  addWidget: store.addWidget,
  deployGroup: store.deployGroup,
  updateGroup: store.updateGroup,
  setActive: store.setActive
}))
mockNuxtImport('useGroupLibrary', () => () => ({
  groupLibrary: ref(store.groupLibrary),
  renameGroupLibrary: store.renameGroupLibrary,
  removeFromGroupLibrary: store.removeFromGroupLibrary
}))

function canvasGroup(over: Record<string, unknown> = {}) {
  return { id: 'g1', title: 'Desk', memberIds: ['w1', 'w2'], ...over }
}
function savedGroup(over: Record<string, unknown> = {}) {
  return { id: 's1', title: 'Archived desk', members: [{}, {}, {}], layout: 'mosaic', ...over }
}

beforeEach(() => {
  store.dashboards = []
  store.groupLibrary = []
  vi.clearAllMocks()
})

const mount = () => mountSuspended(LibraryGroupsTab)
const rows = (w: Awaited<ReturnType<typeof mount>>) => w.findAllComponents({ name: 'LibraryRow' })

describe('LibraryGroupsTab', () => {
  // Nothing anywhere: one welcome panel, not two stacked empty sections.
  describe('with nothing at all', () => {
    it('shows a single welcome panel', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('A group bundles several widgets into one container')
      expect(wrapper.text()).not.toContain('On canvas ·')
      expect(wrapper.findAllComponents({ name: 'LibraryWelcomePanel' })).toHaveLength(1)
    })

    it('offers to add a widget to the active screen', async () => {
      const wrapper = await mount()
      await wrapper.findAll('button').find(b => b.text().includes('Add widget'))!.trigger('click')

      expect(store.addWidget).toHaveBeenCalledWith('d1')
    })
  })

  describe('groups on canvas', () => {
    beforeEach(() => {
      store.dashboards = [
        { id: 'd1', name: 'Markets', widgets: [], groups: [canvasGroup()] },
        { id: 'd2', name: 'Ops', widgets: [], groups: [canvasGroup({ id: 'g2', title: 'Ops desk', memberIds: ['w9'] })] }
      ]
    })

    it('collects groups from every screen and counts them', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('On canvas · 2')
      expect(rows(wrapper).map(r => r.props('title'))).toEqual(['Desk', 'Ops desk'])
    })

    // Which screen a group lives on is the only way to tell two same-named groups
    // apart, and it is what the crosshair button will navigate to.
    it('subtitles each group with its member count and screen', async () => {
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.props('subtitle')).toBe('2 widgets · Markets')
      expect(rows(wrapper)[1]!.props('subtitle')).toBe('1 widget · Ops')
    })

    // A dashboard predating groups has no `groups` array at all.
    it('tolerates a screen with no groups key', async () => {
      store.dashboards = [{ id: 'd1', name: 'Markets', widgets: [] }]
      store.groupLibrary = [savedGroup()]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('On canvas · 0')
    })

    // updateGroup needs the owning dashboard — passing the ACTIVE one would
    // rename nothing when the group lives on another screen.
    it('renames a group against the screen that owns it', async () => {
      const wrapper = await mount()

      rows(wrapper)[1]!.vm.$emit('rename', 'Renamed')
      expect(store.updateGroup).toHaveBeenCalledWith('g2', { title: 'Renamed' }, 'd2')
    })

    it('navigates to the screen a group lives on', async () => {
      const wrapper = await mount()
      const buttons = wrapper.findAll('button[aria-label="Go to group\'s screen"]')

      await buttons[1]!.trigger('click')
      expect(store.setActive).toHaveBeenCalledWith('d2')
    })

    // Groups on canvas already exist — there is nothing to deploy or delete here.
    it('offers no delete or add-to-canvas action for a live group', async () => {
      const wrapper = await mount()

      expect(wrapper.find('button[aria-label="Delete saved group"]').exists()).toBe(false)
      expect(wrapper.find('button[aria-label="Add group to canvas"]').exists()).toBe(false)
    })

    it('prompts to archive when nothing is on canvas but something is saved', async () => {
      store.dashboards = [{ id: 'd1', name: 'Markets', widgets: [], groups: [] }]
      store.groupLibrary = [savedGroup()]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('On canvas · 0')
      expect(wrapper.text()).toContain('A group bundles several widgets into one container')
      expect(wrapper.text()).toContain('Saved groups · 1')
    })
  })

  describe('the saved group library', () => {
    beforeEach(() => {
      store.dashboards = [{ id: 'd1', name: 'Markets', widgets: [], groups: [canvasGroup()] }]
      store.groupLibrary = [savedGroup()]
    })

    it('counts the saved groups and describes each by size and layout', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Saved groups · 1')
      expect(rows(wrapper).at(-1)!.props('subtitle')).toBe('3 widgets · mosaic')
    })

    it('explains the archive when there is nothing in it', async () => {
      store.groupLibrary = []
      const wrapper = await mount()

      expect(wrapper.text()).toContain('When you close a group it is archived here')
    })

    it('renames a saved entry', async () => {
      const wrapper = await mount()

      rows(wrapper).at(-1)!.vm.$emit('rename', 'Renamed')
      expect(store.renameGroupLibrary).toHaveBeenCalledWith('s1', 'Renamed')
    })

    it('recreates a saved group on the canvas', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Add group to canvas"]').trigger('click')

      expect(store.deployGroup).toHaveBeenCalledWith(store.groupLibrary[0])
    })

    // Deleting an archived group destroys the only copy of that layout, so the
    // click must ask first rather than delete.
    it('asks before deleting, naming the group', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Delete saved group"]').trigger('click')

      const modal = wrapper.findComponent({ name: 'UiConfirmModal' })
      expect(modal.props('open')).toBe(true)
      expect(modal.props('description')).toContain('Archived desk')
      expect(store.removeFromGroupLibrary).not.toHaveBeenCalled()
    })

    it('deletes once confirmed', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Delete saved group"]').trigger('click')

      wrapper.findComponent({ name: 'UiConfirmModal' }).vm.$emit('confirm')
      expect(store.removeFromGroupLibrary).toHaveBeenCalledWith('s1')
    })

    it('keeps the group when the confirm is dismissed', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Delete saved group"]').trigger('click')

      wrapper.findComponent({ name: 'UiConfirmModal' }).vm.$emit('update:open', false)
      await wrapper.vm.$nextTick()

      expect(wrapper.findComponent({ name: 'UiConfirmModal' }).props('open')).toBe(false)
      expect(store.removeFromGroupLibrary).not.toHaveBeenCalled()
    })

    // A confirm with nothing pending must not describe a group that isn't there.
    it('starts closed with no description', async () => {
      const wrapper = await mount()
      const modal = wrapper.findComponent({ name: 'UiConfirmModal' })

      expect(modal.props('open')).toBe(false)
      expect(modal.props('description')).toBe('')
    })
  })
})
