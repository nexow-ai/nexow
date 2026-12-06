import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent } from 'vue'
import LibraryPanel from '~/components/library/LibraryPanel.vue'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useWidgetLibrary, type LibraryPanelTab } from '~/composables/library/useWidgetLibrary'

// LibraryPanel has six icon tabs (On canvas / Library / Marketplace / Groups /
// Screens / Workspaces). The On canvas tab lists open widgets; the Library tab lists
// persisted ones; Screens and Workspaces hold saved dashboard configurations — the
// larger units the marketplace publishes. With a fresh store every tab shows a
// welcome panel with a create action. There is deliberately NO Links tab: a Link is
// per-widget data, managed from the widget editor's own Links tab.
describe('LibraryPanel', () => {
  async function mountLibrary(tab: LibraryPanelTab = 'on-canvas') {
    const Host = defineComponent({
      components: { LibraryPanel },
      setup() {
        useWidgetLibrary().libraryTab.value = tab
      },
      template: '<LibraryPanel />'
    })
    return mountSuspended(Host)
  }

  const tabButton = (wrapper: Awaited<ReturnType<typeof mountLibrary>>, label: string) =>
    wrapper.find(`button[aria-label="${label}"]`)

  it('renders the six tabs and the On canvas welcome panel by default', async () => {
    const wrapper = await mountLibrary()
    expect(tabButton(wrapper, 'On canvas').exists()).toBe(true)
    expect(tabButton(wrapper, 'Library').exists()).toBe(true)
    expect(tabButton(wrapper, 'Marketplace').exists()).toBe(true)
    expect(tabButton(wrapper, 'Groups').exists()).toBe(true)
    expect(tabButton(wrapper, 'Screens').exists()).toBe(true)
    expect(tabButton(wrapper, 'Workspaces').exists()).toBe(true)
    // Wires are per-widget data — the panel-wide roll-call tab is gone on purpose.
    // Both spellings: the tab was called "Links" before the rename.
    expect(tabButton(wrapper, 'Wires').exists()).toBe(false)
    expect(tabButton(wrapper, 'Links').exists()).toBe(false)
    // The Marketplace took the Apps tab's slot (2026-12-06).
    expect(tabButton(wrapper, 'Apps').exists()).toBe(false)
    expect(wrapper.text()).toContain('Widgets on your canvas')
    expect(wrapper.text()).toContain('Add widget')
  })

  it('switches to the Library, Groups, Screens and Workspaces welcome panels', async () => {
    const wrapper = await mountLibrary()

    await tabButton(wrapper, 'Library').trigger('click')
    expect(wrapper.text()).toContain('Your widget library')

    await tabButton(wrapper, 'Groups').trigger('click')
    expect(wrapper.text()).toContain('Widget groups')

    await tabButton(wrapper, 'Screens').trigger('click')
    expect(wrapper.text()).toContain('Screens of this workspace')

    await tabButton(wrapper, 'Workspaces').trigger('click')
    expect(wrapper.text()).toContain('Your workspaces')
  })

  it('shows welcome panels with create actions when there are no widgets', async () => {
    const wrapper = await mountLibrary()
    expect(wrapper.text()).toContain('Widgets on your canvas')

    await tabButton(wrapper, 'Library').trigger('click')
    expect(wrapper.text()).toContain('Your widget library')
    expect(wrapper.findAll('button').filter((b) => b.text() === 'Add widget').length).toBeGreaterThan(0)
  })

  it('lists open widgets on the On canvas tab with their screen name as subtitle', async () => {
    const { activeDashboard, addWidget } = useDashboards()
    const d = activeDashboard.value!
    addWidget(d.id)
    const widget = d.widgets[d.widgets.length - 1]!

    const wrapper = await mountLibrary()
    expect(wrapper.text()).toContain(widget.title)
    expect(wrapper.text()).toContain(d.name)
    expect(wrapper.text()).not.toContain('Widgets on your canvas')
  })

  it('closes the panel via the x button by setting libraryOpen false', async () => {
    const Host = defineComponent({
      components: { LibraryPanel },
      setup() {
        useWidgetLibrary().libraryOpen.value = true
      },
      template: '<LibraryPanel />'
    })
    const wrapper = await mountSuspended(Host)
    const closeBtn = wrapper.find('button[aria-label="Close widgets"]')
    expect(closeBtn.exists()).toBe(true)

    await closeBtn.trigger('click')
    expect(useWidgetLibrary().libraryOpen.value).toBe(false)
  })

  // The catalogue's RPCs belong to an open: a boot that restores a closed panel on
  // its last tab must not fetch the shop behind it.
  it('mounts the Marketplace tab only while the panel is open on it', async () => {
    const stubs = { LibraryMarketplaceTab: { template: '<div data-testid="marketplace-tab" />' } }
    const { libraryOpen } = useWidgetLibrary()
    libraryOpen.value = false
    useWidgetLibrary().libraryTab.value = 'marketplace'
    const wrapper = await mountSuspended(LibraryPanel, { global: { stubs } })
    expect(wrapper.find('[data-testid="marketplace-tab"]').exists()).toBe(false)

    libraryOpen.value = true
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="marketplace-tab"]').exists()).toBe(true)
  })
})
