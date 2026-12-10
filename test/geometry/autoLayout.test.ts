// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  dockTiles,
  TILE_GAP_PX,
  autoLayout,
  freeRegion,
  readingOrder,
  zoomFrame,
  LAYOUT_STYLES,
  type LayoutBox,
  type LayoutStyle,
  type PlacedBox
} from '~/utils/dashboard/autoLayout'
import { BORDER_MERGE_PX, MIN_PX, TILE_PX, type Bounds } from '~/utils/dashboard/layout'

const B: Bounds = { w: 1440, h: 800 }

/** n boxes stacked in a sloppy diagonal — the "pile of cards" the tool tidies. */
function pile(n: number, size = { fw: 0.3, fh: 0.3 }): LayoutBox[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `w${i}`,
    fx: 0.02 + i * 0.05,
    fy: 0.02 + i * 0.04,
    fw: size.fw,
    fh: size.fh
  }))
}

/** Coverage + overlap checks in pixels, tolerating the 1px merge seam. */
function px(p: PlacedBox) {
  return { x: p.fx * B.w, y: p.fy * B.h, w: p.fw * B.w, h: p.fh * B.h }
}

function overlapArea(a: PlacedBox, b: PlacedBox): number {
  const ra = px(a)
  const rb = px(b)
  const ox = Math.min(ra.x + ra.w, rb.x + rb.w) - Math.max(ra.x, rb.x)
  const oy = Math.min(ra.y + ra.h, rb.y + rb.h) - Math.max(ra.y, rb.y)
  return ox > 0 && oy > 0 ? ox * oy : 0
}

/** Every pair may only share the intentional border-merge seam, never area. */
function expectNoRealOverlap(placed: PlacedBox[]) {
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = px(placed[i]!)
      const b = px(placed[j]!)
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
      // A genuine overlap needs BOTH axes to overlap by more than the seam.
      const real = ox > BORDER_MERGE_PX + 0.5 && oy > BORDER_MERGE_PX + 0.5
      expect(real, `${placed[i]!.id} overlaps ${placed[j]!.id}`).toBe(false)
    }
  }
}

/** Sum of areas ≈ region area proves a gapless, full-bleed tiling. */
function expectCovers(placed: PlacedBox[], region = { fw: 1, fh: 1 }) {
  const area = placed.reduce((s, p) => s + p.fw * p.fh, 0)
  const seams = placed.reduce((s, p) => s + overlapAreaWithAll(p, placed), 0) / 2
  expect(area - seams).toBeCloseTo(region.fw * region.fh, 2)
}

function overlapAreaWithAll(p: PlacedBox, all: PlacedBox[]): number {
  return all.reduce((s, o) => (o === p ? s : s + overlapArea(p, o)) , 0) / (B.w * B.h)
}

function expectInBounds(placed: PlacedBox[]) {
  for (const p of placed) {
    expect(p.fx).toBeGreaterThanOrEqual(-1e-9)
    expect(p.fy).toBeGreaterThanOrEqual(-1e-9)
    expect(p.fx + p.fw).toBeLessThanOrEqual(1 + 1e-6)
    expect(p.fy + p.fh).toBeLessThanOrEqual(1 + 1e-6)
    expect(p.fw).toBeGreaterThan(0)
    expect(p.fh).toBeGreaterThan(0)
  }
}

describe('readingOrder', () => {
  it('reads left→right within a row band, then top→bottom', () => {
    const boxes: LayoutBox[] = [
      { id: 'br', fx: 0.6, fy: 0.6, fw: 0.3, fh: 0.3 },
      { id: 'tr', fx: 0.6, fy: 0.02, fw: 0.3, fh: 0.3 },
      // Same band as `tr` (both round to fy/0.1 === 0) but further left.
      { id: 'tl', fx: 0.02, fy: 0.04, fw: 0.3, fh: 0.3 }
    ]
    expect(readingOrder(boxes).map((b) => b.id)).toEqual(['tl', 'tr', 'br'])
  })

  it('sinks hidden boxes to the end so they never split the arrangement', () => {
    const boxes: LayoutBox[] = [
      { id: 'ghost', fx: 0, fy: 0, fw: 0.3, fh: 0.3, hidden: true },
      { id: 'a', fx: 0.4, fy: 0.5, fw: 0.3, fh: 0.3 }
    ]
    expect(readingOrder(boxes).map((b) => b.id)).toEqual(['a', 'ghost'])
  })
})

