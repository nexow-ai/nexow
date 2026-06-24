import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetLibraryPanel from '~/components/library/WidgetLibraryPanel.vue'
import { useDashboards } from '~/composables/useDashboards'
import { useWidgetLibrary } from '~/composables/useWidgetLibrary'

// WidgetLibraryPanel has three tabs (Widgets / Groups / Links). The Widgets tab
// lists open widgets ("On canvas") and persisted ones ("Saved widgets"), driven
// by the shared useDashboards store. With a fresh store both sections are empty.
describe('WidgetLibraryPanel', () => {
  it('renders the three tabs and the Widgets sections by default', async () => {
    const wrapper = await mountSuspended(WidgetLibraryPanel)
    expect(wrapper.text()).toContain('Widgets')
    expect(wrapper.text()).toContain('Groups')
    expect(wrapper.text()).toContain('Links')
    expect(wrapper.text()).toContain('On canvas')
    expect(wrapper.text()).toContain('Saved widgets')
  })

  it('switches to the Groups and Links tabs', async () => {
    const wrapper = await mountSuspended(WidgetLibraryPanel)
    const tabButton = (label: string) => wrapper.findAll('button').find((b) => b.text() === label)!

    await tabButton('Groups').trigger('click')
    expect(wrapper.text()).toContain('No groups yet')
    expect(wrapper.text()).toContain('Saved groups')

    await tabButton('Links').trigger('click')
    expect(wrapper.text()).toContain('No links yet')
  })

  it('shows the empty-state texts when there are no widgets', async () => {
    const wrapper = await mountSuspended(WidgetLibraryPanel)
    // No open widgets across any screen.
    expect(wrapper.text()).toContain('No widgets on any screen yet.')
    // No saved library entries.
    expect(wrapper.text()).toContain("Edit a widget's code and it's saved here")
  })

  it('lists open widgets under "On canvas" with their screen name as subtitle', async () => {
    const { activeDashboard, addWidget } = useDashboards()
    const d = activeDashboard.value!
    addWidget(d.id)
    const widget = d.widgets[d.widgets.length - 1]!

    const wrapper = await mountSuspended(WidgetLibraryPanel)
    expect(wrapper.text()).toContain(widget.title)
    // The subtitle is the owning screen's name.
    expect(wrapper.text()).toContain(d.name)
    // Empty state for open widgets is gone.
    expect(wrapper.text()).not.toContain('No widgets on any screen yet.')
  })

  it('closes the panel via the x button by setting libraryOpen false', async () => {
    const { libraryOpen } = useWidgetLibrary()
    libraryOpen.value = true

    const wrapper = await mountSuspended(WidgetLibraryPanel)
    const closeBtn = wrapper.find('button[aria-label="Close library"]')
    expect(closeBtn.exists()).toBe(true)

    await closeBtn.trigger('click')
    expect(libraryOpen.value).toBe(false)
  })
})
