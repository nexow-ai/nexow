import { describe, it, expect, vi } from 'vitest'
import { h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useWidgetDrag } from '~/composables/widgets/useWidgetDrag'

// useWidgetDrag registers onBeforeUnmount, so it must run inside a component setup.
// Mount a host that wires configurable getters + spy callbacks and exposes the API.
async function mountDrag(overrides: Partial<Parameters<typeof useWidgetDrag>[0]> = {}) {
  const spies = {
    onUpdate: vi.fn(),
    onResize: vi.fn(),
    onResizeStart: vi.fn(),
    onResizeEnd: vi.fn(),
    onFocus: vi.fn()
  }
  const blocked = vi.fn(() => false)
  let api!: ReturnType<typeof useWidgetDrag>
  const wrapper = await mountSuspended({
    setup() {
      api = useWidgetDrag({
        widgetId: () => 'w-1',
        canvasW: () => 1000,
        canvasH: () => 800,
        siblings: () => [],
        blocked,
        px: () => ({ x: 0, y: 0, w: 200, h: 200 }),
        ...spies,
        ...overrides
      })
      return () => h('div')
    }
  })
  return { wrapper, api: () => api, spies, blocked }
}

// A PointerEvent-like with the bits the composable touches.
function pointerDown(extra: Partial<PointerEvent> = {}): PointerEvent {
  return {
    button: 0,
    clientX: 0,
    clientY: 0,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...extra
  } as unknown as PointerEvent
}

function fireMove(clientX: number, clientY: number) {
  window.dispatchEvent(Object.assign(new Event('pointermove'), { clientX, clientY }))
}

function fireUp() {
  window.dispatchEvent(new Event('pointerup'))
}

// Drag/resize are rAF-throttled, so callbacks fire on the next frame rather than
// synchronously during pointermove. Await one frame to let them run.
function flushFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
}

