// The Links tab of the Library panel. Unlike the per-widget Links tab, this one is
// SCREEN-AGNOSTIC: it lists every link in the workspace, so the subtitle is the
// only thing telling you which two widgets a row actually joins. Titles come from
// every dashboard, not just the active one — resolving them from the active screen
// would render "—" for most rows the moment you switch screens.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import LibraryLinksTab from '~/components/library/LibraryLinksTab.vue'

const { store } = vi.hoisted(() => ({
  store: {
    dashboards: [] as unknown[],
    links: [] as unknown[],
    addWidget: vi.fn(),
    rename: vi.fn(),
    remove: vi.fn(),
    toggle: vi.fn()
  }
}))

mockNuxtImport('useDashboards', () => () => ({
  dashboards: ref(store.dashboards),
  activeDashboard: ref({ id: 'd1' }),
  addWidget: store.addWidget
}))
mockNuxtImport('useLinks', () => () => ({
  links: ref(store.links),
  rename: store.rename,
  remove: store.remove,
  toggle: store.toggle
}))

const widget = (id: string, title: string) => ({ id, title, fx: 0, fy: 0, fw: 1, fh: 1 })

function link(over: Record<string, unknown> = {}) {
  return {
    id: 'L1',
    title: 'Symbol sync',
    sourceWidgetId: 'w1',
    targetWidgetId: 'w2',
    bidirectional: false,
    enabled: true,
    ...over
  }
}

beforeEach(() => {
  store.dashboards = [
    { id: 'd1', name: 'Markets', widgets: [widget('w1', 'Chart'), widget('w2', 'Ticker')] },
    { id: 'd2', name: 'Ops', widgets: [widget('w3', 'Alerts')] }
  ]
  store.links = []
  vi.clearAllMocks()
})

const mount = () => mountSuspended(LibraryLinksTab)

describe('LibraryLinksTab', () => {
  describe('with no links', () => {
    it('explains what a link is instead of showing an empty grid', async () => {
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Widget links')
      expect(wrapper.text()).toContain('A link pipes data between two widgets')
      expect(wrapper.findComponent({ name: 'LibraryRow' }).exists()).toBe(false)
    })

    // Links need two widgets to exist first, so the empty state's action is
    // "add a widget", not "add a link".
    it('offers to add a widget to the active screen', async () => {
      const wrapper = await mount()
      await wrapper.findAll('button').find(b => b.text().includes('Add widget'))!.trigger('click')

      expect(store.addWidget).toHaveBeenCalledWith('d1')
    })
  })

  describe('with links', () => {
    it('counts them in the heading and gives each a row', async () => {
      store.links = [link({ id: 'a' }), link({ id: 'b', title: 'Second' })]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Links · 2')
      expect(wrapper.findAllComponents({ name: 'LibraryRow' })).toHaveLength(2)
      expect(wrapper.text()).toContain('Symbol sync')
      expect(wrapper.text()).toContain('Second')
    })

    it('names both endpoints with a one-way arrow', async () => {
      store.links = [link()]
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'LibraryRow' }).props('subtitle')).toBe('Chart → Ticker')
    })

    it('uses a double arrow for a two-way link', async () => {
      store.links = [link({ bidirectional: true })]
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'LibraryRow' }).props('subtitle')).toBe('Chart ↔ Ticker')
    })

    // The panel is workspace-wide; a link whose endpoints sit on a screen you are
    // not looking at still has to name them.
    it('resolves titles from every screen, not just the active one', async () => {
      store.links = [link({ sourceWidgetId: 'w3', targetWidgetId: 'w1' })]
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'LibraryRow' }).props('subtitle')).toBe('Alerts → Chart')
    })

    it('dashes an endpoint that no longer exists', async () => {
      store.links = [link({ targetWidgetId: 'deleted' })]
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'LibraryRow' }).props('subtitle')).toBe('Chart → —')
    })

    // Links are listed, not dragged onto a canvas — they have no placement.
    it('does not offer its rows for dragging', async () => {
      store.links = [link()]
      const wrapper = await mount()

      expect(wrapper.findComponent({ name: 'LibraryRow' }).props('draggable')).toBe(false)
    })

    it('renames a link inline', async () => {
      store.links = [link({ id: 'L7' })]
      const wrapper = await mount()

      wrapper.findComponent({ name: 'LibraryRow' }).vm.$emit('rename', 'Renamed')
      expect(store.rename).toHaveBeenCalledWith('L7', 'Renamed')
    })

    it('toggles a link to the opposite of its current state', async () => {
      store.links = [link({ id: 'L7', enabled: true })]
      const wrapper = await mount()

      await wrapper.find('button[aria-label="Disable link"]').trigger('click')
      expect(store.toggle).toHaveBeenCalledWith('L7', false)
    })

    it('labels and colours the toggle by what it will do', async () => {
      store.links = [link({ enabled: false })]
      const wrapper = await mount()
      const button = wrapper.findAllComponents({ name: 'UButton' })
        .find(b => b.props('icon') === 'i-lucide-zap-off')!

      expect(wrapper.find('button[aria-label="Enable link"]').exists()).toBe(true)
      expect(button.props('color')).toBe('neutral')
    })

    it('deletes a link', async () => {
      store.links = [link({ id: 'L7' })]
      const wrapper = await mount()

      await wrapper.find('button[aria-label="Delete link"]').trigger('click')
      expect(store.remove).toHaveBeenCalledWith('L7')
    })
  })
})
