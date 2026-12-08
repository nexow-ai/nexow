import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defineComponent, h, inject, nextTick, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import DashboardCanvas from '~/components/dashboard/DashboardCanvas.vue'
// Imported explicitly: auto-imported components can't be looked up by name here.
import UiConfirmModal from '~/components/ui/ConfirmModal.vue'
import { useDashboards, type Dashboard } from '~/composables/widgets/useDashboards'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetDraft } from '~/composables/widgets/useWidgetDraft'
import { openEmbedFormFor } from '~/utils/dashboard/embedWidget'
import { provideWidgetsActive } from '~/composables/widgets/useWidgetsActive'
import { usePhoneLayout } from '~/composables/ui-chrome/usePhoneLayout'
import { useQuickInsert } from '~/composables/ui-chrome/useQuickInsert'
import { usePanelBehavior } from '~/composables/ui-chrome/usePanelBehavior'
import { useState } from '#app'
import { makeAssetPointer } from '~/widgets/assets'
import { CANVAS_CONTEXT_KEY } from '~/composables/widgets/useCanvasContext'
import { useWidgetSelection } from '~/composables/widgets/useWidgetSelection'

const toastAdd = vi.fn()
mockNuxtImport('useToast', () => () => ({ add: toastAdd, remove: vi.fn() }))

// The screen-bundle doors: spied so the canvas's own wiring (menu items, the .zip drop)
// can be asserted without a file picker or a real archive. test/composables/widgets/
// useScreenBundle.test.ts covers what they do.
const exportScreen = vi.fn(async () => true)
const importScreen = vi.fn(async () => 'imported-screen')
mockNuxtImport('useScreenBundle', () => () => ({
  exportScreen,
  importScreen,
  exporting: ref(false),
  importing: ref(false)
}))

// Uploads are spied so a drop can be held mid-upload; everything else in the store is real.
const putAssetMock = vi.hoisted(() => vi.fn())
vi.mock('~/widgets/assetStore', async (orig) => ({
  ...(await orig<typeof import('~/widgets/assetStore')>()),
  putAsset: putAssetMock
}))
const pointerFor = (file: File) => makeAssetPointer({
  name: file.name,
  ext: file.name.split('.').pop()!,
  size: file.size,
  sha256: 'a'.repeat(64),
  owner: '11111111-2222-3333-4444-555555555555'
})

// DashboardCanvas takes a `dashboard` prop and renders a WidgetBox per widget,
// or an empty state when there are none. WidgetBox is stubbed so the canvas can
// be exercised without booting the heavy widget/iframe machinery.
function makeDashboard(overrides: Partial<Dashboard> = {}): Dashboard {
  return { id: 'd1', name: 'Screen 1', widgets: [], ...overrides }
}

