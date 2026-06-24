import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ScreenTabs from '~/components/header/ScreenTabs.vue'
import { useDashboards } from '~/composables/useDashboards'

// ScreenTabs reads the shared useDashboards store. With a fresh in-memory
// IndexedDB and no localStorage, the store boots to a single 'Screen 1'.
describe('ScreenTabs', () => {
  it('renders a tab per dashboard and shows its name', async () => {
    const wrapper = await mountSuspended(ScreenTabs)
    // Each tab embeds an EditableLabel; the default store has one screen.
    expect(wrapper.text()).toContain('Screen 1')
  })

  it('clicking the add (+) button adds a screen', async () => {
    const { dashboards } = useDashboards()
    const before = dashboards.value.length

    const wrapper = await mountSuspended(ScreenTabs)
    const addBtn = wrapper.find('button[aria-label="Add screen"]')
    expect(addBtn.exists()).toBe(true)

    await addBtn.trigger('click')

    expect(dashboards.value.length).toBe(before + 1)
  })

  it('renames the active dashboard via its inline label', async () => {
    const { dashboards } = useDashboards()
    const wrapper = await mountSuspended(ScreenTabs)

    const firstId = dashboards.value[0]!.id
    await wrapper.find('span').trigger('dblclick')

    const input = wrapper.find('input')
    expect(input.exists()).toBe(true)
    await input.setValue('Renamed')
    await input.trigger('keydown.enter')

    const renamed = dashboards.value.find((d) => d.id === firstId)
    expect(renamed?.name).toBe('Renamed')
  })

  it('opens the confirm modal when closing a screen that holds widgets', async () => {
    const { dashboards, addDashboard, addWidget } = useDashboards()
    // Need >1 screen for the close control to render, and a widget so closing
    // triggers the confirmation flow instead of an immediate removal.
    addDashboard()
    const target = dashboards.value[dashboards.value.length - 1]!
    addWidget(target.id)
    expect(target.widgets.length).toBeGreaterThan(0)

    const wrapper = await mountSuspended(ScreenTabs)

    // The close buttons are hover-revealed but present in the DOM. Click the one
    // labelled for the widget-holding screen to request its removal.
    const closeBtn = wrapper.find(`button[aria-label="Remove ${target.name}"]`)
    expect(closeBtn.exists()).toBe(true)
    await closeBtn.trigger('click')

    // The ConfirmModal opens with its destructive copy.
    expect(document.body.textContent).toContain('Close screen?')
  })
})
