// Protects the scaffolding WidgetBox and GroupBox both stand on. The two boxes used to
// be near-identical copies of this logic and had already drifted; the point of the
// composable is that there is now exactly one implementation of:
//   - pixel geometry derived from fractional storage (so a canvas resize rescales it),
//   - the EPHEMERAL maximize / fullscreen overlays — the stored fractions must
//     survive untouched, or restoring puts the box back somewhere it never was,
//   - the `raised` elevation that has to outlive the shrink animation (onSettled),
//   - minimize, which writes fractions on the free canvas but ONLY the phone height
//     while reflowing (a phone edit may never rewrite the desktop layout), and
//   - the gesture engine being blocked while locked, maximized, or fullscreen.
import { nextTick } from 'vue'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { h, reactive } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useCanvasBox } from '~/composables/widgets/useCanvasBox'
import { resetCanvasBoxLayer, useCanvasBoxLayer } from '~/composables/widgets/useCanvasBoxLayer'
import type { Widget } from '~/composables/widgets/useDashboards'
import { MIN_PX, flowRefHeight } from '~/utils/dashboard/layout'

interface BoxCfg {
  id: string
  item: { fx: number; fy: number; fw: number; fh: number }
  canvasW: number
  canvasH: number
  locked: boolean
  reflow: boolean
  reflowRect: { x: number; y: number; w: number; h: number } | null
  siblings: Widget[]
  chromeBottom: number
}

beforeEach(() => resetCanvasBoxLayer())

/** Mount a host wiring configurable getters + spy callbacks into useCanvasBox. */
async function mountBox(overrides: Partial<BoxCfg> = {}) {
  const cfg = reactive<BoxCfg>({
    id: 'box-1',
    item: { fx: 0.1, fy: 0.2, fw: 0.4, fh: 0.5 },
    canvasW: 1000,
    canvasH: 800,
    locked: false,
    reflow: false,
    reflowRect: null,
    siblings: [],
    chromeBottom: 0,
    ...overrides
  })
  const spies = {
    onUpdate: vi.fn((_patch: Partial<Widget>) => {}),
    onResize: vi.fn(),
    onDragStart: vi.fn(),
    onResizeEnd: vi.fn(),
    onResizeStart: vi.fn(),
    onDragEnd: vi.fn(),
    onFocus: vi.fn()
  }
  let api!: ReturnType<typeof useCanvasBox>
  let layer!: ReturnType<typeof useCanvasBoxLayer>
  await mountSuspended({
    setup() {
      useState('nexow-canvas-chrome-bottom').value = cfg.chromeBottom
      layer = useCanvasBoxLayer()
      api = useCanvasBox({
        id: () => cfg.id,
        item: () => cfg.item,
        canvasW: () => cfg.canvasW,
        canvasH: () => cfg.canvasH,
        siblings: () => cfg.siblings,
        locked: () => cfg.locked,
        reflow: () => cfg.reflow,
        reflowRect: () => cfg.reflowRect,
        ...spies
      })
      return () => h('div')
    }
  })
  return { cfg, spies, api: () => api, layer: () => layer }
}

function pointerDown(clientX = 0, clientY = 0): PointerEvent {
  return {
    button: 0,
    clientX,
    clientY,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn()
  } as unknown as PointerEvent
}

function fireMove(clientX: number, clientY: number) {
  window.dispatchEvent(Object.assign(new Event('pointermove'), { clientX, clientY }))
}

function fireUp() {
  window.dispatchEvent(new Event('pointerup'))
}

/** Drag/resize writes are rAF-throttled; wait one frame for them to land. */
function flushFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
}