describe('DashboardCanvas', () => {
  beforeEach(() => {
    toastAdd.mockReset()
    importScreen.mockClear()
    exportScreen.mockClear()
    // Default to desktop: phone-only confirm modal must stay off unless a case
    // opts in via usePhoneLayout().isPhone.
    usePhoneLayout().isPhone.value = false
  })

  it('shields widget iframes for a multi-drag and removes the shield on cancellation', async () => {
    const selection = useWidgetSelection()
    const Handle = defineComponent({ props: ['widget'], setup(props) {
      const canvas = inject(CANVAS_CONTEXT_KEY)!
      return () => h('button', { 'data-selection-handle': props.widget.id, onPointerdown: (event: PointerEvent) => {
        canvas.size.value = { w: 1000, h: 800 }
        canvas.startGroupDrag?.(event, props.widget.id)
      } }, props.widget.title)
    } })
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard: makeDashboard({ widgets: [
        { id: 'multi-a', title: 'A', fx: .1, fy: .1, fw: .2, fh: .2 },
        { id: 'multi-b', title: 'B', fx: .4, fy: .1, fw: .2, fh: .2 }
      ] }) },
      global: { stubs: { DashboardWidgetBox: Handle } }
    })
    try {
      selection.selectedIds.value = ['multi-a', 'multi-b']
      await wrapper.find('[data-selection-handle="multi-a"]').trigger('pointerdown', { button: 0, pointerId: 31, clientX: 150, clientY: 100 })
      expect(document.querySelector('[data-nexow-selection-drag-shield]')).not.toBeNull()
      window.dispatchEvent(Object.assign(new Event('pointercancel'), { pointerId: 31 }))
      await nextTick()
      expect(document.querySelector('[data-nexow-selection-drag-shield]')).toBeNull()
    } finally { selection.clear(); wrapper.unmount() }
  })

  it('grabs and pans the empty canvas on a Shift or Ctrl drag instead of drawing a selection', async () => {
    const wrapper = await mountSuspended(DashboardCanvas, { props: { dashboard: makeDashboard({ widgets: [] }) } })
    try {
      const canvas = wrapper.find('[data-nexow-dashboard-canvas]')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }))
      await nextTick()
      expect(canvas.classes()).toContain('cursor-grab')
      for (const mod of [{ shiftKey: true }, { ctrlKey: true }]) {
        await canvas.trigger('pointerdown', { button: 0, pointerId: 7, clientX: 100, clientY: 100, ...mod })
        expect((canvas.element as HTMLElement).style.cursor).toBe('grabbing')
        window.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 7 }))
        expect((canvas.element as HTMLElement).style.cursor).toBe('')
      }
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' }))
      await nextTick()
      expect(canvas.classes()).not.toContain('cursor-grab')
    } finally { wrapper.unmount() }
  })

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
    // Same insert-element set as the canvas context menu, plus the starters
    // that open a chat or a File widget instead of dropping a shape.
    for (const label of ['Camera', 'Website', 'Spreadsheet', 'Document', 'PDF', 'Image', 'Video', 'Audio', 'Text', 'Sticky note', 'Rectangle', 'Ellipse', 'Line', 'Arrow']) {
      expect(wrapper.text()).toContain(label)
    }
    // Empty screens stay quiet — no rolled ambient chart behind the palette.
    expect(wrapper.findComponent({ name: 'AmbientChartScene' }).exists()).toBe(false)
  })

  it('recovers a hidden widget from the canvas context menu without moving it', async () => {
    const { addDashboard, dashboards, highlightWidgetId } = useDashboards()
    const id = addDashboard().id
    const dashboard = dashboards.value.find(d => d.id === id)!
    dashboard.widgets.push({ id: 'recover-me', title: 'My alarm', fx: 0.2, fy: 0.3, fw: 0.4, fh: 0.5, hidden: true })
    dashboard.locked = true
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    try {
      expect(wrapper.findComponent({ name: 'DashboardWidgetBox' }).exists()).toBe(false)
      await wrapper.find('[data-nexow-dashboard-canvas]').trigger('contextmenu')
      const row = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find(b => b.textContent?.includes(label))
      const hidden = row('Hidden widgets (1)')
      expect(hidden).toBeTruthy()
      expect(hidden!.disabled).toBe(false)
      hidden!.click()
      await nextTick()
      const show = row('Show My alarm')
      expect(show).toBeTruthy()
      show!.click()
      await nextTick()
      expect(dashboard.widgets).toEqual([
        { id: 'recover-me', title: 'My alarm', fx: 0.2, fy: 0.3, fw: 0.4, fh: 0.5, hidden: false }
      ])
      expect(wrapper.findComponent({ name: 'DashboardWidgetBox' }).exists()).toBe(true)
      expect(highlightWidgetId.value).toBe('recover-me')
    } finally {
      wrapper.unmount()
    }
  })

  it('activates a recovered widget inside its tabbed group', async () => {
    const { addDashboard, dashboards } = useDashboards()
    const id = addDashboard().id
    const dashboard = dashboards.value.find(d => d.id === id)!
    dashboard.widgets.push(
      { id: 'tab-a', title: 'First', fx: 0, fy: 0, fw: 1, fh: 1, groupId: 'tabs' },
      { id: 'tab-b', title: 'Hidden tab', fx: 0, fy: 0, fw: 1, fh: 1, groupId: 'tabs', hidden: true }
    )
    dashboard.groups = [{ id: 'tabs', title: 'Tabs', fx: 0, fy: 0, fw: 0.5, fh: 0.5, layout: 'tabs', memberIds: ['tab-a', 'tab-b'], activeWidgetId: 'tab-a' }]
    dashboard.locked = true
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true, DashboardGroupBox: true } }
    })
    try {
      await wrapper.find('[data-nexow-dashboard-canvas]').trigger('contextmenu')
      const row = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find(b => b.textContent?.includes(label))
      row('Hidden widgets (1)')!.click()
      await nextTick()
      row('Show Hidden tab')!.click()
      await nextTick()
      expect(dashboard.widgets[1]!.hidden).toBe(false)
      expect(wrapper.findComponent({ name: 'DashboardGroupBox' }).props('group').activeWidgetId).toBe('tab-b')
    } finally {
      wrapper.unmount()
    }
  })

  it('opens the chat from a starter and adds a plain widget from the window graphic', async () => {
    const { addDashboard, setCanvasSize } = useDashboards()
    setCanvasSize(1440, 800)
    const dashboard = addDashboard()
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true } }
    })

    const camera = wrapper.findAll('button').find((b) => b.text().includes('Camera'))
    expect(camera).toBeTruthy()
    await camera!.trigger('click')
    expect(dashboard.widgets).toHaveLength(1)
    const cameraId = dashboard.widgets[0]!.id
    expect(useWidgetView().get(cameraId)).toBe('prompt')
    expect(useWidgetDraft(() => cameraId).draft.value).toBe('Share my camera')

    // The same chips ride the toolbar flash, and choosing one closes it.
    const quick = useQuickInsert()
    quick.hide()
    quick.show()
    await wrapper.vm.$nextTick()
    const flash = [...document.querySelectorAll('.quick-insert')].at(-1)
    const website = [...flash!.querySelectorAll('button')].find((b) => b.textContent?.includes('Website'))
    expect(website).toBeTruthy()
    website!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(quick.visible.value).toBe(false)
    expect(dashboard.widgets).toHaveLength(2)
    const websiteId = dashboard.widgets[1]!.id
    // A website needs a URL, not a prompt (8eb3a970): the box opens on its URL form
    // and no AI turn is drafted.
    expect(useWidgetView().get(websiteId)).toBe('ui')
    expect(openEmbedFormFor.has(websiteId)).toBe(true)
    expect(useWidgetDraft(() => websiteId).draft.value).toBe('')
    openEmbedFormFor.delete(websiteId)

    const fresh = addDashboard()
    const again = await mountSuspended(DashboardCanvas, {
      props: { dashboard: fresh },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    const frame = again.find('.add-palette-cta__frame')
    expect(frame.element.tagName).toBe('BUTTON')
    await frame.trigger('click')
    expect(fresh.widgets).toHaveLength(1)
    // The drawing does what "Add a widget" does: a box on the welcome hero.
    expect(useWidgetView().get(fresh.widgets[0]!.id)).toBe('ui')
  })

  it('mounts the first batch of boxes and leaves the rest for idle', async () => {
    const widgets = Array.from({ length: 9 }, (_, i) => ({
      id: `w${i}`, fx: 0, fy: 0, fw: 0.2, fh: 0.2, title: `W${i}`
    }))
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard: makeDashboard({ widgets }) },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    const boxes = () => wrapper.findAllComponents({ name: 'DashboardWidgetBox' }).length
    // BOX_BATCH is 8. A 9th box on the opening list must not mount in that same task.
    expect(boxes()).toBe(8)
    await new Promise((resolve) => setTimeout(resolve, 120))
    await nextTick()
    expect(boxes()).toBe(9)
  })

  it('leaves a widget added exactly at the batch edge for the idle slice', async () => {
    const widgets = Array.from({ length: 8 }, (_, i) => ({
      id: `w${i}`, fx: 0, fy: 0, fw: 0.2, fh: 0.2, title: `W${i}`
    }))
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard: makeDashboard({ widgets }) },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    const boxes = () => wrapper.findAllComponents({ name: 'DashboardWidgetBox' }).length
    expect(boxes()).toBe(8)
    await wrapper.setProps({
      dashboard: makeDashboard({
        widgets: [...widgets, { id: 'w8', fx: 0, fy: 0, fw: 0.2, fh: 0.2, title: 'W8' }]
      })
    })
    // revealed === prev === 8, so the 9th must not mount in this task.
    expect(boxes()).toBe(8)
    await new Promise((resolve) => setTimeout(resolve, 120))
    await nextTick()
    expect(boxes()).toBe(9)
  })

  it('shows a widget added inside the open batch without waiting for idle', async () => {
    const widgets = Array.from({ length: 3 }, (_, i) => ({
      id: `w${i}`, fx: 0, fy: 0, fw: 0.2, fh: 0.2, title: `W${i}`
    }))
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard: makeDashboard({ widgets }) },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    expect(wrapper.findAllComponents({ name: 'DashboardWidgetBox' }).length).toBe(3)
    await wrapper.setProps({
      dashboard: makeDashboard({
        widgets: [...widgets, { id: 'w3', fx: 0, fy: 0, fw: 0.2, fh: 0.2, title: 'W3' }]
      })
    })
    expect(wrapper.findAllComponents({ name: 'DashboardWidgetBox' }).length).toBe(4)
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
    expect(wrapper.text()).not.toContain('Sticky note')
  })

  // Desktop: close is one click away from three places (header close, context
  // menu, backspace), so the canvas plays its short exit and toasts an undo.
  it('animates a widget closed on desktop and toasts an undo action', async () => {
    const { addDashboard, dashboards } = useDashboards()
    const dashboard = addDashboard()
    dashboard.widgets.push({ id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'Prices' })

    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true } }
    })

    const removeModal = () => wrapper.findAllComponents(UiConfirmModal)[2]!
    expect(removeModal().props('open')).toBe(false)

    wrapper.findComponent({ name: 'DashboardWidgetBox' }).vm.$emit('remove')
    await wrapper.vm.$nextTick()

    expect(wrapper.findComponent({ name: 'DashboardWidgetBox' }).props('closing')).toBe(true)
    await vi.waitFor(() => expect(dashboard.widgets).toEqual([]))
    expect(removeModal().props('open')).toBe(false)
    expect(toastAdd).toHaveBeenCalledTimes(1)
    const toast = toastAdd.mock.calls[0]![0] as {
      title: string
      actions?: Array<{ label: string; onClick: () => void | Promise<void> }>
    }
    expect(toast.title).toContain('Prices')
    expect(toast.actions?.[0]?.label).toBe('Undo')

    // Toast undo uses the same stack as the toolbar undo button. Undo swaps in a
    // fresh state tree, so re-lookup the screen rather than the stale prop object.
    await toast.actions![0]!.onClick()
    await wrapper.vm.$nextTick()
    const restored = dashboards.value.find((d) => d.id === dashboard.id)!
    expect(restored.widgets.map((w) => w.id)).toEqual(['w1'])
  })

  it('restores a closed widget via the shared undo stack (toolbar undo)', async () => {
    const { addDashboard, dashboards, undo, canUndo } = useDashboards()
    const dashboard = addDashboard()
    dashboard.widgets.push({ id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'Prices' })

    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true } }
    })

    wrapper.findComponent({ name: 'DashboardWidgetBox' }).vm.$emit('remove')
    await vi.waitFor(() => expect(dashboard.widgets).toEqual([]))
    expect(canUndo.value).toBe(true)

    expect(await undo()).toBe(true)
    const restored = dashboards.value.find((d) => d.id === dashboard.id)!
    expect(restored.widgets.map((w) => w.id)).toEqual(['w1'])
  })

  // Phone: keep the confirm modal — the close control is easy to mis-tap.
  it('asks for confirmation before removing a widget on phone, and only removes it on confirm', async () => {
    usePhoneLayout().isPhone.value = true
    const { addDashboard } = useDashboards()
    const dashboard = addDashboard()
    dashboard.widgets.push({ id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'Prices' })

    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true } }
    })

    const removeModal = () => wrapper.findAllComponents(UiConfirmModal)[2]!
    expect(removeModal().props('open')).toBe(false)

    wrapper.findComponent({ name: 'DashboardWidgetBox' }).vm.$emit('remove')
    await wrapper.vm.$nextTick()

    expect(removeModal().props('open')).toBe(true)
    expect(removeModal().props('description')).toContain('Prices')
    expect(dashboard.widgets.map((w) => w.id)).toEqual(['w1'])
    expect(toastAdd).not.toHaveBeenCalled()

    removeModal().vm.$emit('confirm')
    await vi.waitFor(() => expect(dashboard.widgets).toEqual([]))

    expect(removeModal().props('open')).toBe(false)
    // Phone confirm path does not toast — undo still works via the toolbar.
    expect(toastAdd).not.toHaveBeenCalled()
  })

  it('offers Collaborate live… before Publish on the canvas context menu', async () => {
    const { addDashboard } = useDashboards()
    const dashboard = addDashboard()
    dashboard.widgets.push({ id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'Prices' })

    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true } }
    })

    const menuItems = (wrapper.vm as unknown as { menuItems: Array<Array<{ label: string; disabled?: boolean }>> }).menuItems
    const labels = menuItems.flat().map((i) => i.label)
    expect(labels).toContain('Collaborate live…')
    expect(labels).toContain('Publish screen')
    expect(labels).toContain('Publish workspace')
    expect(menuItems.flat().find((i) => i.label === 'Publish screen')?.disabled).toBe(false)
    // Same group as Publish, and before it — the two sharing doors stay together.
    const shareGroup = menuItems.find((g) => g.some((i) => i.label === 'Publish screen'))!
    const collabIdx = shareGroup.findIndex((i) => i.label === 'Collaborate live…')
    const publishIdx = shareGroup.findIndex((i) => i.label === 'Publish screen')
    expect(collabIdx).toBeGreaterThanOrEqual(0)
    expect(collabIdx).toBeLessThan(publishIdx)
    // Free accounts still get a click — the dialog gates the feature.
    expect(shareGroup[collabIdx]!.disabled).toBe(false)
  })

  it('offers the screen archive pair, with export gated on there being something to export', async () => {
    const { addDashboard } = useDashboards()
    const empty = addDashboard()

    const emptyWrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard: empty },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    type Item = { label: string; disabled?: boolean }
    const itemsOf = (w: typeof emptyWrapper) =>
      (w.vm as unknown as { menuItems: Item[][] }).menuItems
    const find = (w: typeof emptyWrapper, label: string) => itemsOf(w).flat().find((i) => i.label === label)

    // Nothing on the screen: there is no archive to write, but a file can still come IN.
    expect(find(emptyWrapper, 'Download screen (.zip)')?.disabled).toBe(true)
    expect(find(emptyWrapper, 'Import screen from .zip…')?.disabled).toBe(false)

    const dashboard = addDashboard()
    dashboard.widgets.push({ id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'Prices' })
    dashboard.locked = true
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    expect(find(wrapper, 'Download screen (.zip)')?.disabled).toBe(false)
    // Importing is additive — it never touches this canvas, so the screen lock does not
    // gate it the way Add widget or Clean dashboard are gated.
    expect(find(wrapper, 'Import screen from .zip…')?.disabled).toBe(false)
    // Both live in one group, next to each other.
    const group = itemsOf(wrapper).find((g) => g.some((i) => i.label === 'Download screen (.zip)'))!
    expect(group.map((i) => i.label)).toEqual(['Download screen (.zip)', 'Import screen from .zip…'])
  })

  // Quick insert: the toolbar flashes the empty screen's add composition over a
  // screen that already has widgets, so adding anything stays two clicks.
  it('flashes the add palette over a live screen and inserts from it', async () => {
    const { addDashboard, setCanvasSize } = useDashboards()
    setCanvasSize(1440, 800)
    const dashboard = addDashboard()
    dashboard.widgets.push({ id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'Prices' })
    const quick = useQuickInsert()
    quick.hide()

    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    // Not the empty state — the palette only exists once the toolbar asks.
    expect(document.querySelector('.quick-insert')).toBeNull()

    quick.show()
    await wrapper.vm.$nextTick()
    // Teleported to <body> so it floats over the widget boxes. Earlier cases in
    // this file leave their canvases mounted (and each renders its own flash),
    // so scope the lookup to the last one — this test's.
    const flash = [...document.querySelectorAll('.quick-insert')].at(-1)
    expect(flash?.textContent).toContain('Add a widget')
    // A HUD, not a modal: the layer itself never eats a click meant for the
    // screen underneath — only the buttons take pointer events.
    expect(flash?.className).toContain('pointer-events-none')

    const chip = [...flash!.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Sticky note'))
    expect(chip).toBeTruthy()
    chip!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()

    // Centred inserts land under the widgets, so a palette insert onto an
    // occupied screen paints above them — otherwise it arrives invisible.
    expect(dashboard.boardElements?.map((e) => e.kind)).toEqual(['note'])
    expect(dashboard.boardElements?.[0]?.above).toBe(true)
    // Choosing closes it — the flash is a shortcut, not a mode.
    expect(quick.visible.value).toBe(false)

    // Going back to work also takes it down (the click itself still lands).
    // Last in this case on purpose: the dismissal arms a short re-open grace.
    quick.show()
    await wrapper.vm.$nextTick()
    expect(quick.visible.value).toBe(true)
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(quick.visible.value).toBe(false)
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
    const removeItem = menuItems.flat().find((i) => i.label === 'Close screen')
    expect(removeItem).toBeTruthy()
    removeItem!.onSelect?.()
    await wrapper.vm.$nextTick()

    expect(removeDashModal().props('open')).toBe(true)
    expect(removeDashModal().props('description')).toContain('To remove')
    expect(dashboards.value.length).toBe(before)

    removeDashModal().vm.$emit('confirm')
    await vi.waitFor(() => {
      expect(dashboards.value.some((d) => d.id === dashboard.id)).toBe(false)
    })

    expect(dashboards.value.length).toBe(before - 1)
    expect(dashboards.value.some((d) => d.id === dashboard.id)).toBe(false)
  })

  it('keeps the widget when the phone removal dialog is dismissed', async () => {
    usePhoneLayout().isPhone.value = true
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

  // Dropping the archive is the second way in, and the one that still works when a
  // browser refuses to open a file dialog — which is how "Import did nothing" happens.
  it('imports a dropped .zip, even onto a locked screen', async () => {
    const dashboard = makeDashboard({ locked: true })
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    const zip = new File(['PK'], 'btc-desk.zip', { type: 'application/zip' })
    await wrapper.find('.canvas-grid').trigger('drop', {
      dataTransfer: { dropEffect: '', effectAllowed: '', types: ['Files'], files: [zip], getData: () => '', setData: () => {} }
    })
    expect(importScreen).toHaveBeenCalledWith(zip)
  })

  it('leaves other dropped files to the image handler', async () => {
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard: makeDashboard() },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    // A non-image on purpose: the image branch prompts for sign-in when signed out,
    // which drags global auth state into a test that is only about routing.
    const notes = new File(['x'], 'notes.txt', { type: 'text/plain' })
    await wrapper.find('.canvas-grid').trigger('drop', {
      dataTransfer: { dropEffect: '', effectAllowed: '', types: ['Files'], files: [notes], getData: () => '', setData: () => {} }
    })
    expect(importScreen).not.toHaveBeenCalled()
  })

  // An upload to storage takes seconds (a video, a long PDF); a second file dropped
  // meanwhile used to be ignored without a word. Drops queue instead.
  it('queues a file dropped while another is still uploading', async () => {
    putAssetMock.mockReset()
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    putAssetMock.mockImplementationOnce(async (file: File) => { await held; return pointerFor(file) })
    putAssetMock.mockImplementation(async (file: File) => pointerFor(file))
    const wrapper = await mountSuspended(DashboardCanvas, {
      props: { dashboard: makeDashboard() },
      global: { stubs: { DashboardWidgetBox: true } }
    })
    const drop = (file: File) => wrapper.find('.canvas-grid').trigger('drop', {
      dataTransfer: { dropEffect: '', effectAllowed: '', types: ['Files'], files: [file], getData: () => '', setData: () => {} }
    })
    await drop(new File(['v'], 'clip.mp4', { type: 'video/mp4' }))
    await drop(new File(['p'], 'report.pdf', { type: 'application/pdf' }))
    expect(putAssetMock).toHaveBeenCalledTimes(1)

    release()
    await vi.waitFor(() => expect(putAssetMock).toHaveBeenCalledTimes(2))
    expect(putAssetMock.mock.calls.map((c) => (c[0] as File).name)).toEqual(['clip.mp4', 'report.pdf'])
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

  // A photo or a video inserted on a phone used to render on a desktop only:
  // the whole annotation layer sat out reflow, so the media the user had just
  // added was invisible on the device they added it from.
  describe('board elements on a phone', () => {
    // happy-dom reports 0 for every client size, and a canvas of width 0 never
    // reflows — pin a phone-sized viewport so the flow layout actually runs.
    function stubViewport(w: number, h: number) {
      const sizes: Array<['clientWidth' | 'clientHeight', number]> = [['clientWidth', w], ['clientHeight', h]]
      for (const [prop, value] of sizes) {
        Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => value })
      }
      return () => {
        for (const [prop] of sizes) {
          Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => 0 })
        }
      }
    }

    function boardDashboard(): Dashboard {
      return makeDashboard({
        widgets: [{ id: 'w1', fx: 0, fy: 0, fw: 1, fh: 0.4, title: 'Prices' }],
        boardElements: [
          { id: 'photo', kind: 'image', fx: 0.1, fy: 0.5, fw: 0.5, fh: 0.3, src: 'https://x/y.png' },
          { id: 'clip', kind: 'video', fx: 0.1, fy: 0.8, fw: 0.5, fh: 0.3, src: 'https://x/y.mp4' },
          { id: 'pointer', kind: 'arrow', fx: 0.7, fy: 0.5, fw: 0.2, fh: 0.1 }
        ]
      })
    }

    it('stacks media with the widgets, and leaves bare decoration out', async () => {
      const restore = stubViewport(390, 700)
      try {
        usePhoneLayout().isPhone.value = true
        const wrapper = await mountSuspended(DashboardCanvas, {
          props: { dashboard: boardDashboard() },
          global: { stubs: { DashboardWidgetBox: true, DashboardBoardElementBox: true } }
        })

        const vm = wrapper.vm as unknown as { reflow: boolean; reflowRects: Map<string, { y: number; h: number }> }
        expect(vm.reflow).toBe(true)

        const rendered = wrapper
          .findAllComponents({ name: 'DashboardBoardElementBox' })
          .map((c) => (c.props('element') as { id: string }).id)
        expect(rendered).toEqual(['photo', 'clip'])

        // Each stacked element got a real slot in the flow, under the widget.
        const rects = vm.reflowRects
        expect(rects.get('pointer')).toBeUndefined()
        const widget = rects.get('w1')!
        for (const id of ['photo', 'clip']) {
          const r = rects.get(id)!
          expect(r.h).toBeGreaterThan(0)
          expect(r.y).toBeGreaterThanOrEqual(widget.y + widget.h)
        }
      } finally {
        restore()
      }
    })

    it('still renders the whole annotation layer on the free canvas', async () => {
      const restore = stubViewport(1440, 900)
      try {
        usePhoneLayout().isPhone.value = false
        const wrapper = await mountSuspended(DashboardCanvas, {
          props: { dashboard: boardDashboard() },
          global: { stubs: { DashboardWidgetBox: true, DashboardBoardElementBox: true } }
        })

        expect((wrapper.vm as unknown as { reflow: boolean }).reflow).toBe(false)
        const rendered = wrapper
          .findAllComponents({ name: 'DashboardBoardElementBox' })
          .map((c) => (c.props('element') as { id: string }).id)
        expect(rendered).toEqual(['photo', 'clip', 'pointer'])
      } finally {
        restore()
      }
    })
  })
  describe('scrollable canvas', () => {
    // The paper must cover the whole scrollport, not just the boxes. The layer is
    // out of flow, so a percentage resolves against the scrollport itself (not
    // against the boxes, the bug an in-flow layer had) and covers it exactly. A
    // pixel length appears only when content runs past the fold: a layer even
    // 1px bigger than the scrollport brings up a scrollbar, which shrinks the
    // measured size, which removes the overflow, which removes the scrollbar —
    // the screen vibrating forever.
    function stubCanvasSize(w: number, h: number) {
      for (const [prop, value] of [['clientWidth', w], ['clientHeight', h]] as const) {
        Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => value })
      }
      return () => {
        for (const prop of ['clientWidth', 'clientHeight'] as const) {
          Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => 0 })
        }
      }
    }

    it('covers the whole scrollport when scroll is on and nothing is past the fold', async () => {
      const restore = stubCanvasSize(1440, 900)
      try {
        const wrapper = await mountSuspended(DashboardCanvas, {
          props: {
            dashboard: makeDashboard({
              allowXScroll: false,
              allowYScroll: true,
              widgets: [{ id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'A' }]
            })
          },
          global: { stubs: { DashboardWidgetBox: true } }
        })
        const style = wrapper.find('.no-callout').attributes('style') ?? ''
        // The box only occupies the corner. Both axes still reach the scrollport,
        // or the empty screen is not part of the canvas.
        expect(style).toMatch(/(?<!-)width:\s*100%/)
        expect(style).toMatch(/(?<!-)height:\s*100%/)
        expect(style).toMatch(/min-height:\s*100%/)
        expect(style).toContain('position: absolute')
        expect(wrapper.find('.canvas-grid').classes()).toContain('overflow-y-auto')
      } finally {
        restore()
      }
    })

    it('covers both edges of the scrollport when both axes scroll and the boxes sit in the corner', async () => {
      const restore = stubCanvasSize(1440, 900)
      try {
        const wrapper = await mountSuspended(DashboardCanvas, {
          props: {
            dashboard: makeDashboard({
              allowXScroll: true,
              allowYScroll: true,
              widgets: [{ id: 'w1', fx: 0, fy: 0, fw: 0.4, fh: 0.35, title: 'A' }]
            })
          },
          global: { stubs: { DashboardWidgetBox: true } }
        })
        const style = wrapper.find('.no-callout').attributes('style') ?? ''
        expect(style).toMatch(/(?<!-)width:\s*100%/)
        expect(style).toMatch(/(?<!-)height:\s*100%/)
      } finally {
        restore()
      }
    })

    it('grows the paper as a fraction of the scrollport when a box sits past the fold', async () => {
      const restore = stubCanvasSize(1440, 900)
      try {
        const wrapper = await mountSuspended(DashboardCanvas, {
          props: {
            dashboard: makeDashboard({
              allowXScroll: false,
              allowYScroll: true,
              widgets: [{ id: 'w1', fx: 0, fy: 0.8, fw: 0.5, fh: 0.5, title: 'A' }]
            })
          },
          global: { stubs: { DashboardWidgetBox: true } }
        })
        const style = wrapper.find('.no-callout').attributes('style') ?? ''
        // 0.8 + 0.5 = 1.3 viewports: the paper runs past the fold, and the
        // cross axis still covers the full scrollport.
        expect(style).toMatch(/height:\s*1170px/)
        expect(style).toMatch(/(?<!-)width:\s*100%/)
      } finally {
        restore()
      }
    })

    it('grows for a board element past the fold the same way it grows for a widget', async () => {
      const restore = stubCanvasSize(1440, 900)
      try {
        const wrapper = await mountSuspended(DashboardCanvas, {
          props: {
            dashboard: makeDashboard({
              allowXScroll: false,
              allowYScroll: true,
              widgets: [{ id: 'w1', fx: 0, fy: 0, fw: 0.4, fh: 0.4, title: 'A' }],
              boardElements: [
                { id: 'note', kind: 'note', fx: 0.1, fy: 1.1, fw: 0.3, fh: 0.4, content: 'below' }
              ]
            })
          },
          global: { stubs: { DashboardWidgetBox: true, DashboardBoardElementBox: true } }
        })
        const style = wrapper.find('.no-callout').attributes('style') ?? ''
        expect(style).toMatch(/height:\s*1350px/)
      } finally {
        restore()
      }
    })

    it('keeps the paper covering the viewport after the screen scroll flag flips on', async () => {
      const restore = stubCanvasSize(1440, 900)
      try {
        const dashboard = makeDashboard({
          allowXScroll: false,
          allowYScroll: false,
          widgets: [{ id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'A' }]
        })
        const wrapper = await mountSuspended(DashboardCanvas, {
          props: { dashboard },
          global: { stubs: { DashboardWidgetBox: true } }
        })
        expect(wrapper.find('.canvas-grid').classes()).toContain('overflow-hidden')

        await wrapper.setProps({ dashboard: { ...dashboard, allowYScroll: true } })

        const root = wrapper.find('.canvas-grid')
        expect(root.classes()).toContain('overflow-y-auto')
        const style = wrapper.find('.no-callout').attributes('style') ?? ''
        expect(style).toMatch(/(?<!-)width:\s*100%/)
        expect(style).toMatch(/(?<!-)height:\s*100%/)
        expect(style).toMatch(/min-height:\s*100%/)
      } finally {
        restore()
      }
    })

    it('does not grow the paper for rounding noise at the edge of the scrollport', async () => {
      const restore = stubCanvasSize(1440, 900)
      try {
        const wrapper = await mountSuspended(DashboardCanvas, {
          props: {
            dashboard: makeDashboard({
              allowXScroll: true,
              allowYScroll: true,
              // A full-bleed box whose fractions carry float noise (its right
              // edge lands at 1440.0000000000014px), and a box half a pixel past
              // the bottom. Math.ceil turned each into a 1px overflow — enough
              // for a scrollbar, and the scrollbar is what started the loop.
              widgets: [
                { id: 'w1', fx: 0.6, fy: 0, fw: 0.4 + 1e-15, fh: 0.5, title: 'A' },
                { id: 'w2', fx: 0, fy: 0.5, fw: 0.3, fh: 0.5 + 0.5 / 900, title: 'B' }
              ]
            })
          },
          global: { stubs: { DashboardWidgetBox: true } }
        })
        const style = wrapper.find('.no-callout').attributes('style') ?? ''
        expect(style).toMatch(/(?<!-)width:\s*100%/)
        expect(style).toMatch(/(?<!-)height:\s*100%/)
        expect(style).not.toMatch(/(?<!-)(width|height):\s*\d+px/)
      } finally {
        restore()
      }
    })

    it('grows the paper once content runs past the scrollport by more than a pixel', async () => {
      const restore = stubCanvasSize(1440, 900)
      try {
        const wrapper = await mountSuspended(DashboardCanvas, {
          props: {
            dashboard: makeDashboard({
              allowXScroll: false,
              allowYScroll: true,
              widgets: [{ id: 'w1', fx: 0, fy: 0.5, fw: 0.5, fh: 0.5 + 2 / 900, title: 'A' }]
            })
          },
          global: { stubs: { DashboardWidgetBox: true } }
        })
        const style = wrapper.find('.no-callout').attributes('style') ?? ''
        expect(style).toMatch(/(?<!-)height:\s*902px/)
      } finally {
        restore()
      }
    })

    it('clips its own descendants so their overhang never adds scroll area', async () => {
      const restore = stubCanvasSize(1440, 900)
      try {
        const wrapper = await mountSuspended(DashboardCanvas, {
          props: {
            dashboard: makeDashboard({
              allowXScroll: true,
              allowYScroll: true,
              // Touching the bottom-right corner: the box's resize grips and
              // link port straddle that edge and used to stretch the scroll
              // area 12px past it.
              widgets: [{ id: 'w1', fx: 0.5, fy: 0.5, fw: 0.5, fh: 0.5, title: 'A' }]
            })
          },
          global: { stubs: { DashboardWidgetBox: true } }
        })
        expect(wrapper.find('.no-callout').attributes('style') ?? '').toContain('overflow: clip')
      } finally {
        restore()
      }
    })
  })

  describe('canvas zoom', () => {
    // Zoom is a VIEW transform on the content layer. Everything else on the
    // canvas — every stored fraction, every px the layout engine computes — is
    // measured against the UNZOOMED viewport, which is what makes it safe: a
    // zoomed screen and an unzoomed one are the same layout.
    function stubCanvasSize(w: number, h: number) {
      for (const [prop, value] of [['clientWidth', w], ['clientHeight', h]] as const) {
        Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => value })
      }
      return () => {
        for (const prop of ['clientWidth', 'clientHeight'] as const) {
          Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => 0 })
        }
      }
    }

    async function mountAt(zoom: number | undefined, isPhone = false) {
      usePhoneLayout().isPhone.value = isPhone
      return mountSuspended(DashboardCanvas, {
        props: {
          dashboard: makeDashboard({
            zoom,
            widgets: [{ id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'A' }]
          })
        },
        global: { stubs: { DashboardWidgetBox: true } }
      })
    }

    it('scales the content layer and grows it to keep covering the viewport', async () => {
      const restore = stubCanvasSize(1440, 900)
      try {
        const wrapper = await mountAt(0.8)
        const layer = wrapper.find('.no-callout')
        const style = layer.attributes('style') ?? ''
        expect(style).toContain('scale(0.8)')
        // 100/0.8: the layer has to be 125% of the viewport for the scaled
        // result to still reach every edge, or the backdrop pulls away from them.
        expect(style).toContain('125%')
        // The paper (dots / grid / …) lives on this same layer so zooming out
        // makes the marks smaller and tighter, like the camera pulled back.
        expect(layer.classes().some((c) => c.startsWith('canvas-pattern--'))).toBe(true)
        expect(wrapper.find('.canvas-grid').classes().some((c) => c.startsWith('canvas-pattern--'))).toBe(false)
      } finally {
        restore()
      }
    })

    it('writes no transform at all at 100%', async () => {
      const restore = stubCanvasSize(1440, 900)
      try {
        // Not scale(1): a transform makes the layer the containing block for any
        // fixed-position descendant (the gesture shield is one), so the default
        // path must stay untransformed.
        const style = (await mountAt(undefined)).find('.no-callout').attributes('style') ?? ''
        expect(style).not.toContain('scale')
      } finally {
        restore()
      }
    })

    it('takes keyboard focus when the empty canvas is pressed', async () => {
      const restore = stubCanvasSize(1440, 900)
      try {
        const wrapper = await mountAt(undefined)
        const root = wrapper.find('[data-nexow-dashboard-canvas]')
        expect(root.attributes('tabindex')).toBe('-1')
        document.body.appendChild(wrapper.element as HTMLElement)
        const iframe = document.createElement('iframe')
        document.body.appendChild(iframe)
        iframe.focus()
        expect(document.activeElement).toBe(iframe)

        await wrapper.find('.no-callout').trigger('pointerdown')
        expect(document.activeElement).toBe(root.element)

        iframe.remove()
      } finally {
        restore()
      }
    })

    it('ignores a stored zoom while the canvas reflows into a phone stack', async () => {
      const restore = stubCanvasSize(380, 800)
      try {
        const wrapper = await mountAt(0.5, true)
        expect((wrapper.vm as unknown as { reflow: boolean }).reflow).toBe(true)
        expect(wrapper.find('.no-callout').attributes('style') ?? '').not.toContain('scale')
      } finally {
        restore()
      }
    })
  })
})

