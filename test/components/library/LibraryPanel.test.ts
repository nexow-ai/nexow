import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LibraryPanel from '~/components/library/LibraryPanel.vue'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'

// LibraryPanel has four icon tabs (On canvas / Library / Groups / Links). The On
// canvas tab lists open widgets; the Library tab lists persisted ones. With a fresh
// store both widget tabs are empty.
describe('LibraryPanel', () => {
  const tabButton = (wrapper: Awaited<ReturnType<typeof mountSuspended>>, label: string) =>
    wrapper.find(`button[aria-label="${label}"]`)

  it('renders the four tabs and the On canvas empty state by default', async () => {
    const wrapper = await mountSuspended(LibraryPanel)
    expect(tabButton(wrapper, 'On canvas').exists()).toBe(true)
    expect(tabButton(wrapper, 'Library').exists()).toBe(true)
    expect(tabButton(wrapper, 'Groups').exists()).toBe(true)
    expect(tabButton(wrapper, 'Links').exists()).toBe(true)
    expect(wrapper.text()).toContain('No widgets on any screen yet.')
  })

  it('switches to the Library, Groups and Links tabs', async () => {
    const wrapper = await mountSuspended(LibraryPanel)

    await tabButton(wrapper, 'Library').trigger('click')
    expect(wrapper.text()).toContain("Edit a widget's code and it's saved here")

    await tabButton(wrapper, 'Groups').trigger('click')
    expect(wrapper.text()).toContain('No groups yet')
    expect(wrapper.text()).toContain('Saved groups')

    await tabButton(wrapper, 'Links').trigger('click')
    expect(wrapper.text()).toContain('No links yet')
  })

  it('shows the empty-state texts when there are no widgets', async () => {
    const wrapper = await mountSuspended(LibraryPanel)
    // No open widgets across any screen.
    expect(wrapper.text()).toContain('No widgets on any screen yet.')

    await tabButton(wrapper, 'Library').trigger('click')
    // No saved library entries.
    expect(wrapper.text()).toContain("Edit a widget's code and it's saved here")
  })

  it('lists open widgets on the On canvas tab with their screen name as subtitle', async () => {
    const { activeDashboard, addWidget } = useDashboards()
    const d = activeDashboard.value!
    addWidget(d.id)
    const widget = d.widgets[d.widgets.length - 1]!

    const wrapper = await mountSuspended(LibraryPanel)
    expect(wrapper.text()).toContain(widget.title)
    // The subtitle is the owning screen's name.
    expect(wrapper.text()).toContain(d.name)
    // Empty state for open widgets is gone.
    expect(wrapper.text()).not.toContain('No widgets on any screen yet.')
  })

  it('closes the panel via the x button by setting libraryOpen false', async () => {
    const { libraryOpen } = useWidgetLibrary()
    libraryOpen.value = true

    const wrapper = await mountSuspended(LibraryPanel)
    const closeBtn = wrapper.find('button[aria-label="Close widgets"]')
    expect(closeBtn.exists()).toBe(true)

    await closeBtn.trigger('click')
    expect(libraryOpen.value).toBe(false)
  })
})
