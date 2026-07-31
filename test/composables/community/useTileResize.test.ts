// @vitest-environment happy-dom
//
// useTileResize: the sizing state machine behind every span-grid tile grip
// (Explore mosaic + moodboards).
//
// The source's header calls out WHY there are three input paths: a grip on the
// last column or last visible row sits against the window edge, so the half-track
// of pointer travel needed to GROW it does not exist. Two mechanisms answer that
// and both are load-bearing — the drag inverts its axis at an edge so pulling
// inward grows the tile, and tap/keyboard reach every size from anywhere. These
// tests pin the inversion, the snap thresholds, the preview-vs-committed split
// (`spanFor` is what the host renders), and the "don't persist a no-op" rule that
// keeps a plain tap-and-release from writing to storage.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useTileResize } from '~/composables/community/useTileResize'
import type { TileSpan } from '~/utils/community/tileSpan'

function setRect(el: HTMLElement, box: { left: number, top: number, width: number, height: number }): void {
  const rect = {
    x: box.left,
    y: box.top,
    left: box.left,
    top: box.top,
    width: box.width,
    height: box.height,
    right: box.left + box.width,
    bottom: box.top + box.height,
    toJSON: () => ({})
  } as DOMRect
  el.getBoundingClientRect = () => rect
}

interface Fixture {
  grip: HTMLElement
  tile: HTMLElement
  grid: HTMLElement
  scroller: HTMLElement
}

/**
 * A 300×300 grid with one 100×100 tile at (0,0) — clear of both edges — plus a
 * scroller ancestor. `tile` / `grid` / `scroller` boxes are overridden per test
 * to move the tile against an edge.
 */
function mount(): Fixture {
  document.body.innerHTML = ''
  const scroller = document.createElement('div')
  scroller.setAttribute('data-explore-scroller', '')
  const grid = document.createElement('div')
  const tile = document.createElement('div')
  tile.setAttribute('data-tile', '')
  const grip = document.createElement('button')
  tile.appendChild(grip)
  grid.appendChild(tile)
  scroller.appendChild(grid)
  document.body.appendChild(scroller)

  setRect(scroller, { left: 0, top: 0, width: 300, height: 300 })
  setRect(grid, { left: 0, top: 0, width: 300, height: 300 })
  setRect(tile, { left: 0, top: 0, width: 100, height: 100 })
  return { grip, tile, grid, scroller }
}

let committed: Record<string, TileSpan>
const commit = vi.fn((id: string, span: TileSpan) => { committed[id] = span })

function build(over: { max?: number, gapPx?: number } = {}) {
  return useTileResize({
    spanOf: (id: string) => committed[id] ?? { x: 1, y: 1 },
    commit,
    tileSelector: '[data-tile]',
    gapPx: over.gapPx ?? 2,
    ...(over.max !== undefined ? { max: over.max } : {})
  })
}

