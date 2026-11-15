import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, reactive, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useCanvasSelection, intersectingWidgets } from '~/widgets/dashboards/canvas/useCanvasSelection'
import { useWidgetSelection } from '~/composables/widgets/useWidgetSelection'
import type { Dashboard } from '~/widgets/dashboards/types'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()!() })
function pointer(type: string, x: number, y: number, extra = {}) {
  return Object.assign(new Event(type, { cancelable: true }), { button: 0, pointerType: 'mouse', pointerId: 1, clientX: x, clientY: y, ...extra }) as PointerEvent
}
const widgets = [
  { id: 'a', title: 'Alarm', fx: .1, fy: .1, fw: .2, fh: .04, collapsed: true },
  { id: 'b', title: 'Todo', fx: .4, fy: .1, fw: .2, fh: .3 }
]
describe('canvas rectangle selection and rigid movement', () => {
  it('uses actual collapsed geometry and excludes hidden/grouped widgets', () => {
    expect(intersectingWidgets([...widgets, { ...widgets[0]!, id: 'hidden', hidden: true }, { ...widgets[0]!, id: 'member', groupId: 'g' }], { x: 100, y: 100, w: 200, h: 45 }, { w: 1000, h: 1000 })).toEqual(['a'])
  })
  it('selects in content coordinates, moves the group rigidly and cancels as one undo gesture', async () => {
    const dashboard = reactive<Dashboard>({ id: 'd', name: 'Main', widgets: widgets.map(w => ({ ...w })) })
    const begin = vi.fn(), end = vi.fn()
    let api!: ReturnType<typeof useCanvasSelection>, selection!: ReturnType<typeof useWidgetSelection>
    const wrapper = await mountSuspended(defineComponent({ setup() {
      selection = useWidgetSelection(); selection.clear()
      api = useCanvasSelection({ dashboard: () => dashboard, enabled: () => true, size: ref({ w: 1000, h: 1000 }), point: (x, y) => ({ x: x / 2, y: y / 2 }), selection,
        update: (id, p) => Object.assign(dashboard.widgets.find(w => w.id === id)!, p), updateGroup: () => {}, beginGesture: begin, endGesture: end, edgeAutoScroll: () => false })
      return () => h('div')
    } }))
    cleanups.push(() => wrapper.unmount())
    api.startRectangle(pointer('pointerdown', 100, 100))
    window.dispatchEvent(pointer('pointermove', 1300, 900))
    window.dispatchEvent(pointer('pointerup', 1300, 900))
    expect(selection.selectedIds.value).toEqual(['a', 'b'])
    api.startGroupDrag(pointer('pointerdown', 200, 200), 'a')
    window.dispatchEvent(pointer('pointermove', 400, 500))
    expect(dashboard.widgets[0]!.fx).toBeCloseTo(.2)
    expect(dashboard.widgets[1]!.fx - dashboard.widgets[0]!.fx).toBeCloseTo(.3)
    expect(dashboard.widgets[0]!.fy).toBeCloseTo(.25)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(dashboard.widgets[0]!.fx).toBeCloseTo(.1)
    expect(dashboard.widgets[1]!.fx).toBeCloseTo(.4)
    expect(begin).toHaveBeenCalledOnce(); expect(end).toHaveBeenCalledOnce()
  })
})
