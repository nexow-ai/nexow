// useWidgetDrag `nudge` — the keyboard twin of a gesture. One step must commit
// through the same hooks a mouse drop does (drag start/end around the update, the
// make-room shove, resize start/end around the cascade), and refuse when the box
// can't move.
import { describe, it, expect, vi } from 'vitest'
import { h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useWidgetDrag } from '~/composables/widgets/useWidgetDrag'
import type { Widget } from '~/composables/widgets/useDashboards'

async function mountDrag(overrides: Partial<Parameters<typeof useWidgetDrag>[0]> = {}) {
  const calls: string[] = []
  const spy = (name: string) => vi.fn((..._args: unknown[]) => { calls.push(name) })
  const spies = {
    onUpdate: spy('update'),
    onResize: spy('resize'),
    onResizeStart: spy('resizeStart'),
    onResizeEnd: spy('resizeEnd'),
    onDragStart: spy('dragStart'),
    onDragEnd: spy('dragEnd'),
    onArrange: spy('arrange'),
    onFocus: spy('focus')
  }
  let api!: ReturnType<typeof useWidgetDrag>
  await mountSuspended({
    setup() {
      api = useWidgetDrag({
        widgetId: () => 'w-1',
        canvasW: () => 1000,
        canvasH: () => 800,
        siblings: () => [],
        blocked: () => false,
        px: () => ({ x: 100, y: 100, w: 200, h: 200 }),
        ...spies,
        ...overrides
      })
      return () => h('div')
    }
  })
  return { api: () => api, spies, calls }
}

describe('useWidgetDrag nudge', () => {
  it('a move step commits like a dropped drag: start → update → arrange → end', async () => {
    const { api, spies, calls } = await mountDrag()
    expect(api().nudge('drag', 8, 0)).toBe(true)
    expect(spies.onUpdate).toHaveBeenCalledWith({ fx: 108 / 1000 })
    expect(spies.onArrange).toHaveBeenCalledWith('x')
    expect(calls).toEqual(['focus', 'dragStart', 'update', 'arrange', 'dragEnd'])
    expect(api().interacting.value).toBe(false)
  })

  it('a vertical step arranges along y', async () => {
    const { api, spies } = await mountDrag()
    api().nudge('drag', 0, -48)
    expect(spies.onUpdate).toHaveBeenCalledWith({ fy: 52 / 800 })
    expect(spies.onArrange).toHaveBeenCalledWith('y')
  })

  it('clamps at the canvas edge and commits nothing once against it', async () => {
    const { api, spies } = await mountDrag({ px: () => ({ x: 0, y: 0, w: 200, h: 200 }) })
    expect(api().nudge('drag', -8, 0)).toBe(true)
    expect(spies.onUpdate).not.toHaveBeenCalled()
    expect(spies.onDragStart).not.toHaveBeenCalled()
  })

  it('a window (floating) moves without shoving its neighbours', async () => {
    const { api, spies } = await mountDrag({ floating: () => true })
    api().nudge('drag', 8, 0)
    expect(spies.onUpdate).toHaveBeenCalled()
    expect(spies.onArrange).not.toHaveBeenCalled()
  })

  it('a resize step goes through the cascade between resize start and end', async () => {
    const { api, spies, calls } = await mountDrag({ pushNeighbors: () => true })
    expect(api().nudge('resize', 8, 0, 'right')).toBe(true)
    expect(spies.onResize).toHaveBeenCalledWith({ w: 208, h: 200, fromLeft: false, fromTop: false })
    expect(calls).toEqual(['focus', 'resizeStart', 'resize', 'resizeEnd'])
  })

  it('without neighbour pushing a resize patches the rect, never below the minimum size', async () => {
    const { api, spies } = await mountDrag({ pushNeighbors: () => false })
    api().nudge('resize', 0, -5000, 'bottom')
    const patch = spies.onUpdate.mock.calls[0]![0] as Partial<Widget>
    expect(patch.fh).toBeGreaterThan(0)
    expect(patch.fh! * 800).toBeLessThan(200)
  })

  it('refuses while blocked (locked / maximized) or in the small-screen reflow', async () => {
    const blocked = await mountDrag({ blocked: () => true })
    expect(blocked.api().nudge('drag', 8, 0)).toBe(false)
    expect(blocked.spies.onUpdate).not.toHaveBeenCalled()

    const reflow = await mountDrag({ reflow: () => true })
    expect(reflow.api().nudge('resize', 0, 8, 'bottom')).toBe(false)
    expect(reflow.spies.onResizeStart).not.toHaveBeenCalled()
  })
})
