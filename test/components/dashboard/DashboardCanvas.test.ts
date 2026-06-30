import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import DashboardCanvas from '~/components/dashboard/DashboardCanvas.vue'
import type { Dashboard } from '~/composables/widgets/useDashboards'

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