describe('useCanvasBox — geometry', () => {
  it('derives pixel geometry from the stored fractions and the live canvas size', async () => {
    const { cfg, api } = await mountBox()
    expect(api().px.value).toEqual({ x: 100, y: 160, w: 400, h: 400 })
    expect(api().box.value).toEqual(api().px.value)

    // The canvas shrinking rescales the box — nothing is cached in pixels.
    cfg.canvasW = 500
    cfg.canvasH = 400
    expect(api().px.value).toEqual({ x: 50, y: 80, w: 200, h: 200 })
  })

  it('renders the reflow rect while the canvas is reflowing, without touching storage', async () => {
    const { cfg, api } = await mountBox({ reflow: true, reflowRect: { x: 0, y: 12, w: 380, h: 240 } })
    expect(api().box.value).toEqual({ x: 0, y: 12, w: 380, h: 240 })
    // The desktop rect the screen was authored with is still there underneath.
    expect(api().px.value).toEqual({ x: 100, y: 160, w: 400, h: 400 })

    // A reflowing canvas with no rect yet for this box falls back to storage
    // rather than collapsing it to nothing.
    cfg.reflowRect = null
    expect(api().box.value).toEqual(api().px.value)
  })
})

describe('useCanvasBox — maximize', () => {
  it('fills available space without rewriting the stored fractions, and restores exactly', async () => {
    const { cfg, spies, api } = await mountBox()
    const stored = { ...cfg.item }

    api().toggleMaximize()
    expect(api().maximized.value).toBe(true)
    expect(api().fullscreen.value).toBe(false)
    expect(api().raised.value).toBe(true)
    // Alone on the canvas, available space is the whole canvas.
    expect(api().box.value).toEqual({ x: 0, y: 0, w: 1000, h: 800 })
    // Ephemeral: no geometry was committed, so the restore is byte-exact.
    expect(spies.onUpdate).not.toHaveBeenCalled()
    expect(cfg.item).toEqual(stored)

    api().toggleMaximize()
    expect(api().maximized.value).toBe(false)
    expect(api().box.value).toEqual({ x: 100, y: 160, w: 400, h: 400 })
  })

  it('stops at a neighbouring widget instead of covering it', async () => {
    const { api } = await mountBox({
      siblings: [
        { id: 'box-1', fx: 0.1, fy: 0.2, fw: 0.4, fh: 0.5, title: 'Self' },
        { id: 'other', fx: 0.6, fy: 0.1, fw: 0.3, fh: 0.6, title: 'Other' }
      ]
    })
    api().toggleMaximize()
    expect(api().maximized.value).toBe(true)
    // Neighbour starts at x=600; the seam overlaps by 1px (BORDER_MERGE_PX).
    expect(api().box.value.x).toBe(0)
    expect(api().box.value.w).toBe(601)
    expect(api().box.value.y).toBe(0)
    expect(api().box.value.h).toBe(800)
  })

  it('grows down the free column instead of walking through a seam-joined left neighbour', async () => {
    // Same layout as the reported bug: chat between two row-mates (1px merge
    // seam on each side), empty canvas under it. Maximize must fill that
    // column, not slide left over the neighbour.
    const { api } = await mountBox({
      item: { fx: 0.36, fy: 0.05, fw: 0.5, fh: 0.4 },
      siblings: [
        { id: 'box-1', fx: 0.36, fy: 0.05, fw: 0.5, fh: 0.4, title: 'Chat' },
        { id: 'left', fx: 0, fy: 0.05, fw: 0.361, fh: 0.475, title: 'Left' },
        { id: 'right', fx: 0.859, fy: 0.05, fw: 0.141, fh: 0.5, title: 'Right' }
      ]
    })
    api().toggleMaximize()
    const box = api().box.value
    expect(box.x).toBeCloseTo(360)
    expect(box.w).toBeCloseTo(500)
    expect(box.y).toBe(0)
    expect(box.h).toBe(800)
  })

  it('stays elevated for the whole shrink animation, then drops on settle', async () => {
    // Dropping `raised` the instant maximize is toggled off would send the box
    // behind its neighbours mid-flight, so the animation reads as a glitch.
    const { api } = await mountBox()
    api().toggleMaximize()

    // A settle fired while still maximized must not un-raise it.
    api().onSettled()
    expect(api().raised.value).toBe(true)

    api().toggleMaximize()
    expect(api().raised.value).toBe(true)
    api().onSettled()
    expect(api().raised.value).toBe(false)
  })

  it('tells sibling boxes when another canvas box is raised', async () => {
    // One mount: each mountSuspended is its own Nuxt app, so a second box
    // would not see this one's useState. Production is a single app.
    const { api, layer } = await mountBox({ id: 'group' })
    expect(api().othersRaised.value).toBe(false)

    layer().markRaised('widget', true)
    expect(api().raised.value).toBe(false)
    expect(api().othersRaised.value).toBe(true)

    layer().markRaised('widget', false)
    expect(api().othersRaised.value).toBe(false)
  })

  it('maximize wins over the reflow rect when nothing else occupies the stack', async () => {
    const { api } = await mountBox({ reflow: true, reflowRect: { x: 0, y: 0, w: 380, h: 240 } })
    api().toggleMaximize()
    expect(api().box.value).toEqual({ x: 0, y: 0, w: 1000, h: 800 })
  })

  it('blocks the drag engine while maximized', async () => {
    const { spies, api } = await mountBox()
    api().toggleMaximize()

    api().start(pointerDown(10, 10), 'drag')
    expect(api().interacting.value).toBe(false)
    expect(spies.onFocus).not.toHaveBeenCalled()
    fireMove(200, 200)
    await flushFrame()
    expect(spies.onUpdate).not.toHaveBeenCalled()
  })
})