describe('freeRegion', () => {
  it('is the whole canvas with no obstacles', () => {
    expect(freeRegion([])).toEqual({ fx: 0, fy: 0, fw: 1, fh: 1 })
  })

  it('returns the largest empty rectangle beside a single obstacle', () => {
    // A 30%-wide column pinned left leaves a 70% column free.
    const r = freeRegion([{ fx: 0, fy: 0, fw: 0.3, fh: 1 }])
    expect(r.fx).toBeCloseTo(0.3)
    expect(r.fw).toBeCloseTo(0.7)
    expect(r.fh).toBeCloseTo(1)
  })

  it('never overlaps any obstacle', () => {
    const obstacles = [
      { fx: 0, fy: 0, fw: 0.25, fh: 0.5 },
      { fx: 0.7, fy: 0.4, fw: 0.3, fh: 0.6 }
    ]
    const r = freeRegion(obstacles)
    for (const o of obstacles) {
      const ox = Math.min(r.fx + r.fw, o.fx + o.fw) - Math.max(r.fx, o.fx)
      const oy = Math.min(r.fy + r.fh, o.fy + o.fh) - Math.max(r.fy, o.fy)
      expect(ox > 1e-4 && oy > 1e-4).toBe(false)
    }
    expect(r.fw * r.fh).toBeGreaterThan(0.3)
  })
})

describe('autoLayout', () => {
  it('returns nothing to do for an empty or single-box screen', () => {
    expect(autoLayout([], B)).toEqual([])
    expect(autoLayout(pile(3), { w: 0, h: 0 })).toEqual([])
  })

  it.each(LAYOUT_STYLES.map((l) => l.style))(
    '%s fills the canvas edge to edge with no gaps or overlaps',
    (style: LayoutStyle) => {
      for (const n of [2, 3, 5, 8, 13]) {
        const placed = autoLayout(pile(n), B, style)
        expect(placed).toHaveLength(n)
        expectInBounds(placed)
        expectNoRealOverlap(placed)
        expectCovers(placed)
      }
    }
  )

  it('keeps reading order: the first box in reading order lands top-left', () => {
    const boxes: LayoutBox[] = [
      { id: 'last', fx: 0.55, fy: 0.6, fw: 0.4, fh: 0.35 },
      { id: 'first', fx: 0.02, fy: 0.02, fw: 0.4, fh: 0.35 },
      { id: 'mid', fx: 0.5, fy: 0.05, fw: 0.4, fh: 0.35 }
    ]
    const placed = autoLayout(boxes, B, 'auto')
    const first = placed.find((p) => p.id === 'first')!
    expect(first.fx).toBeCloseTo(0, 3)
    expect(first.fy).toBeCloseTo(0, 3)
  })

  it('auto keeps relative sizing — a wider box stays wider than its row-mate', () => {
    // Two tall boxes: their combined aspect asks for a single row, so both land
    // side by side and the width split is the thing under test.
    const boxes: LayoutBox[] = [
      { id: 'wide', fx: 0.02, fy: 0.05, fw: 0.35, fh: 0.7 },
      { id: 'narrow', fx: 0.6, fy: 0.05, fw: 0.15, fh: 0.7 }
    ]
    const placed = autoLayout(boxes, B, 'auto')
    const wide = placed.find((p) => p.id === 'wide')!
    const narrow = placed.find((p) => p.id === 'narrow')!
    expect(wide.fy).toBeCloseTo(narrow.fy, 3)
    expect(wide.fw).toBeGreaterThan(narrow.fw)
  })

  it('never returns a box below the widget minimum', () => {
    const placed = autoLayout(pile(6), B, 'auto')
    for (const p of placed) {
      expect(p.fw * B.w).toBeGreaterThanOrEqual(MIN_PX.w - 1)
      expect(p.fh * B.h).toBeGreaterThanOrEqual(MIN_PX.h - 1)
    }
  })

  it('merges interior seams so adjacent borders read as one line', () => {
    const placed = autoLayout(pile(2, { fw: 0.3, fh: 0.6 }), B, 'columns')
    const [a, b] = [...placed].sort((p, q) => p.fx - q.fx)
    // The right-hand box starts one merge pixel INSIDE its neighbour.
    const seam = (a!.fx + a!.fw - b!.fx) * B.w
    expect(seam).toBeCloseTo(BORDER_MERGE_PX, 1)
  })

  it('leaves locked boxes untouched and packs the rest around them', () => {
    const boxes: LayoutBox[] = [
      { id: 'pinned', fx: 0, fy: 0, fw: 0.25, fh: 1, locked: true },
      ...pile(4)
    ]
    const placed = autoLayout(boxes, B, 'auto')
    expect(placed.map((p) => p.id)).not.toContain('pinned')
    expect(placed).toHaveLength(4)
    // Everything sits inside the free column to the right of the pinned box
    // (minus the merge seam, which deliberately touches its border).
    for (const p of placed) {
      expect(p.fx).toBeGreaterThanOrEqual(0.25 - BORDER_MERGE_PX / B.w - 1e-6)
    }
    expectNoRealOverlap(placed)
  })

  it('returns nothing when every box is locked', () => {
    const boxes = pile(3).map((b) => ({ ...b, locked: true }))
    expect(autoLayout(boxes, B, 'auto')).toEqual([])
  })

  it('focus gives the biggest box the hero slot', () => {
    const boxes: LayoutBox[] = [
      { id: 'small1', fx: 0.02, fy: 0.02, fw: 0.2, fh: 0.2 },
      { id: 'hero', fx: 0.3, fy: 0.05, fw: 0.5, fh: 0.5 },
      { id: 'small2', fx: 0.05, fy: 0.6, fw: 0.2, fh: 0.2 }
    ]
    const placed = autoLayout(boxes, B, 'focus')
    const hero = placed.find((p) => p.id === 'hero')!
    expect(hero.fx).toBeCloseTo(0, 3)
    expect(hero.fy).toBeCloseTo(0, 3)
    expect(hero.fh).toBeCloseTo(1, 2)
    expect(hero.fw).toBeGreaterThan(0.5)
    for (const other of placed.filter((p) => p.id !== 'hero')) {
      expect(other.fw).toBeLessThan(hero.fw)
    }
  })

  it('rows and columns produce full-width / full-height strips', () => {
    const rows = autoLayout(pile(3), B, 'rows')
    for (const r of rows) expect(r.fw).toBeCloseTo(1, 3)
    const cols = autoLayout(pile(3), B, 'columns')
    for (const c of cols) expect(c.fh).toBeCloseTo(1, 3)
  })

  it('grid keeps every tile the same size on a full rectangle of boxes', () => {
    const placed = autoLayout(pile(4), B, 'grid')
    const widths = placed.map((p) => Math.round(p.fw * B.w))
    const heights = placed.map((p) => Math.round(p.fh * B.h))
    // 4 boxes on a landscape canvas → 2×2, all tiles equal (bar the merge seam).
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(BORDER_MERGE_PX + 1)
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(BORDER_MERGE_PX + 1)
  })

  it('is idempotent: re-running a style does not drift the layout', () => {
    const first = autoLayout(pile(5), B, 'auto')
    const again = autoLayout(
      first.map((p) => ({ id: p.id, fx: p.fx, fy: p.fy, fw: p.fw, fh: p.fh })),
      B,
      'auto'
    )
    const byId = new Map(again.map((p) => [p.id, p]))
    for (const p of first) {
      const q = byId.get(p.id)!
      expect(q.fx).toBeCloseTo(p.fx, 2)
      expect(q.fy).toBeCloseTo(p.fy, 2)
      expect(q.fw).toBeCloseTo(p.fw, 2)
      expect(q.fh).toBeCloseTo(p.fh, 2)
    }
  })

  it('handles a portrait canvas without leaving the bounds', () => {
    const portrait: Bounds = { w: 520, h: 1000 }
    for (const style of LAYOUT_STYLES.map((l) => l.style)) {
      const placed = autoLayout(pile(6), portrait, style)
      expect(placed).toHaveLength(6)
      expectInBounds(placed)
    }
  })
})