describe('useWidgetDrag', () => {
  it('start(drag) focuses, marks interacting, and a move reports fractional coords', async () => {
    const { api, spies } = await mountDrag()
    const e = pointerDown({ clientX: 10, clientY: 10 })

    api().start(e, 'drag')

    expect(api().interacting.value).toBe(true)
    expect(spies.onFocus).toHaveBeenCalled()
    expect(spies.onResizeStart).not.toHaveBeenCalled()
    expect(e.preventDefault).toHaveBeenCalled()

    // Drag 100px right / 50px down from origin (0,0) on a 1000x800 canvas.
    fireMove(110, 60)
    await flushFrame()
    expect(spies.onUpdate).toHaveBeenCalledWith({ fx: 100 / 1000, fy: 50 / 800 })

    fireUp()
    expect(api().interacting.value).toBe(false)
  })

  it('allows dragging past the viewport when X scroll is enabled', async () => {
    const { api, spies } = await mountDrag({ allowXScroll: () => true })
    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'drag')

    fireMove(1200, 0)
    await flushFrame()
    expect(spies.onUpdate).toHaveBeenCalledWith({ fx: 1.2 })

    fireUp()
  })

  it('start(resize) fires onResizeStart and reports bottom-right geometry on move', async () => {
    const { api, spies } = await mountDrag()
    const e = pointerDown({ clientX: 0, clientY: 0 })

    api().start(e, 'resize')
    expect(spies.onResizeStart).toHaveBeenCalled()

    fireMove(30, 40)
    await flushFrame()
    expect(spies.onUpdate).toHaveBeenCalledWith({ fw: 230 / 1000, fh: 240 / 800 })

    fireUp()
    expect(spies.onResizeEnd).toHaveBeenCalled()
    expect(api().interacting.value).toBe(false)
  })

  it('right edge resize changes only width', async () => {
    const { api, spies } = await mountDrag({
      px: () => ({ x: 100, y: 50, w: 200, h: 180 })
    })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'right')
    fireMove(40, 90)
    await flushFrame()

    expect(spies.onUpdate).toHaveBeenCalledWith({ fw: 240 / 1000 })
  })

  it('left edge resize moves x and keeps the right edge fixed', async () => {
    const { api, spies } = await mountDrag({
      px: () => ({ x: 100, y: 50, w: 200, h: 180 })
    })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'left')
    fireMove(-40, 0)
    await flushFrame()

    expect(spies.onUpdate).toHaveBeenCalledWith({ fx: 60 / 1000, fw: 240 / 1000 })
  })

  it('top edge resize moves y and keeps the bottom edge fixed', async () => {
    const { api, spies } = await mountDrag({
      px: () => ({ x: 100, y: 80, w: 200, h: 180 })
    })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'top')
    fireMove(0, -30)
    await flushFrame()

    expect(spies.onUpdate).toHaveBeenCalledWith({ fy: 50 / 800, fh: 210 / 800 })
  })

  it('top-left corner resize moves both near edges and keeps bottom-right fixed', async () => {
    const { api, spies } = await mountDrag({
      px: () => ({ x: 100, y: 80, w: 200, h: 180 })
    })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'top-left')
    fireMove(-40, -30)
    await flushFrame()

    expect(spies.onUpdate).toHaveBeenCalledWith({
      fx: 60 / 1000,
      fy: 50 / 800,
      fw: 240 / 1000,
      fh: 210 / 800
    })
  })

  it('top-right corner resize changes width and moves the top edge', async () => {
    const { api, spies } = await mountDrag({
      px: () => ({ x: 100, y: 80, w: 200, h: 180 })
    })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'top-right')
    fireMove(40, -30)
    await flushFrame()

    expect(spies.onUpdate).toHaveBeenCalledWith({
      fy: 50 / 800,
      fw: 240 / 1000,
      fh: 210 / 800
    })
  })

  it('bottom-left corner resize moves the left edge and changes height', async () => {
    const { api, spies } = await mountDrag({
      px: () => ({ x: 100, y: 80, w: 200, h: 180 })
    })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'bottom-left')
    fireMove(-40, 30)
    await flushFrame()

    expect(spies.onUpdate).toHaveBeenCalledWith({
      fx: 60 / 1000,
      fw: 240 / 1000,
      fh: 210 / 800
    })
  })

  it('pushNeighbors routes a bottom-right resize through the cascade (fixed top-left)', async () => {
    const { api, spies } = await mountDrag({
      px: () => ({ x: 100, y: 50, w: 200, h: 180 }),
      pushNeighbors: () => true
    })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'bottom-right')
    fireMove(40, 30)
    await flushFrame()

    expect(spies.onResize).toHaveBeenCalledWith({ w: 240, h: 210, fromLeft: false, fromTop: false })
    expect(spies.onUpdate).not.toHaveBeenCalled()
  })

  it('pushNeighbors routes a right resize through the cascade with unchanged height', async () => {
    const { api, spies } = await mountDrag({
      px: () => ({ x: 100, y: 50, w: 200, h: 180 }),
      pushNeighbors: () => true
    })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'right')
    fireMove(40, 90)
    await flushFrame()

    expect(spies.onResize).toHaveBeenCalledWith({ w: 240, h: 180, fromLeft: false, fromTop: false })
  })

  it('pushNeighbors routes a left resize through the cascade with the right edge fixed', async () => {
    const { api, spies } = await mountDrag({
      px: () => ({ x: 100, y: 50, w: 200, h: 180 }),
      pushNeighbors: () => true
    })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'left')
    fireMove(-40, 0)
    await flushFrame()

    // Dragging left by 40 grows width to 240; fromLeft marks the right edge fixed.
    expect(spies.onResize).toHaveBeenCalledWith({ w: 240, h: 180, fromLeft: true, fromTop: false })
    expect(spies.onUpdate).not.toHaveBeenCalled()
  })

  it('pushNeighbors routes a top-left corner resize with the bottom-right fixed', async () => {
    const { api, spies } = await mountDrag({
      px: () => ({ x: 100, y: 80, w: 200, h: 180 }),
      pushNeighbors: () => true
    })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'top-left')
    fireMove(-40, -30)
    await flushFrame()

    expect(spies.onResize).toHaveBeenCalledWith({ w: 240, h: 210, fromLeft: true, fromTop: true })
  })

  it('drag onResizeEnd is not called on pointerup (only resize finishes the cascade)', async () => {
    const { api, spies } = await mountDrag()
    api().start(pointerDown(), 'drag')
    fireUp()
    expect(spies.onResizeEnd).not.toHaveBeenCalled()
  })

  it('ignores a secondary (non-left) button', async () => {
    const { api, spies } = await mountDrag()
    api().start(pointerDown({ button: 2 }), 'drag')

    expect(api().interacting.value).toBe(false)
    expect(spies.onFocus).not.toHaveBeenCalled()
    // No global listener was attached, so a move does nothing.
    fireMove(50, 50)
    expect(spies.onUpdate).not.toHaveBeenCalled()
  })

  it('does nothing when blocked (locked / maximized)', async () => {
    const { api, spies } = await mountDrag({ blocked: () => true })
    api().start(pointerDown(), 'drag')

    expect(api().interacting.value).toBe(false)
    expect(spies.onFocus).not.toHaveBeenCalled()
    fireMove(50, 50)
    expect(spies.onUpdate).not.toHaveBeenCalled()
  })

  it('does not move past a blocking sibling but can still slide along its edge', async () => {
    // A sibling occupying the right half: dragging right is blocked on x, but the
    // y move alone is still allowed (slide along the neighbour's edge).
    const sibling = { id: 's-2', fx: 0.5, fy: 0, fw: 0.5, fh: 1 } as never
    const { api, spies } = await mountDrag({ siblings: () => [sibling] })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'drag')
    // Try to move fully into the sibling (far right) and down.
    fireMove(600, 80)
    await flushFrame()

    // The x move is clamped to a 1px merged-border overlap and the y move still applies.
    expect(spies.onUpdate).toHaveBeenCalledWith({ fx: 301 / 1000, fy: 80 / 800 })
  })

  it('magnetizes a tiny edge gap into a 1px merged-border overlap', async () => {
    const sibling = { id: 's-2', fx: 0.5, fy: 0, fw: 0.2, fh: 0.5 } as never
    const { api, spies } = await mountDrag({ siblings: () => [sibling] })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'drag')
    // Raw x=298 leaves a 2px gap before the sibling at x=500, so it snaps to
    // x=301: a 1px overlap that lets the active widget border sit on top.
    fireMove(298, 0)
    await flushFrame()

    expect(spies.onUpdate).toHaveBeenCalledWith({ fx: 301 / 1000 })
  })

  describe('cancel (long-press takeover)', () => {
    it('abandons a drag without committing, and stops listening', async () => {
      const { api, spies } = await mountDrag()
      api().start(pointerDown({ clientX: 0, clientY: 0 }), 'drag')

      api().cancel()
      expect(api().interacting.value).toBe(false)

      // Anything after the takeover belongs to the menu, not the box.
      fireMove(100, 100)
      await flushFrame()
      fireUp()
      expect(spies.onUpdate).not.toHaveBeenCalled()
    })

    it('closes an in-flight resize rather than leaving the gesture open', async () => {
      const { api, spies } = await mountDrag()
      api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'bottom-right')
      expect(spies.onResizeStart).toHaveBeenCalled()

      api().cancel()
      expect(spies.onResizeEnd).toHaveBeenCalled()
      expect(api().interacting.value).toBe(false)
    })

    it('is a no-op when nothing is in progress', async () => {
      const { api, spies } = await mountDrag()
      api().cancel()
      expect(spies.onResizeEnd).not.toHaveBeenCalled()
      expect(spies.onUpdate).not.toHaveBeenCalled()
    })
  })

  describe('reflow gestures', () => {
    // Distinct widget id: earlier tests deliberately leave a drag un-released, and
    // their leaked window listeners would clear the shared swap state for 'w-1'.
    const reflowOpts = {
      widgetId: () => 'w-a',
      reflow: () => true,
      reflowRect: () => ({ x: 0, y: 0, w: 380, h: 200 }),
      reflowRects: () =>
        new Map([
          ['w-a', { x: 0, y: 0, w: 380, h: 200 }],
          ['w-b', { x: 0, y: 212, w: 380, h: 200 }]
        ]),
      toContentPoint: (x: number, y: number) => ({ x, y })
    }

    it('drag floats the box, resolves the box under the pointer, and swaps on drop', async () => {
      const onSwap = vi.fn()
      const { api, spies } = await mountDrag({ ...reflowOpts, onSwap })

      api().start(pointerDown({ clientX: 100, clientY: 20 }), 'drag')
      // Move onto the second box's flow rect.
      fireMove(100, 300)
      await flushFrame()

      expect(api().dragOffset.value).toEqual({ x: 0, y: 280 })
      // No free-canvas geometry writes while reflowing.
      expect(spies.onUpdate).not.toHaveBeenCalled()

      fireUp()
      expect(onSwap).toHaveBeenCalledWith('w-b')
      expect(api().dragOffset.value).toBeNull()
      expect(api().interacting.value).toBe(false)
    })

    it('drop over empty space (or itself) swaps nothing', async () => {
      const onSwap = vi.fn()
      const { api } = await mountDrag({ ...reflowOpts, onSwap })

      api().start(pointerDown({ clientX: 100, clientY: 20 }), 'drag')
      fireMove(100, 100) // still over w-a itself
      await flushFrame()
      fireUp()

      expect(onSwap).not.toHaveBeenCalled()
    })

    it('bottom edge resize commits the PHONE height, never the canvas fraction', async () => {
      const { api, spies } = await mountDrag(reflowOpts)

      api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'bottom')
      expect(spies.onResizeStart).toHaveBeenCalled()
      fireMove(0, 60)
      await flushFrame()

      // Flow rect h=200 + 60 = 260, over refH = max(800, 420). It lands in
      // mobileFh so the desktop layout this widget also belongs to is untouched.
      expect(spies.onUpdate).toHaveBeenCalledWith({ mobileFh: 260 / 800 })
      expect(spies.onUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ fh: expect.anything() }))
      fireUp()
      expect(spies.onResizeEnd).toHaveBeenCalled()
    })

    it('lets a box grow past the viewport on a phone (the stack scrolls)', async () => {
      // A non-scrolling screen used to cap the drag at the canvas floor, because
      // the height it wrote was the desktop one. It no longer is, so the only
      // limit is the runaway guard.
      const { api, spies } = await mountDrag({ ...reflowOpts, allowYScroll: () => false })

      api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'bottom')
      fireMove(0, 1400)
      await flushFrame()

      expect(spies.onUpdate).toHaveBeenCalledWith({ mobileFh: 1600 / 800 })
      fireUp()
    })

    it('caps a runaway phone resize so one box can never bury the rest', async () => {
      const { api, spies } = await mountDrag(reflowOpts)

      api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'bottom')
      fireMove(0, 99_999)
      await flushFrame()

      expect(spies.onUpdate).toHaveBeenCalledWith({ mobileFh: 6 })
      fireUp()
    })

    it('is read-only when the screen is locked — the phone gets the desktop lock', async () => {
      const onSwap = vi.fn()
      const { api, spies, blocked } = await mountDrag({ ...reflowOpts, onSwap })
      blocked.mockReturnValue(true)

      api().start(pointerDown({ clientX: 100, clientY: 20 }), 'drag')
      expect(api().interacting.value).toBe(false)
      fireMove(100, 300)
      await flushFrame()
      fireUp()
      expect(onSwap).not.toHaveBeenCalled()

      api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'bottom')
      fireMove(0, 60)
      await flushFrame()
      expect(spies.onResizeStart).not.toHaveBeenCalled()
      expect(spies.onUpdate).not.toHaveBeenCalled()
    })

    it('refuses every resize edge except bottom while reflowing', async () => {
      const { api, spies } = await mountDrag(reflowOpts)

      api().start(pointerDown(), 'resize', 'right')
      expect(api().interacting.value).toBe(false)
      expect(spies.onResizeStart).not.toHaveBeenCalled()
    })
  })
})