describe('useCanvasBox — fullscreen', () => {
  it('fills the canvas even when a neighbour is in the way, then restores exactly', async () => {
    const { cfg, spies, api } = await mountBox({
      siblings: [
        { id: 'box-1', fx: 0.1, fy: 0.2, fw: 0.4, fh: 0.5, title: 'Self' },
        { id: 'other', fx: 0.6, fy: 0.1, fw: 0.3, fh: 0.6, title: 'Other' }
      ]
    })
    const stored = { ...cfg.item }

    api().toggleFullscreen()
    expect(api().fullscreen.value).toBe(true)
    expect(api().maximized.value).toBe(false)
    expect(api().box.value).toEqual({ x: 0, y: 0, w: 1000, h: 800 })
    expect(spies.onUpdate).not.toHaveBeenCalled()
    expect(cfg.item).toEqual(stored)

    api().toggleFullscreen()
    expect(api().fullscreen.value).toBe(false)
    expect(api().box.value).toEqual({ x: 100, y: 160, w: 400, h: 400 })
  })

  it('switching overlays keeps the stored fractions and stays raised', async () => {
    const { spies, api } = await mountBox()
    api().toggleMaximize()
    api().toggleFullscreen()
    expect(api().maximized.value).toBe(false)
    expect(api().fullscreen.value).toBe(true)
    expect(api().raised.value).toBe(true)
    expect(api().box.value).toEqual({ x: 0, y: 0, w: 1000, h: 800 })
    expect(spies.onUpdate).not.toHaveBeenCalled()

    api().toggleMaximize()
    expect(api().maximized.value).toBe(true)
    expect(api().fullscreen.value).toBe(false)
  })

  it('publishes which overlay the box is in, for app control', async () => {
    // The Copilot's "maximize" / "restore" must tell a maximized box from one in its
    // own fullscreen — raisedIds can't (it covers both, and the restore animation).
    const { api, layer, cfg } = await mountBox()
    api().toggleMaximize()
    await nextTick()
    expect(layer().modes.value[cfg.id]).toBe('maximized')
    api().toggleFullscreen()
    await nextTick()
    expect(layer().modes.value[cfg.id]).toBe('fullscreen')
    api().toggleFullscreen()
    await nextTick()
    expect(layer().modes.value[cfg.id]).toBeUndefined()
  })

  it('fullscreen wins over the reflow rect', async () => {
    const { api } = await mountBox({ reflow: true, reflowRect: { x: 0, y: 0, w: 380, h: 240 } })
    api().toggleFullscreen()
    expect(api().box.value).toEqual({ x: 0, y: 0, w: 1000, h: 800 })
  })

  it('stops above the floating bottom chrome (dock / window-floor toolbar)', async () => {
    const { api } = await mountBox({ chromeBottom: 80 })
    api().toggleFullscreen()
    expect(api().box.value).toEqual({ x: 0, y: 0, w: 1000, h: 720 })

    api().toggleFullscreen()
    api().toggleMaximize()
    // Alone on the canvas, maximize uses the same overlay bounds.
    expect(api().box.value).toEqual({ x: 0, y: 0, w: 1000, h: 720 })
  })
})