// Canvas zoom is a view transform: fractions stay relative to the UNZOOMED viewport,
// so the canvas the user sees at zoom z runs from 0 to 1/z on each axis. "Arrange"
// must meet those four corners — at 50% the 100% frame was the top-left quarter of
// the screen, at 200% it ran off the bottom-right.
describe('autoLayout — canvas zoom', () => {
  function extent(placed: PlacedBox[]) {
    return {
      left: Math.min(...placed.map((p) => p.fx)),
      top: Math.min(...placed.map((p) => p.fy)),
      right: Math.max(...placed.map((p) => p.fx + p.fw)),
      bottom: Math.max(...placed.map((p) => p.fy + p.fh))
    }
  }

  it('zoomFrame is the unzoomed canvas at 100% and scales by 1/zoom', () => {
    expect(zoomFrame(1)).toEqual({ fx: 0, fy: 0, fw: 1, fh: 1 })
    expect(zoomFrame(0.5)).toEqual({ fx: 0, fy: 0, fw: 2, fh: 2 })
    expect(zoomFrame(2)).toEqual({ fx: 0, fy: 0, fw: 0.5, fh: 0.5 })
    // Garbage reads as 100% rather than a zero or infinite frame.
    expect(zoomFrame(0)).toEqual({ fx: 0, fy: 0, fw: 1, fh: 1 })
    expect(zoomFrame(Number.NaN)).toEqual({ fx: 0, fy: 0, fw: 1, fh: 1 })
  })

  for (const zoom of [0.5, 0.7, 1.5, 2]) {
    for (const { style } of LAYOUT_STYLES) {
      it(`${style} at ${zoom * 100}% fills the zoomed canvas corner to corner`, () => {
        const placed = autoLayout(pile(5), B, style, zoomFrame(zoom))
        expect(placed).toHaveLength(5)
        const e = extent(placed)
        const tol = 2 / Math.min(B.w, B.h)
        expect(e.left).toBeCloseTo(0, 6)
        expect(e.top).toBeCloseTo(0, 6)
        expect(Math.abs(e.right - 1 / zoom)).toBeLessThan(tol)
        expect(Math.abs(e.bottom - 1 / zoom)).toBeLessThan(tol)
        expectNoRealOverlap(placed)
        // Gapless over the whole zoomed frame, not just its 100% corner.
        expectCovers(placed, { fw: 1 / zoom, fh: 1 / zoom })
      })
    }
  }

  it('packs around a locked box inside the zoomed frame, ignoring one outside it', () => {
    const boxes: LayoutBox[] = [
      ...pile(3),
      // Inside the 50% frame (0..2): reserves its space.
      { id: 'pinned', fx: 1.5, fy: 0, fw: 0.5, fh: 2, locked: true },
      // Past it: off screen at this zoom, it takes nothing from the frame.
      { id: 'far', fx: 3, fy: 3, fw: 0.5, fh: 0.5, locked: true }
    ]
    const placed = autoLayout(boxes, B, 'auto', zoomFrame(0.5))
    expect(placed.map((p) => p.id).sort()).toEqual(['w0', 'w1', 'w2'])
    const e = extent(placed)
    expect(Math.abs(e.right - 1.5)).toBeLessThan(2 / B.w)
    expect(Math.abs(e.bottom - 2)).toBeLessThan(2 / B.h)
  })

  it('freeRegion searches the frame it is given', () => {
    expect(freeRegion([], zoomFrame(0.5))).toEqual({ fx: 0, fy: 0, fw: 2, fh: 2 })
    expect(freeRegion([{ fx: 0, fy: 0, fw: 1, fh: 2 }], zoomFrame(0.5))).toEqual({ fx: 1, fy: 0, fw: 1, fh: 2 })
  })
})

