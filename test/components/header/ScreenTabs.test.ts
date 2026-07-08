import { describe, it, expect } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ScreenTabs from '~/components/header/ScreenTabs.vue'
import { useDashboards } from '~/composables/widgets/useDashboards'

// ScreenTabs reads the shared useDashboards store. With a fresh in-memory
// IndexedDB and no localStorage, the store boots to Screen 1–3 in Workspace 1.
describe('ScreenTabs', () => {
  it('renders a tab per dashboard and shows its name', async () => {
    const wrapper = await mountSuspended(ScreenTabs)
    // Each tab embeds an EditableLabel; the default store has three screens.
    expect(wrapper.text()).toContain('Screen 1')
    expect(wrapper.text()).toContain('Screen 2')
    expect(wrapper.text()).toContain('Screen 3')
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

  it('opens the confirm modal when removing (via the tab menu) a screen that holds widgets', async () => {
    const { dashboards, addDashboard, addWidget } = useDashboards()
    // Need >1 screen so the menu's Remove item is enabled, and a widget so
    // removal triggers the confirmation flow instead of an immediate delete.
    addDashboard()
    const target = dashboards.value[dashboards.value.length - 1]!
    addWidget(target.id)
    expect(target.widgets.length).toBeGreaterThan(0)

    const wrapper = await mountSuspended(ScreenTabs)

    // Removal now lives in the tab's right-click menu. Open it on the target tab.
    const tabs = wrapper.findAll('div[draggable="true"]')
    await tabs[tabs.length - 1]!.trigger('contextmenu')

    // The teleported menu renders each item as a button labelled with its text;
    // click the "Remove <name>" one to request removal.
    const removeBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(`Remove ${target.name}`)
    )
    expect(removeBtn).toBeTruthy()
    removeBtn!.click()
    await nextTick()

    // With widgets present, the destructive ConfirmModal opens.
    expect(document.body.textContent).toContain('Close screen?')
  })
})