describe('useCanvasBox — minimize', () => {
  it('halves both axes from the visible size and commits fractions', async () => {
    const { spies, api } = await mountBox()
    api().minimize()
    // 400x400 → 200x200 on a 1000x800 canvas.
    expect(spies.onUpdate).toHaveBeenCalledWith({ fw: 0.2, fh: 0.25 })
  })

  it('floors each axis at the canvas minimum', async () => {
    const { spies, api } = await mountBox({ item: { fx: 0, fy: 0, fw: 0.2, fh: 0.15 } })
    api().minimize()
    // 200x120 halves to 100x60, both below MIN_PX → clamped up.
    expect(spies.onUpdate).toHaveBeenCalledWith({ fw: MIN_PX.w / 1000, fh: MIN_PX.h / 800 })
  })

  it('exits maximize first and shrinks from the filled cell, not the stored rect', async () => {
    // Minimizing a maximized box has to halve what the user is looking at; halving
    // the (much smaller) stored rect would look like the box jumped twice.
    const { spies, api } = await mountBox()
    api().toggleMaximize()
    api().minimize()

    expect(api().maximized.value).toBe(false)
    expect(spies.onUpdate).toHaveBeenCalledWith({ fw: 0.5, fh: 0.5 })
  })

  it('exits fullscreen first and shrinks from the FULL canvas, not the stored rect', async () => {
    const { spies, api } = await mountBox({
      siblings: [
        { id: 'box-1', fx: 0.1, fy: 0.2, fw: 0.4, fh: 0.5, title: 'Self' },
        { id: 'other', fx: 0.6, fy: 0.1, fw: 0.3, fh: 0.6, title: 'Other' }
      ]
    })
    api().toggleFullscreen()
    api().minimize()

    expect(api().fullscreen.value).toBe(false)
    expect(spies.onUpdate).toHaveBeenCalledWith({ fw: 0.5, fh: 0.5 })
  })

  it('is a no-op once the box is already at the minimum', async () => {
    const { spies, api } = await mountBox({
      item: { fx: 0, fy: 0, fw: MIN_PX.w / 1000, fh: MIN_PX.h / 800 }
    })
    expect(api().isMinimized.value).toBe(true)
    api().minimize()
    expect(spies.onUpdate).not.toHaveBeenCalled()
  })

  it('refuses when the box is read-only', async () => {
    const { spies, api } = await mountBox({ locked: true })
    api().minimize()
    expect(spies.onUpdate).not.toHaveBeenCalled()
  })

  it('refuses before the canvas has been measured', async () => {
    // Fractions ÷ 0 would commit NaN geometry and lose the box entirely.
    const { spies, api } = await mountBox({ canvasW: 0, canvasH: 0 })
    api().minimize()
    expect(spies.onUpdate).not.toHaveBeenCalled()
  })

  it('while reflowing writes only the phone height, never the canvas fractions', async () => {
    const { spies, api } = await mountBox({
      reflow: true,
      reflowRect: { x: 0, y: 0, w: 380, h: 300 }
    })
    api().minimize()

    // Halves the FLOW height (300 → 150) against flowRefHeight, so the desktop
    // layout this screen was authored with is untouched.
    expect(spies.onUpdate).toHaveBeenCalledWith({ mobileFh: 150 / flowRefHeight(800) })
    expect(spies.onUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ fw: expect.anything() }))
    expect(spies.onUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ fh: expect.anything() }))
  })

  it('while reflowing, a short viewport still uses the floored height reference', async () => {
    // flowRefHeight floors at 420: a phone in landscape is barely 350px tall, and
    // dividing by the raw height there would round-trip to the wrong size.
    const { spies, api } = await mountBox({
      canvasH: 300,
      reflow: true,
      reflowRect: { x: 0, y: 0, w: 380, h: 400 }
    })
    api().minimize()
    expect(spies.onUpdate).toHaveBeenCalledWith({ mobileFh: 200 / 420 })
  })

  it('while reflowing, only the height counts as minimized (the flow owns the width)', async () => {
    // Every box spans its row in the stack, so a full-width box at MIN_PX height
    // is as small as minimize can make it.
    const { cfg, spies, api } = await mountBox({
      reflow: true,
      reflowRect: { x: 0, y: 0, w: 380, h: MIN_PX.h }
    })
    expect(api().isMinimized.value).toBe(true)
    api().minimize()
    expect(spies.onUpdate).not.toHaveBeenCalled()

    // The same rect on the free canvas is NOT minimized — its width can still shrink.
    cfg.reflow = false
    cfg.item = { fx: 0, fy: 0, fw: 0.38, fh: MIN_PX.h / 800 }
    expect(api().isMinimized.value).toBe(false)
    api().minimize()
    expect(spies.onUpdate).toHaveBeenCalledWith({ fw: 0.19, fh: MIN_PX.h / 800 })
  })
})