describe('dockTiles', () => {
  const b: Bounds = { w: 1000, h: 800 }
  const tile = (id: string, fx: number, fy: number) => ({ id, fx, fy, fw: 0.05, fh: 0.05 })

  it('lines tiles up along the top in reading order, each a TILE_PX square', () => {
    const { placed } = dockTiles([tile('b', 0.6, 0.5), tile('a', 0.1, 0.2)], b)
    expect(placed.map((p) => p.id)).toEqual(['a', 'b'])
    expect(placed[0]).toMatchObject({ fx: 0, fy: 0, fw: TILE_PX / b.w, fh: TILE_PX / b.h })
    expect(placed[1]!.fx).toBeCloseTo((TILE_PX + TILE_GAP_PX) / b.w)
    expect(placed[1]!.fy).toBe(0)
  })

  it('leaves the frame below the dock to the widgets', () => {
    const { rest } = dockTiles([tile('a', 0, 0)], b)
    const used = (TILE_PX + TILE_GAP_PX) / b.h
    expect(rest.fy).toBeCloseTo(used)
    expect(rest.fh).toBeCloseTo(1 - used)
    expect(rest.fw).toBe(1)
  })

  it('wraps onto a new row when the frame is full', () => {
    const perRow = Math.floor((b.w + TILE_GAP_PX) / (TILE_PX + TILE_GAP_PX))
    const tiles = Array.from({ length: perRow + 1 }, (_, i) => tile(`t${i}`, i * 0.001, 0))
    const { placed } = dockTiles(tiles, b)
    expect(placed[perRow]).toMatchObject({ fx: 0 })
    expect(placed[perRow]!.fy).toBeCloseTo((TILE_PX + TILE_GAP_PX) / b.h)
  })

  it('docks inside an offset frame', () => {
    const frame = { fx: 0.5, fy: 0.25, fw: 0.5, fh: 0.75 }
    const { placed, rest } = dockTiles([tile('a', 0, 0)], b, frame)
    expect(placed[0]).toMatchObject({ fx: 0.5, fy: 0.25 })
    expect(rest.fx).toBe(0.5)
  })

  it('gives the widgets the whole frame back when the dock would fill it', () => {
    const tiny: Bounds = { w: 200, h: 150 }
    const tiles = Array.from({ length: 6 }, (_, i) => tile(`t${i}`, i * 0.01, 0))
    expect(dockTiles(tiles, tiny).rest).toEqual({ fx: 0, fy: 0, fw: 1, fh: 1 })
  })
})
