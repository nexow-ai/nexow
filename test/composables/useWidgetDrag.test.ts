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

  describe('reaching the part of the canvas that is off screen', () => {
    // The pointer can only travel as far as the window, so on a scrollable
    // screen the reachable area WAS the viewport: everything past the fold could
    // be scrolled to and looked at, but nothing could be dragged there. The
    // canvas has to move under the gesture instead.
    //
    // This harness is a scroller: `edgeAutoScroll` scrolls while the pointer is
    // in the bottom 48px, and `toContentPoint` reports the point in content
    // coords, which is what shifts as it scrolls.
    function scrollingCanvas() {
      const state = { scrollY: 0, calls: 0 }
      return {
        state,
        opts: {
          allowYScroll: () => true,
          toContentPoint: (x: number, y: number) => ({ x, y: y + state.scrollY }),
          edgeAutoScroll: (_x: number, y: number) => {
            state.calls++
            if (y < 752) return false
            state.scrollY += 14
            return true
          }
        }
      }
    }

    it('keeps panning while the pointer rests on the edge, carrying the box with it', async () => {
      const { state, opts } = scrollingCanvas()
      const { api, spies } = await mountDrag(opts)

      api().start(pointerDown({ clientX: 0, clientY: 0 }), 'drag')
      // ONE move into the edge zone, then nothing: a held pointer fires no
      // further events, so every frame after this one is the pan loop's doing.
      fireMove(0, 790)
      await flushFrame()
      const afterFirst = state.scrollY
      await flushFrame()
      await flushFrame()

      expect(afterFirst).toBe(14)
      expect(state.scrollY).toBeGreaterThan(afterFirst)
      // And the box travelled with the canvas rather than sitting at the fold:
      // 790 + however far it has scrolled, past the 800px viewport either way.
      const fy = spies.onUpdate.mock.calls.at(-1)?.[0]?.fy
      expect(fy).toBeGreaterThan(1)
    })

    it('stops panning the moment the pointer leaves the edge', async () => {
      const { state, opts } = scrollingCanvas()
      const { api } = await mountDrag(opts)

      api().start(pointerDown({ clientX: 0, clientY: 0 }), 'drag')
      fireMove(0, 400)
      await flushFrame()
      await flushFrame()

      expect(state.scrollY).toBe(0)
    })

    it('stops panning on release, so the canvas does not run on after the drop', async () => {
      const { state, opts } = scrollingCanvas()
      const { api } = await mountDrag(opts)

      api().start(pointerDown({ clientX: 0, clientY: 0 }), 'drag')
      fireMove(0, 790)
      await flushFrame()
      fireUp()
      const atRelease = state.scrollY
      await flushFrame()
      await flushFrame()

      expect(state.scrollY).toBe(atRelease)
    })
  })

  it('moves the box by what the user SEES, not by raw mouse travel, when zoomed', async () => {
    // At 50% a 100px mouse move crosses 200px of canvas. Reading the client
    // delta straight would make a zoomed-out drag feel half-speed and a
    // zoomed-in one twice too fast.
    const { api, spies } = await mountDrag({ zoom: () => 0.5 })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'drag')
    fireMove(100, 50)
    await flushFrame()

    expect(spies.onUpdate).toHaveBeenCalledWith({ fx: 200 / 1000, fy: 100 / 800 })
  })

  it('resizes by canvas pixels too', async () => {
    const { api, spies } = await mountDrag({ zoom: () => 2, px: () => ({ x: 0, y: 0, w: 200, h: 200 }) })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'resize', 'right')
    fireMove(80, 0)
    await flushFrame()

    expect(spies.onUpdate).toHaveBeenCalledWith({ fw: 240 / 1000 })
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

  it('drags straight over a sibling — neighbours are not walls', async () => {
    // A sibling occupying the right half. The box travels into it anyway: the
    // overlap a drop creates is resolved on release (swap / make room), not by
    // refusing the move.
    const sibling = { id: 's-2', fx: 0.5, fy: 0, fw: 0.5, fh: 1 } as never
    const { api, spies } = await mountDrag({ siblings: () => [sibling] })

    api().start(pointerDown({ clientX: 0, clientY: 0 }), 'drag')
    fireMove(600, 80)
    await flushFrame()

    expect(spies.onUpdate).toHaveBeenCalledWith({ fx: 600 / 1000, fy: 80 / 800 })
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

  describe('free-canvas drop resolution', () => {
    // Distinct widget id per test group: earlier tests deliberately leave a drag
    // un-released, and their leaked window listeners clear the shared swap state.
    const freeOpts = {
      widgetId: () => 'f-a',
      px: () => ({ x: 0, y: 0, w: 200, h: 200 }),
      siblings: () => [
        { id: 'f-a', fx: 0, fy: 0, fw: 0.2, fh: 0.25 },
        { id: 'f-b', fx: 0.5, fy: 0.5, fw: 0.2, fh: 0.25 }
      ] as never,
      // Client coords are canvas content coords in this harness.
      toContentPoint: (x: number, y: number) => ({ x, y })
    }

    it('releasing the pointer over another box restores the origin and swaps', async () => {
      const onSwap = vi.fn()
      const onArrange = vi.fn()
      const { api, spies } = await mountDrag({ ...freeOpts, onSwap, onArrange })

      api().start(pointerDown({ clientX: 10, clientY: 10 }), 'drag')
      // Land the pointer inside f-b's rect (500..700 x 400..600).
      fireMove(560, 460)
      await flushFrame()
      // The box itself tracked the pointer on the way there.
      expect(spies.onUpdate).toHaveBeenLastCalledWith({ fx: 550 / 1000, fy: 450 / 800 })

      fireUp()

      // Put back where the gesture started, THEN traded — a swap has to read the
      // rects the pair had before the drag carried one of them across the screen.
      expect(spies.onUpdate).toHaveBeenLastCalledWith({ fx: 0, fy: 0 })
      expect(onSwap).toHaveBeenCalledWith('f-b')
      expect(onArrange).not.toHaveBeenCalled()
    })

    it('releasing on open canvas keeps the spot and asks the host to make room', async () => {
      const onSwap = vi.fn()
      const onArrange = vi.fn()
      const { api, spies } = await mountDrag({ ...freeOpts, widgetId: () => 'f-c', onSwap, onArrange })

      api().start(pointerDown({ clientX: 10, clientY: 10 }), 'drag')
      fireMove(310, 110) // nowhere near f-b
      await flushFrame()
      fireUp()

      expect(onSwap).not.toHaveBeenCalled()
      expect(onArrange).toHaveBeenCalledTimes(1)
      // The drop stands exactly where it was released.
      expect(spies.onUpdate).toHaveBeenLastCalledWith({ fx: 300 / 1000, fy: 100 / 800 })
    })

    it('a click that never moved settles nothing', async () => {
      const onSwap = vi.fn()
      const onArrange = vi.fn()
      const { api } = await mountDrag({ ...freeOpts, widgetId: () => 'f-d', onSwap, onArrange })

      api().start(pointerDown({ clientX: 10, clientY: 10 }), 'drag')
      fireUp()

      expect(onSwap).not.toHaveBeenCalled()
      expect(onArrange).not.toHaveBeenCalled()
    })

    it('a locked box is never offered as a swap partner', async () => {
      const onSwap = vi.fn()
      const onArrange = vi.fn()
      const { api } = await mountDrag({
        ...freeOpts,
        widgetId: () => 'f-lock',
        siblings: () => [{ id: 'f-b', fx: 0.5, fy: 0.5, fw: 0.2, fh: 0.25, locked: true }] as never,
        onSwap,
        onArrange
      })

      api().start(pointerDown({ clientX: 10, clientY: 10 }), 'drag')
      fireMove(560, 460) // squarely inside the locked box
      await flushFrame()
      fireUp()

      // It falls through to the ordinary drop instead of a swap the store'd refuse.
      expect(onSwap).not.toHaveBeenCalled()
      expect(onArrange).toHaveBeenCalledTimes(1)
    })

    it('a window keeps the release spot and neither swaps nor makes room', async () => {
      const onSwap = vi.fn()
      const onArrange = vi.fn()
      const { api, spies } = await mountDrag({
        ...freeOpts,
        widgetId: () => 'f-win',
        floating: () => true,
        onSwap,
        onArrange
      })

      api().start(pointerDown({ clientX: 10, clientY: 10 }), 'drag')
      // Released squarely inside f-b, which would otherwise be a swap.
      fireMove(560, 460)
      await flushFrame()
      fireUp()

      expect(onSwap).not.toHaveBeenCalled()
      expect(onArrange).not.toHaveBeenCalled()
      expect(spies.onUpdate).toHaveBeenLastCalledWith({ fx: 550 / 1000, fy: 450 / 800 })
    })

    it('a window is never a swap partner for a tiled drop', async () => {
      const onSwap = vi.fn()
      const onArrange = vi.fn()
      const { api } = await mountDrag({
        ...freeOpts,
        widgetId: () => 'f-tile',
        siblings: () => [{ id: 'f-b', fx: 0.5, fy: 0.5, fw: 0.2, fh: 0.25, floating: true }] as never,
        onSwap,
        onArrange
      })

      api().start(pointerDown({ clientX: 10, clientY: 10 }), 'drag')
      fireMove(560, 460)
      await flushFrame()
      fireUp()

      expect(onSwap).not.toHaveBeenCalled()
      expect(onArrange).toHaveBeenCalledTimes(1)
    })

    it('a teleport drop wins: no sibling claims it and nothing is rearranged', async () => {
      const onSwap = vi.fn()
      const onArrange = vi.fn()
      const teleport = {
        begin: vi.fn(),
        move: vi.fn(),
        hovering: () => true,
        drop: () => true,
        cancel: vi.fn()
      }
      const { api } = await mountDrag({ ...freeOpts, widgetId: () => 'f-e', onSwap, onArrange, teleport })

      api().start(pointerDown({ clientX: 10, clientY: 10 }), 'drag')
      fireMove(560, 460) // over f-b, but parked on a screen tab
      await flushFrame()
      fireUp()

      expect(onSwap).not.toHaveBeenCalled()
      expect(onArrange).not.toHaveBeenCalled()
    })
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
