import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import DashboardCanvas from '~/components/dashboard/DashboardCanvas.vue'
// Imported explicitly: auto-imported components can't be looked up by name here.
import UiConfirmModal from '~/components/ui/ConfirmModal.vue'
import { useDashboards, type Dashboard } from '~/composables/widgets/useDashboards'

// DashboardCanvas takes a `dashboard` prop and renders a WidgetBox per widget,
// or an empty state when there are none. WidgetBox is stubbed so the canvas can
// be exercised without booting the heavy widget/iframe machinery.
function makeDashboard(overrides: Partial<Dashboard> = {}): Dashboard {
  return { id: 'd1', name: 'Screen 1', widgets: [], ...overrides }
}

describe('DashboardCanvas', () => {
  it('shows the empty state and an add button when the dashboard has no widgets', async () => {
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard: makeDashboard() },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    expect(wrapper.text()).toContain('This screen is empty')
    const addBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('Add a widget'))
    expect(addBtn).toBeTruthy()
  })

  it('renders one stubbed WidgetBox per widget and no empty state', async () => {
    const dashboard = makeDashboard({
      widgets: [
        { id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'A' },
        { id: 'w2', fx: 0.5, fy: 0, fw: 0.5, fh: 0.5, title: 'B' }
      ]
    })
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    expect(wrapper.findAllComponents({ name: 'DashboardWidgetBox' }).length).toBe(2)
    expect(wrapper.text()).not.toContain('This screen is empty')
  })

  it('renders free widgets as WidgetBoxes and grouped widgets inside a GroupBox', async () => {
    const dashboard = makeDashboard({
      widgets: [
        { id: 'free', fx: 0, fy: 0, fw: 0.4, fh: 0.4, title: 'Free' },
        { id: 'm1', fx: 0, fy: 0, fw: 0.5, fh: 1, title: 'M1', groupId: 'g1' },
        { id: 'm2', fx: 0.5, fy: 0, fw: 0.5, fh: 1, title: 'M2', groupId: 'g1' }
      ],
      groups: [
        {
          id: 'g1',
          fx: 0.5,
          fy: 0,
          fw: 0.5,
          fh: 0.5,
          title: 'Group 1',
          layout: 'tabs',
          memberIds: ['m1', 'm2'],
          activeWidgetId: 'm1'
        }
      ]
    })
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true, DashboardGroupBox: true } }
    })
    // Only the free widget is a top-level WidgetBox; members are not.
    expect(wrapper.findAllComponents({ name: 'DashboardWidgetBox' }).length).toBe(1)
    expect(wrapper.findAllComponents({ name: 'DashboardGroupBox' }).length).toBe(1)
  })

  it('does not render the add button in the empty state when the dashboard is locked', async () => {
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard: makeDashboard({ locked: true }) },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    expect(wrapper.text()).toContain('This screen is empty')
    const addBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('Add a widget'))
    expect(addBtn).toBeFalsy()
  })

  // Removing a widget is one click away from three places (header close button,
  // widget context menu, the backspace shortcut), so the canvas gates every
  // `remove` emit behind a confirmation instead of acting on it directly.
  it('asks for confirmation before removing a widget, and only removes it on confirm', async () => {
    // A real store screen (not just a prop object) so removeWidget has something
    // to mutate once the dialog is confirmed.
    const { addDashboard } = useDashboards()
    const dashboard = addDashboard()
    dashboard.widgets.push({ id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'Prices' })

    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true } }
    })

    // The widget-removal dialog is the third confirm modal on the canvas (after
    // "Clean dashboard" and "Remove dashboard"). It starts closed.
    const removeModal = () => wrapper.findAllComponents(UiConfirmModal)[2]!
    expect(removeModal().props('open')).toBe(false)

    const box = wrapper.findComponent({ name: 'DashboardWidgetBox' })
    box.vm.$emit('remove')
    await wrapper.vm.$nextTick()

    // Dialog is up, names the widget, and nothing has been removed yet.
    expect(removeModal().props('open')).toBe(true)
    expect(removeModal().props('description')).toContain('Prices')
    expect(dashboard.widgets.map((w) => w.id)).toEqual(['w1'])

    removeModal().vm.$emit('confirm')
    await wrapper.vm.$nextTick()

    expect(dashboard.widgets).toEqual([])
    expect(removeModal().props('open')).toBe(false)
  })

  it('asks for confirmation before removing the dashboard, and only removes it on confirm', async () => {
    const { addDashboard, dashboards } = useDashboards()
    // Seed a second screen so removeDashboard is allowed (last screen is protected).
    addDashboard()
    const dashboard = addDashboard()
    dashboard.name = 'To remove'
    dashboard.widgets.push({ id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'Prices' })
    const before = dashboards.value.length

    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true } }
    })

    const removeDashModal = () => wrapper.findAllComponents(UiConfirmModal)[1]!
    expect(removeDashModal().props('open')).toBe(false)

    // Open via the context-menu item (same path the UI uses).
    const menuItems = (wrapper.vm as unknown as { menuItems: Array<Array<{ label: string; onSelect?: () => void }>> }).menuItems
    const removeItem = menuItems.flat().find((i) => i.label === 'Remove dashboard')
    expect(removeItem).toBeTruthy()
    removeItem!.onSelect?.()
    await wrapper.vm.$nextTick()

    expect(removeDashModal().props('open')).toBe(true)
    expect(removeDashModal().props('description')).toContain('To remove')
    expect(dashboards.value.length).toBe(before)

    removeDashModal().vm.$emit('confirm')
    await wrapper.vm.$nextTick()

    expect(dashboards.value.length).toBe(before - 1)
    expect(dashboards.value.some((d) => d.id === dashboard.id)).toBe(false)
  })

  it('keeps the widget when the removal dialog is dismissed', async () => {
    const { addDashboard } = useDashboards()
    const dashboard = addDashboard()
    dashboard.widgets.push({ id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'Prices' })

    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true } }
    })

    const removeModal = () => wrapper.findAllComponents(UiConfirmModal)[2]!
    wrapper.findComponent({ name: 'DashboardWidgetBox' }).vm.$emit('remove')
    await wrapper.vm.$nextTick()
    expect(removeModal().props('open')).toBe(true)

    removeModal().vm.$emit('update:open', false)
    await wrapper.vm.$nextTick()

    expect(removeModal().props('open')).toBe(false)
    expect(dashboard.widgets.map((w) => w.id)).toEqual(['w1'])
  })

  it('handles a drop with a malformed payload without throwing', async () => {
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard: makeDashboard() },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    const canvas = wrapper.find('.canvas-grid')
    expect(canvas.exists()).toBe(true)

    // A dataTransfer whose widget payload is missing/garbage → readDrop returns
    // null and onDrop bails out early. The trigger must simply not throw.
    const dataTransfer = {
      dropEffect: '',
      effectAllowed: '',
      getData: () => 'not-a-valid-payload',
      setData: () => {}
    }
    await expect(
      canvas.trigger('drop', { dataTransfer })
    ).resolves.toBeUndefined()
  })

})