describe('useTileResize', () => {
  beforeEach(() => {
    committed = {}
    commit.mockClear()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders the preview for the tile being resized and the committed span for the rest', () => {
    const { grip } = mount()
    committed.b = { x: 3, y: 2 }
    const api = build()

    api.start('a', grip)
    expect(api.spanFor('a')).toEqual({ x: 1, y: 1 })
    expect(api.spanFor('b')).toEqual({ x: 3, y: 2 })

    api.move({ dx: 120, dy: 0 })
    expect(api.spanFor('a')).toEqual({ x: 2, y: 1 })
    // Other tiles keep rendering their committed size mid-drag.
    expect(api.spanFor('b')).toEqual({ x: 3, y: 2 })
  })

  it('snaps at the half-track, so small drags do not flip the size', () => {
    const { grip } = mount()
    const api = build()
    api.start('a', grip)

    // A 1×1 tile grows at 1.5 tracks: unit 100 + gap 2 → the switch sits at +51px.
    api.move({ dx: 40, dy: 0 })
    expect(api.resizing.value?.preview).toEqual({ x: 1, y: 1 })

    api.move({ dx: 60, dy: 0 })
    expect(api.resizing.value?.preview).toEqual({ x: 2, y: 1 })
  })

  it('inverts the drag axis at the grid edge, so pulling INWARD grows the tile', () => {
    const fx = mount()
    // Tile flush with the grid's right edge and the scroller's bottom edge —
    // exactly the case where outward pointer travel does not exist.
    setRect(fx.tile, { left: 200, top: 200, width: 100, height: 100 })
    const api = build()

    api.start('a', fx.grip)
    // Dragging left/up (negative deltas) is what the user can actually do there.
    api.move({ dx: -120, dy: -120 })
    expect(api.resizing.value?.preview).toEqual({ x: 2, y: 2 })

    // …and the outward direction shrinks instead of growing past the edge.
    api.move({ dx: 120, dy: 120 })
    expect(api.resizing.value?.preview).toEqual({ x: 1, y: 1 })
  })

  it('measures the bottom edge against the scroller, not the (taller) grid', () => {
    const fx = mount()
    // The grid is long enough to scroll; the tile is at the bottom of the VIEWPORT.
    setRect(fx.grid, { left: 0, top: 0, width: 300, height: 900 })
    setRect(fx.tile, { left: 0, top: 200, width: 100, height: 100 })
    const api = build()

    api.start('a', fx.grip)
    api.move({ dx: 0, dy: -120 })
    // Bottom axis inverted (scroller bottom = 300), right axis not (grid right = 300
    // but the tile ends at 100).
    expect(api.resizing.value?.preview).toEqual({ x: 1, y: 2 })
  })

  it('falls back to the grid box when there is no scroller ancestor', () => {
    const fx = mount()
    fx.scroller.removeAttribute('data-explore-scroller')
    setRect(fx.tile, { left: 0, top: 200, width: 100, height: 100 })
    const api = build()

    api.start('a', fx.grip)
    api.move({ dx: 0, dy: -120 })
    expect(api.resizing.value?.preview).toEqual({ x: 1, y: 2 })
  })

  it('commits on end and pulses justResized for 500ms', () => {
    const { grip } = mount()
    const api = build()

    api.start('a', grip)
    api.move({ dx: 120, dy: 120 })
    api.end('a', true)

    expect(commit).toHaveBeenCalledWith('a', { x: 2, y: 2 })
    expect(api.resizing.value).toBeNull()
    expect(api.justResized.value).toBe('a')

    vi.advanceTimersByTime(499)
    expect(api.justResized.value).toBe('a')
    vi.advanceTimersByTime(1)
    expect(api.justResized.value).toBeNull()
  })

  it('discards the preview when the drag is cancelled', () => {
    const { grip } = mount()
    const api = build()

    api.start('a', grip)
    api.move({ dx: 120, dy: 120 })
    api.end('a', false)

    expect(api.resizing.value).toBeNull()
    expect(api.spanFor('a')).toEqual({ x: 1, y: 1 })
    expect(commit).not.toHaveBeenCalled()
  })

  it('never persists a no-op — a tap-and-release must not write storage', () => {
    const { grip } = mount()
    const api = build()

    api.start('a', grip)
    api.end('a', true)

    expect(commit).not.toHaveBeenCalled()
    expect(api.justResized.value).toBeNull()
  })

  it('cycles small → medium → large → small on tap, from any size', () => {
    const api = build()

    api.cycle('a')
    expect(committed.a).toEqual({ x: 2, y: 2 })
    api.cycle('a')
    expect(committed.a).toEqual({ x: 3, y: 3 })
    // …and back round, so maximum and minimum are always two taps apart.
    api.cycle('a')
    expect(committed.a).toEqual({ x: 1, y: 1 })
  })

  it('cycle abandons any live preview, so a tap after a drag is not double-counted', () => {
    const { grip } = mount()
    const api = build()

    api.start('a', grip)
    api.move({ dx: 120, dy: 0 })
    api.cycle('a')

    expect(api.resizing.value).toBeNull()
    expect(committed.a).toEqual({ x: 2, y: 2 })
  })

  it('steps one axis at a time on the keyboard and clamps at both ends', () => {
    const api = build()

    api.step('a', { dx: 1, dy: 0 })
    expect(committed.a).toEqual({ x: 2, y: 1 })

    api.step('a', { dx: 0, dy: 1 })
    expect(committed.a).toEqual({ x: 2, y: 2 })

    commit.mockClear()
    committed.a = { x: 1, y: 1 }
    // Already at the floor: nothing to persist.
    api.step('a', { dx: -1, dy: -1 })
    expect(commit).not.toHaveBeenCalled()
  })

  it('honours a custom max on every path', () => {
    const { grip } = mount()
    const api = build({ max: 2 })

    api.start('a', grip)
    api.move({ dx: 500, dy: 500 })
    expect(api.resizing.value?.preview).toEqual({ x: 2, y: 2 })

    api.end('a', true)
    api.cycle('a')
    expect(committed.a).toEqual({ x: 1, y: 1 })

    api.step('a', { dx: 5, dy: 5 })
    expect(committed.a).toEqual({ x: 2, y: 2 })
  })

  it('ignores a grip that is not inside a tile, and a move with no drag in flight', () => {
    mount()
    const orphan = document.createElement('button')
    document.body.appendChild(orphan)
    const api = build()

    api.start('a', orphan)
    expect(api.resizing.value).toBeNull()

    api.move({ dx: 200, dy: 200 })
    expect(api.resizing.value).toBeNull()

    // end() with nothing in flight must not commit either.
    api.end('a', true)
    expect(commit).not.toHaveBeenCalled()
  })

  it('dispose cancels a pending pulse so a torn-down grid never writes back', () => {
    const api = build()

    api.cycle('a')
    expect(api.justResized.value).toBe('a')

    api.dispose()
    vi.advanceTimersByTime(1000)
    // The timer was cleared, so the flag is frozen rather than reset by a
    // callback firing into a disposed component.
    expect(api.justResized.value).toBe('a')
  })

  it('accounts for the gap when measuring a multi-track tile', () => {
    const fx = mount()
    committed.a = { x: 2, y: 1 }
    // A 2-track tile is 2 units + 1 gap wide: 202px for a 100px unit.
    setRect(fx.tile, { left: 0, top: 0, width: 202, height: 100 })
    const api = build()

    api.start('a', fx.grip)
    // +102px is exactly one more track, not "a bit more than half of 202".
    api.move({ dx: 102, dy: 0 })
    expect(api.resizing.value?.preview).toEqual({ x: 3, y: 1 })
  })
})