// A side panel opening in push mode shrinks the canvas over a 200ms width transition. The
// canvas adopts the final width the moment the panels' width changes and ignores the
// in-between frames, so every box glides once instead of being retargeted per frame.
describe('DashboardCanvas during a panel slide', () => {
  it('adopts the pushed width at once', async () => {
    const widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    const heightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 })
    try {
      const wrapper = await mountSuspended(DashboardCanvas, {
        props: { dashboard: makeDashboard() },
        global: { stubs: { DashboardWidgetBox: true } }
      })
      const canvasSize = useState<{ w: number, h: number }>('nexow-canvas-size')
      expect(canvasSize.value).toEqual({ w: 1200, h: 800 })

      const panels = usePanelBehavior()
      expect(panels.overlayActive.value).toBe(false)
      panels.setPanelOpen('library', true)
      await nextTick()
      expect(canvasSize.value.w).toBe(1200 - panels.widthFor('library'))

      panels.setPanelOpen('library', false)
      await nextTick()
      expect(canvasSize.value.w).toBe(1200)
      wrapper.unmount()
    } finally {
      if (widthDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', widthDesc)
      if (heightDesc) Object.defineProperty(HTMLElement.prototype, 'clientHeight', heightDesc)
    }
  })
})

// Several canvases are mounted at once (live screens, every workspace's screen
// on display). Each one has to measure itself: inheriting the shared size laid
// the next canvas out in the previous canvas's box until ResizeObserver corrected it.
describe('DashboardCanvas size is per canvas', () => {
  function stubClientSize(w: number, h: number) {
    const widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    const heightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => w })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => h })
    return () => {
      if (widthDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', widthDesc)
      if (heightDesc) Object.defineProperty(HTMLElement.prototype, 'clientHeight', heightDesc)
    }
  }

  it('does not lay out from another canvas before it has measured itself', async () => {
    const shared = useState<{ w: number, h: number }>('nexow-canvas-size', () => ({ w: 0, h: 0 }))
    shared.value = { w: 1440, h: 800 }
    const restore = stubClientSize(0, 0)
    try {
      const wrapper = await mountSuspended(DashboardCanvas, {
        props: { dashboard: makeDashboard() },
        global: { stubs: { DashboardWidgetBox: true } }
      })
      expect((wrapper.vm as unknown as { size: { w: number, h: number } }).size).toEqual({ w: 0, h: 0 })
      expect(wrapper.find('.no-callout').classes()).toContain('invisible')
      expect(shared.value).toEqual({ w: 1440, h: 800 })
      wrapper.unmount()
    } finally {
      restore()
      shared.value = { w: 0, h: 0 }
    }
  })

  it('does not let a background canvas replace the size widgets are placed against', async () => {
    const shared = useState<{ w: number, h: number }>('nexow-canvas-size', () => ({ w: 0, h: 0 }))
    shared.value = { w: 1440, h: 800 }
    const restore = stubClientSize(640, 480)
    try {
      const wrapper = await mountSuspended(DashboardCanvas, {
        props: { dashboard: makeDashboard({ id: 'other' }), active: false },
        global: { stubs: { DashboardWidgetBox: true } }
      })
      expect((wrapper.vm as unknown as { size: { w: number, h: number } }).size).toEqual({ w: 640, h: 480 })
      expect(shared.value).toEqual({ w: 1440, h: 800 })
      wrapper.unmount()
    } finally {
      restore()
      shared.value = { w: 0, h: 0 }
    }
  })

  it('publishes the size it already measured when that screen is shown', async () => {
    const shared = useState<{ w: number, h: number }>('nexow-canvas-size', () => ({ w: 0, h: 0 }))
    shared.value = { w: 1440, h: 800 }
    const restore = stubClientSize(640, 480)
    try {
      const wrapper = await mountSuspended(DashboardCanvas, {
        props: { dashboard: makeDashboard({ id: 'other' }), active: false },
        global: { stubs: { DashboardWidgetBox: true } }
      })
      expect(shared.value).toEqual({ w: 1440, h: 800 })
      await wrapper.setProps({ active: true })
      // The stored box, not a later ResizeObserver pass — placement reads this
      // slot the moment the screen is the one on display.
      expect(shared.value).toEqual({ w: 640, h: 480 })
      wrapper.unmount()
    } finally {
      restore()
      shared.value = { w: 0, h: 0 }
    }
  })

  it('publishes the size it already measured when its workspace returns', async () => {
    const shared = useState<{ w: number, h: number }>('nexow-canvas-size', () => ({ w: 0, h: 0 }))
    shared.value = { w: 1440, h: 800 }
    const gate = ref(false)
    const restore = stubClientSize(900, 700)
    const Host = defineComponent({
      setup() {
        provideWidgetsActive(gate)
        return () => h(DashboardCanvas, { dashboard: makeDashboard({ id: 'ws' }), active: true })
      }
    })
    try {
      const wrapper = await mountSuspended(Host, {
        global: { stubs: { DashboardWidgetBox: true } }
      })
      expect(shared.value).toEqual({ w: 1440, h: 800 })
      gate.value = true
      await nextTick()
      expect(shared.value).toEqual({ w: 900, h: 700 })
      wrapper.unmount()
    } finally {
      restore()
      shared.value = { w: 0, h: 0 }
    }
  })
})