describe('useCanvasBox — gesture wiring', () => {
  it('drags through the shared engine, using this box pixel rect and canvas size', async () => {
    const { spies, api } = await mountBox()
    api().start(pointerDown(10, 10), 'drag')
    expect(api().interacting.value).toBe(true)
    expect(spies.onFocus).toHaveBeenCalled()

    // Started at px (100,160); moving +100/+50 lands at 200,210 in fractions.
    fireMove(110, 60)
    await flushFrame()
    expect(spies.onUpdate).toHaveBeenCalledWith({ fx: 0.2, fy: 210 / 800 })
    // `dragging` only turns on past the first move — that is what separates a
    // travelling box from a plain header click.
    expect(api().dragging.value).toBe(true)
    expect(spies.onDragStart).toHaveBeenCalledTimes(1)

    fireUp()
    expect(api().interacting.value).toBe(false)
    expect(api().dragging.value).toBe(false)
    expect(spies.onDragEnd).toHaveBeenCalledTimes(1)
  })

  it('is read-only when locked', async () => {
    const { spies, api } = await mountBox({ locked: true })
    api().start(pointerDown(10, 10), 'drag')
    expect(api().interacting.value).toBe(false)
    fireMove(200, 200)
    await flushFrame()
    expect(spies.onUpdate).not.toHaveBeenCalled()
  })

  it('cancelGesture abandons an in-flight drag without committing (long-press takeover)', async () => {
    const { spies, api } = await mountBox()
    api().start(pointerDown(0, 0), 'drag')
    api().cancelGesture()
    expect(api().interacting.value).toBe(false)

    fireMove(300, 300)
    await flushFrame()
    fireUp()
    expect(spies.onUpdate).not.toHaveBeenCalled()
  })

  it('reports the resize cursor and the drag offset through the same surface', async () => {
    const { api } = await mountBox()
    expect(api().cursor.value).toBe('')
    expect(api().dragOffset.value).toBeNull()

    api().start(pointerDown(0, 0), 'resize', 'right')
    expect(api().interacting.value).toBe(true)
    expect(api().cursor.value).not.toBe('')
    fireUp()
  })
})
