import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, reactive, ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useCanvasSelection, intersectingWidgets, intersectingBoardElements } from '~/widgets/dashboards/canvas/useCanvasSelection'
import { useWidgetSelection } from '~/composables/widgets/useWidgetSelection'
import type { Dashboard } from '~/widgets/dashboards/types'
import type { BoardElement } from '~/utils/dashboard/boardElement'

const cleanups: (() => void)[] = []
let frames: Map<number, FrameRequestCallback>, frameId: number
beforeEach(() => {
  frames = new Map(); frameId = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { const id = ++frameId; frames.set(id, callback); return id })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
})
afterEach(() => { while (cleanups.length) cleanups.pop()!(); vi.unstubAllGlobals() })
function paint() { const pending = [...frames]; frames.clear(); for (const [, callback] of pending) callback(performance.now()) }
function pointer(type: string, x: number, y: number, extra = {}) {
  return Object.assign(new Event(type, { cancelable: true }), { button: 0, pointerType: 'mouse', pointerId: 1, clientX: x, clientY: y, ...extra }) as PointerEvent
}
const widgets = [
  { id: 'a', title: 'Alarm', fx: .1, fy: .1, fw: .2, fh: .04, collapsed: true },
  { id: 'b', title: 'Todo', fx: .4, fy: .1, fw: .2, fh: .3 }
]
async function fixture(options: { zoom?: number; scrolling?: boolean; point?: (x: number, y: number) => { x: number; y: number }; pan?: () => boolean } = {}) {
  const dashboard = reactive<Dashboard>({ id: 'd', name: 'Main', widgets: widgets.map(w => ({ ...w })), allowXScroll: !!options.scrolling, allowYScroll: !!options.scrolling })
  const zoom = ref(options.zoom ?? 1), begin = vi.fn(), end = vi.fn()
  const update = vi.fn((id: string, patch: object) => { Object.assign(dashboard.widgets.find(w => w.id === id)!, patch) })
  let api!: ReturnType<typeof useCanvasSelection>, selection!: ReturnType<typeof useWidgetSelection>
  const wrapper = await mountSuspended(defineComponent({ setup() {
    selection = useWidgetSelection(); selection.clear(); selection.selectedIds.value = ['a', 'b']
    api = useCanvasSelection({ dashboard: () => dashboard, enabled: () => true, size: ref({ w: 1000, h: 1000 }),
      point: options.point ?? ((x, y) => ({ x: x / zoom.value, y: y / zoom.value })), zoom: () => zoom.value, selection,
      update, updateGroup: () => {}, beginGesture: begin, endGesture: end, edgeAutoScroll: options.pan ?? (() => false) })
    return () => h('div')
  } }))
  cleanups.push(() => wrapper.unmount())
  return { api, dashboard, zoom, begin, end, update }
}
describe('canvas rectangle selection and rigid movement', () => {
  it('drags a mixed selection — a widget and board elements — as one set, from either', async () => {
    const dashboard = reactive<Dashboard>({
      id: 'd', name: 'Main', widgets: [{ ...widgets[1]! }],
      boardElements: [
        { id: 'n', kind: 'note', fx: .1, fy: .5, fw: .1, fh: .1 },
        { id: 'c', kind: 'arrow', fx: 0, fy: 0, fw: .1, fh: .1, from: { id: 'n' }, to: { id: 'b' } }
      ]
    })
    const board = ref(['n', 'c'])
    const updateBoard = vi.fn((id: string, p: { fx: number; fy: number }) => Object.assign(dashboard.boardElements!.find(e => e.id === id)!, p))
    let api!: ReturnType<typeof useCanvasSelection>
    const wrapper = await mountSuspended(defineComponent({ setup() {
      const selection = useWidgetSelection(); selection.clear(); selection.selectedIds.value = ['b']
      api = useCanvasSelection({ dashboard: () => dashboard, enabled: () => true, size: ref({ w: 1000, h: 1000 }), point: (x, y) => ({ x, y }), selection,
        update: (id, p) => Object.assign(dashboard.widgets.find(w => w.id === id)!, p), updateGroup: () => {}, beginGesture: () => {}, endGesture: () => {},
        edgeAutoScroll: () => false, boardSelection: board, updateBoard })
      return () => h('div')
    } }))
    cleanups.push(() => wrapper.unmount())
    expect(api.startGroupDrag(pointer('pointerdown', 150, 550), 'n')).toBe(true)
    window.dispatchEvent(pointer('pointermove', 250, 600))
    paint()
    expect(dashboard.widgets[0]!.fx).toBeCloseTo(.5)
    expect(dashboard.boardElements![0]!.fx).toBeCloseTo(.2)
    expect(dashboard.boardElements![0]!.fy).toBeCloseTo(.55)
    // The bound connector follows its boxes on its own.
    expect(updateBoard.mock.calls.some(([id]) => id === 'c')).toBe(false)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(dashboard.boardElements![0]!.fx).toBeCloseTo(.1)
    // Board elements alone are the elements' own drag, not this one.
    board.value = ['n']
    dashboard.widgets[0]!.id = 'x'
    expect(api.startGroupDrag(pointer('pointerdown', 150, 550), 'n')).toBe(false)
  })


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
    paint()
    expect(dashboard.widgets[0]!.fx).toBeCloseTo(.2)
    expect(dashboard.widgets[1]!.fx - dashboard.widgets[0]!.fx).toBeCloseTo(.3)
    expect(dashboard.widgets[0]!.fy).toBeCloseTo(.25)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(dashboard.widgets[0]!.fx).toBeCloseTo(.1)
    expect(dashboard.widgets[1]!.fx).toBeCloseTo(.4)
    expect(begin).toHaveBeenCalledOnce(); expect(end).toHaveBeenCalledOnce()
  })

  it('coalesces high-rate moves and commits the exact release position before another frame', async () => {
    const f = await fixture()
    f.api.startGroupDrag(pointer('pointerdown', 100, 100), 'a')
    expect(f.api.movingIds.value).toEqual(['a', 'b'])
    for (let i = 0; i <= 20; i++) window.dispatchEvent(pointer('pointermove', 210 + i, 220 + i))
    expect(f.update).not.toHaveBeenCalled()
    paint()
    expect(f.update).toHaveBeenCalledTimes(2)
    expect(f.dashboard.widgets[0]!.fx).toBeCloseTo(.23)
    expect(f.dashboard.widgets[0]!.fy).toBeCloseTo(.24)
    window.dispatchEvent(pointer('pointermove', 260, 260))
    window.dispatchEvent(pointer('pointerup', 290, 280))
    expect(f.dashboard.widgets[0]!.fx).toBeCloseTo(.29)
    expect(f.dashboard.widgets[0]!.fy).toBeCloseTo(.28)
    expect(f.dashboard.widgets[1]!.fx).toBeCloseTo(.59)
    expect(f.dashboard.widgets[1]!.fy).toBeCloseTo(.28)
    expect(f.api.movingIds.value).toEqual([])
    expect(frames.size).toBe(0)
    expect(f.begin).toHaveBeenCalledOnce(); expect(f.end).toHaveBeenCalledOnce()
  })

  it('keeps edge panning under a held pointer at half zoom and stops exactly on release', async () => {
    let scroll = 0
    const pan = vi.fn(() => { if (scroll >= 60) return false; scroll += 20; return true })
    const f = await fixture({ zoom: .5, scrolling: true, point: (x, y) => ({ x: (x + scroll) / .5, y: y / .5 }), pan })
    f.api.startGroupDrag(pointer('pointerdown', 50, 50), 'a')
    window.dispatchEvent(pointer('pointermove', 150, 75))
    paint()
    expect(f.dashboard.widgets[0]!.fx).toBeCloseTo(.34)
    paint(); paint(); paint()
    expect(scroll).toBe(60)
    expect(f.dashboard.widgets[0]!.fx).toBeCloseTo(.42)
    expect(f.dashboard.widgets[1]!.fx - f.dashboard.widgets[0]!.fx).toBeCloseTo(.3)
    expect(f.dashboard.widgets[0]!.fy).toBeCloseTo(.15)
    const preview = f.dashboard.widgets.map(w => [w.fx, w.fy])
    window.dispatchEvent(pointer('pointerup', 150, 75))
    expect(f.dashboard.widgets.map(w => [w.fx, w.fy])).toEqual(preview)
    expect(frames.size).toBe(0)
    expect(pan).toHaveBeenCalledTimes(4)
  })

  it('recalculates content position after scrolling or zoom changes without a new pointer event', async () => {
    let scroll = 0, scale = 2
    const f = await fixture({ zoom: 2, scrolling: true, point: (x, y) => ({ x: (x + scroll) / scale, y: y / scale }) })
    f.api.startGroupDrag(pointer('pointerdown', 200, 200), 'a')
    window.dispatchEvent(pointer('pointermove', 240, 240)); paint()
    expect(f.dashboard.widgets[0]!.fx).toBeCloseTo(.12)
    scroll = 100
    window.dispatchEvent(new Event('scroll')); paint()
    expect(f.dashboard.widgets[0]!.fx).toBeCloseTo(.17)
    scale = .5; f.zoom.value = .5; paint()
    expect(f.dashboard.widgets[0]!.fx).toBeCloseTo(.68)
    expect(f.dashboard.widgets[0]!.fy).toBeCloseTo(.48)
    expect(f.dashboard.widgets[1]!.fx - f.dashboard.widgets[0]!.fx).toBeCloseTo(.3)
    window.dispatchEvent(pointer('pointerup', 240, 240))
  })

  it('clamps one rigid cohort and preserves a collapsed member size and restore data', async () => {
    const f = await fixture()
    f.dashboard.widgets[0]!.collapseRestore = { fh: .55, headerHidden: true }
    f.api.startGroupDrag(pointer('pointerdown', 100, 100), 'a')
    window.dispatchEvent(pointer('pointermove', -500, -500)); paint()
    expect(f.dashboard.widgets[0]!.fx).toBeCloseTo(0)
    expect(f.dashboard.widgets[1]!.fx).toBeCloseTo(.3)
    window.dispatchEvent(pointer('pointerup', 2000, 2000))
    expect(f.dashboard.widgets[0]!.fx).toBeCloseTo(.5)
    expect(f.dashboard.widgets[1]!.fx).toBeCloseTo(.8)
    expect(f.dashboard.widgets[0]).toMatchObject({ collapsed: true, fw: .2, fh: .04, collapseRestore: { fh: .55, headerHidden: true } })
  })

  it('ignores another pointer and cancels pending frames without moving hidden or locked widgets', async () => {
    const f = await fixture({ scrolling: true, pan: () => true })
    f.dashboard.widgets.push({ ...widgets[0]!, id: 'hidden', hidden: true })
    f.api.startGroupDrag(pointer('pointerdown', 100, 100), 'a')
    window.dispatchEvent(pointer('pointermove', 500, 500, { pointerId: 2 }))
    expect(frames.size).toBe(0)
    window.dispatchEvent(pointer('pointermove', 300, 300)); paint()
    window.dispatchEvent(pointer('pointercancel', 300, 300))
    expect(f.dashboard.widgets[0]!.fx).toBeCloseTo(.1)
    expect(f.dashboard.widgets[1]!.fx).toBeCloseTo(.4)
    expect(f.dashboard.widgets[2]!.fx).toBeCloseTo(.1)
    expect(f.api.moving.value).toBe(false)
    expect(frames.size).toBe(0)
    f.dashboard.widgets[1]!.locked = true
    expect(f.api.startGroupDrag(pointer('pointerdown', 100, 100), 'a')).toBe(true)
    expect(f.begin).toHaveBeenCalledOnce()
    expect(f.end).toHaveBeenCalledOnce()
  })
})

describe('intersectingBoardElements', () => {
  const size = { w: 1000, h: 1000 }
  const els = [
    { id: 'note', kind: 'note', fx: 0.1, fy: 0.1, fw: 0.1, fh: 0.1 },
    { id: 'frame', kind: 'frame', fx: 0, fy: 0, fw: 0.5, fh: 0.5 },
    { id: 'far', kind: 'rect', fx: 0.8, fy: 0.8, fw: 0.1, fh: 0.1 }
  ] as BoardElement[]

  it('picks what the marquee touches, but a frame only when wholly inside', () => {
    // A marquee inside the frame, over the note.
    expect(intersectingBoardElements(els, { x: 50, y: 50, w: 200, h: 200 }, size)).toEqual(['note'])
    // A marquee around everything.
    expect(intersectingBoardElements(els, { x: 0, y: 0, w: 1000, h: 1000 }, size)).toEqual(['note', 'frame', 'far'])
  })
})
