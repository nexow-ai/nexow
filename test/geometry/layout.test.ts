// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  cascadeResize,
  cascadeResizeEdge,
  computeFlowLayout,
  contentExtents,
  dropGeometry,
  findFreeSlot,
  flowRefHeight,
  makeRoom,
  nearestFreeRect,
  nextSlotGeometry,
  adjacentSlotGeometry,
  freeSlotGeometry,
  grownSlotGeometry,
  orderFlowItems,
  presetAspect,
  presetSlotGeometry,
  shouldReflow,
  fillGaps,
  overlapEps,
  rectsOverlap,
  availableSpaceRect,
  BORDER_MERGE_PX,
  resizeScreenBounds,
  tileMembers,
  toPxRects,
  newWidgetPx,
  heroGeometry,
  DEFAULT_PX,
  MIN_PX,
  TILE_PX,
  type FlowItem,
  type PxRect
} from '~/utils/dashboard/layout'

describe('tileMembers', () => {
  it('returns [] for non-positive counts', () => {
    expect(tileMembers(0)).toEqual([])
    expect(tileMembers(-2)).toEqual([])
  })

  it('lays out a proportional grid of content-relative fractions', () => {
    // 4 → 2×2 grid of quarter tiles.
    const four = tileMembers(4)
    expect(four).toHaveLength(4)
    for (const t of four) {
      expect(t.fw).toBeCloseTo(0.5)
      expect(t.fh).toBeCloseTo(0.5)
      expect(t.fx + t.fw).toBeLessThanOrEqual(1.0001)
      expect(t.fy + t.fh).toBeLessThanOrEqual(1.0001)
    }
    // Distinct cells (no two tiles share a top-left corner).
    expect(new Set(four.map((t) => `${t.fx},${t.fy}`)).size).toBe(4)
  })

  it('a single member fills the whole content area', () => {
    expect(tileMembers(1)).toEqual([{ fx: 0, fy: 0, fw: 1, fh: 1 }])
  })
})

describe('contentExtents', () => {
  const viewport = { w: 1000, h: 800 }

  it('returns the viewport when scroll is disabled', () => {
    expect(contentExtents([{ fx: 0.5, fy: 0, fw: 0.8, fh: 0.5 }], viewport, {})).toEqual(viewport)
  })

  it('grows width when X scroll is enabled and a widget extends past the viewport', () => {
    expect(
      contentExtents([{ fx: 0.5, fy: 0, fw: 0.8, fh: 0.5 }], viewport, { allowX: true })
    ).toEqual({ w: 1300, h: 800 })
  })

  it('grows height when Y scroll is enabled and a widget extends past the viewport', () => {
    const out = contentExtents([{ fx: 0, fy: 0.6, fw: 0.5, fh: 0.7 }], viewport, { allowY: true })
    expect(out.w).toBe(1000)
    expect(out.h).toBeCloseTo(1040)
  })
})

describe('resizeScreenBounds', () => {
  it('expands only the enabled scroll axes for cascade resize', () => {
    const viewport = { w: 1000, h: 800 }
    expect(resizeScreenBounds(viewport, {})).toEqual(viewport)
    expect(resizeScreenBounds(viewport, { allowX: true }).w).toBeGreaterThan(1000)
    expect(resizeScreenBounds(viewport, { allowY: true }).h).toBeGreaterThan(800)
    expect(resizeScreenBounds(viewport, { allowX: true }).h).toBe(800)
  })
})

describe('availableSpaceRect', () => {
  const canvas = { w: 1000, h: 800 }

  it('fills the canvas when nothing else is in the way', () => {
    expect(availableSpaceRect({ x: 100, y: 160, w: 400, h: 400 }, [], canvas))
      .toEqual({ x: 0, y: 0, w: 1000, h: 800 })
  })

  it('grows until it touches a neighbour on the same row, overlapping the seam', () => {
    const self = { x: 40, y: 40, w: 200, h: 200 }
    const neighbor = { x: 400, y: 20, w: 200, h: 240 }
    const out = availableSpaceRect(self, [neighbor], canvas)
    expect(out.x).toBe(0)
    expect(out.w).toBe(400 + BORDER_MERGE_PX)
    expect(out.y).toBe(0)
    expect(out.h).toBe(800)
  })

  it('stops at a neighbour below in the same column', () => {
    const self = { x: 40, y: 40, w: 200, h: 120 }
    const below = { x: 20, y: 400, w: 240, h: 160 }
    const out = availableSpaceRect(self, [below], canvas)
    expect(out.x).toBe(0)
    expect(out.w).toBe(1000)
    expect(out.y).toBe(0)
    expect(out.h).toBe(400 + BORDER_MERGE_PX)
  })

  it('fills the empty cell boxed in by four neighbours', () => {
    const self = { x: 220, y: 180, w: 80, h: 80 }
    const others = [
      { x: 0, y: 160, w: 200, h: 200 },
      { x: 400, y: 160, w: 200, h: 200 },
      { x: 200, y: 0, w: 200, h: 140 },
      { x: 200, y: 400, w: 200, h: 140 }
    ]
    const out = availableSpaceRect(self, others, canvas)
    expect(out.x).toBe(200 - BORDER_MERGE_PX)
    expect(out.y).toBe(140 - BORDER_MERGE_PX)
    expect(out.x + out.w).toBe(400 + BORDER_MERGE_PX)
    expect(out.y + out.h).toBe(400 + BORDER_MERGE_PX)
  })

  it('never shrinks below the current rect', () => {
    const self = { x: 100, y: 100, w: 400, h: 400 }
    const inside = { x: 120, y: 120, w: 40, h: 40 }
    const out = availableSpaceRect(self, [inside], canvas)
    expect(out.x).toBeLessThanOrEqual(self.x)
    expect(out.y).toBeLessThanOrEqual(self.y)
    expect(out.x + out.w).toBeGreaterThanOrEqual(self.x + self.w)
    expect(out.y + out.h).toBeGreaterThanOrEqual(self.y + self.h)
  })

  it('does not walk through a row-mate joined by the border-merge seam', () => {
    // Drag magnet stores neighbours overlapping by 1px. That sliver used to fail
    // the "strictly to the left/right" test, so Maximize grew through the
    // neighbour and painted over it.
    const self = { x: 360, y: 40, w: 500, h: 320 }
    const left = { x: 0, y: 40, w: 361, h: 380 }
    const right = { x: 859, y: 40, w: 141, h: 400 }
    const out = availableSpaceRect(self, [left, right], canvas)
    expect(out.x).toBe(left.x + left.w - BORDER_MERGE_PX)
    expect(out.x + out.w).toBe(right.x + BORDER_MERGE_PX)
    expect(out.y).toBe(0)
    expect(out.h).toBe(800)
    expect(overlapEps({ id: 'self', ...out }, { id: 'left', ...left }, BORDER_MERGE_PX + 0.5)).toBe(false)
    expect(overlapEps({ id: 'self', ...out }, { id: 'right', ...right }, BORDER_MERGE_PX + 0.5)).toBe(false)
  })

  it('fills the free column below instead of overlaying a left neighbour', () => {
    // The reported maximize case: a chat box between two row-mates, with empty
    // canvas under it and a leftover widget sitting only in the left column.
    // Grow top→bottom in the chat's column; do not slide left over the neighbour.
    const self = { x: 360, y: 40, w: 500, h: 320 }
    const left = { x: 0, y: 40, w: 361, h: 380 }
    const right = { x: 859, y: 40, w: 141, h: 400 }
    const bottom = { x: 0, y: 560, w: 340, h: 180 }
    const out = availableSpaceRect(self, [left, right, bottom], canvas)
    expect(out.x).toBeGreaterThanOrEqual(self.x - 0.5)
    expect(out.w).toBeLessThanOrEqual(self.w + BORDER_MERGE_PX + 0.5)
    expect(out.y).toBe(0)
    expect(out.h).toBe(800)
    expect(overlapEps({ id: 'self', ...out }, { id: 'left', ...left }, BORDER_MERGE_PX + 0.5)).toBe(false)
    expect(overlapEps({ id: 'self', ...out }, { id: 'bottom', ...bottom }, BORDER_MERGE_PX + 0.5)).toBe(false)
  })

  it('does not grow further through a neighbour that already overlaps the box', () => {
    const self = { x: 280, y: 40, w: 400, h: 300 }
    const left = { x: 0, y: 20, w: 360, h: 360 }
    const out = availableSpaceRect(self, [left], canvas)
    expect(out.x).toBe(self.x)
    expect(out.x + out.w).toBe(1000)
    expect(out.y).toBe(self.y)
    expect(out.h).toBe(self.h)
  })
})

describe('fillGaps', () => {
  it('expands a lone rect to cover the whole box', () => {
    const [r] = fillGaps([{ fx: 0.2, fy: 0.2, fw: 0.3, fh: 0.3 }])
    expect(r).toEqual({ fx: 0, fy: 0, fw: 1, fh: 1 })
  })

  it('two side-by-side rects with a gap grow to meet at the midpoint, covering the box', () => {
    const [a, b] = fillGaps([
      { fx: 0, fy: 0, fw: 0.3, fh: 1 },
      { fx: 0.6, fy: 0, fw: 0.4, fh: 1 }
    ])
    // A's right and B's left both reach the gap midpoint (0.3+0.6)/2 = 0.45.
    expect(a!.fx).toBeCloseTo(0)
    expect(a!.fx + a!.fw).toBeCloseTo(0.45)
    expect(b!.fx).toBeCloseTo(0.45)
    expect(b!.fx + b!.fw).toBeCloseTo(1)
    // Full vertical coverage and no horizontal gap between them.
    expect(a!.fh).toBeCloseTo(1)
    expect(b!.fh).toBeCloseTo(1)
  })
})

const r = (x: number, y: number, w: number, h: number) => ({ x, y, w, h })
const pr = (id: string, x: number, y: number, w: number, h: number): PxRect => ({ id, x, y, w, h })

/** Assert no two rectangles in a cascade result overlap. */
function expectNoOverlaps(result: Map<string, PxRect>) {
  const arr = [...result.values()]
  for (let i = 0; i < arr.length; i++) {
    for (let j = i + 1; j < arr.length; j++) {
      expect(overlapEps(arr[i]!, arr[j]!), `${arr[i]!.id} overlaps ${arr[j]!.id}`).toBe(false)
    }
  }
}

describe('rectsOverlap', () => {
  it('detects overlap, separation, and treats touching edges as non-overlapping', () => {
    expect(rectsOverlap(r(0, 0, 10, 10), r(5, 5, 10, 10))).toBe(true)
    expect(rectsOverlap(r(0, 0, 10, 10), r(20, 0, 10, 10))).toBe(false)
    expect(rectsOverlap(r(0, 0, 10, 10), r(10, 0, 10, 10))).toBe(false) // shared edge
    expect(rectsOverlap(r(0, 0, 100, 100), r(40, 40, 10, 10))).toBe(true) // containment
  })

  it('is symmetric', () => {
    const a = r(0, 0, 10, 10)
    const b = r(5, 5, 10, 10)
    expect(rectsOverlap(a, b)).toBe(rectsOverlap(b, a))
  })
})

describe('overlapEps', () => {
  it('ignores sub-pixel touching within the epsilon', () => {
    // 0.3px overlap is within the default 0.5 epsilon → treated as not overlapping.
    expect(overlapEps(pr('a', 0, 0, 10, 10), pr('b', 9.7, 0, 10, 10))).toBe(false)
    // 1px overlap exceeds epsilon → overlapping.
    expect(overlapEps(pr('a', 0, 0, 10, 10), pr('b', 9, 0, 10, 10))).toBe(true)
  })
})

describe('toPxRects', () => {
  it('projects fractional geometry into pixels against the bounds', () => {
    const out = toPxRects([{ fx: 0.5, fy: 0.25, fw: 0.5, fh: 0.5 }], { w: 1000, h: 800 })
    expect(out[0]).toEqual({ x: 500, y: 200, w: 500, h: 400 })
  })
})

describe('findFreeSlot', () => {
  it('returns the first margin position on an empty canvas', () => {
    expect(findFreeSlot([], { w: 400, h: 300 }, { w: 1000, h: 800 })).toEqual({ x: 24, y: 24 })
  })

  it('skips occupied space and finds the next free slot', () => {
    // Block the top-left so the default scan must move past it.
    const occupied = [r(0, 0, 400, 400)]
    const slot = findFreeSlot(occupied, { w: 200, h: 100 }, { w: 1000, h: 800 })
    expect(slot).not.toBeNull()
    expect(rectsOverlap({ ...slot!, w: 200, h: 100 }, occupied[0]!)).toBe(false)
  })

  it('returns null when nothing fits', () => {
    const occupied = [r(0, 0, 1000, 800)]
    expect(findFreeSlot(occupied, { w: 200, h: 100 }, { w: 1000, h: 800 })).toBeNull()
  })
})

describe('dropGeometry', () => {
  it('centers a default-sized widget on the drop point', () => {
    const g = dropGeometry({ x: 500, y: 400 }, { w: 1000, h: 800 })
    expect(g.fx * 1000).toBeCloseTo(500 - DEFAULT_PX.w / 2)
    expect(g.fy * 800).toBeCloseTo(400 - DEFAULT_PX.h / 2)
    expect(g.fw * 1000).toBeCloseTo(DEFAULT_PX.w)
  })

  it('clamps so the widget stays fully inside the canvas', () => {
    const g = dropGeometry({ x: 0, y: 0 }, { w: 1000, h: 800 })
    expect(g.fx).toBe(0)
    expect(g.fy).toBe(0)
    const g2 = dropGeometry({ x: 9999, y: 9999 }, { w: 1000, h: 800 })
    expect(g2.fx * 1000).toBeCloseTo(1000 - DEFAULT_PX.w)
    expect(g2.fy * 800).toBeCloseTo(800 - DEFAULT_PX.h)
  })
})

describe('nextSlotGeometry', () => {
  const bounds = { w: 1000, h: 800 }

  it('places a hero-sized centered widget on an empty board', () => {
    const g = nextSlotGeometry([], bounds)
    const size = newWidgetPx(bounds)
    expect(g.fw * bounds.w).toBeCloseTo(size.w)
    expect(g.fh * bounds.h).toBeCloseTo(size.h)
    expect(g.fx * bounds.w + (g.fw * bounds.w) / 2).toBeCloseTo(bounds.w / 2)
    expect(g.fy * bounds.h + (g.fh * bounds.h) / 2).toBeCloseTo(bounds.h / 2)
  })

  it('places a second widget as large as possible when there is partial room', () => {
    // Left portion occupied — mirrors a manually enlarged first widget with space on the right.
    const first = { fx: 0, fy: 0, fw: 0.42, fh: 0.7 }
    const g = nextSlotGeometry([first], bounds)
    const ideal = newWidgetPx(bounds)
    // Full hero width cannot fit beside a 42% neighbour on a 1000px canvas; expect a scaled slot.
    expect(g.fw * bounds.w).toBeGreaterThan(DEFAULT_PX.w)
    expect(g.fh * bounds.h).toBeGreaterThan(DEFAULT_PX.h)
    expect(g.fw * bounds.w).toBeLessThanOrEqual(ideal.w)
    expect(g.fh * bounds.h).toBeLessThanOrEqual(ideal.h)
  })

  it('splits the largest widget in half horizontally when the board is full', () => {
    // One widget fills the whole canvas: no free slot at default or min size.
    const full = [{ fx: 0, fy: 0, fw: 1, fh: 1 }]
    const g = nextSlotGeometry(full, bounds)
    // Largest is wider-than-tall in px (1000 >= 800) → split on the X axis.
    expect(g).toEqual({ fx: 0.5, fy: 0, fw: 0.5, fh: 1 })
    // The largest widget is shrunk in place to make room.
    expect(full[0]!.fw).toBe(0.5)
  })

  it('splits vertically when the largest widget is taller than wide', () => {
    // Portrait canvas: a full widget is 600px wide × 800px tall (taller than
    // wide) so the split goes on the Y axis.
    const portrait = { w: 600, h: 800 }
    const widgets = [{ fx: 0, fy: 0, fw: 1, fh: 1 }]
    const g = nextSlotGeometry(widgets, portrait)
    expect(g).toEqual({ fx: 0, fy: 0.5, fw: 1, fh: 0.5 })
    expect(widgets[0]!.fh).toBe(0.5)
  })

  it('avoidTiny skips the minimum-size fallback and splits the largest instead', () => {
    // One widget leaves only a 180px strip on the right: too narrow for the
    // default size, but a MIN_PX sliver still fits there.
    const layout = () => [{ fx: 0, fy: 0, fw: 0.82, fh: 1 }]
    const tinyBoard = layout()
    const tiny = nextSlotGeometry(tinyBoard, bounds)
    expect(tiny.fw * bounds.w).toBeCloseTo(MIN_PX.w)
    expect(tiny.fh * bounds.h).toBeCloseTo(MIN_PX.h)
    // avoidTiny (reflow add): the sliver renders as an unusable sliver on a
    // phone, so placement splits the largest widget instead.
    const splitBoard = layout()
    const g = nextSlotGeometry(splitBoard, bounds, { avoidTiny: true })
    expect(g).toEqual({ fx: 0.41, fy: 0, fw: 0.41, fh: 1 })
    expect(splitBoard[0]!.fw).toBe(0.41)
  })
})

describe('presetSlotGeometry', () => {
  const bounds = { w: 1000, h: 800 }

  it('shapes the slot to the preset on an empty board', () => {
    const card = presetSlotGeometry([], bounds, 'card')
    expect(card.fw).toBeCloseTo(0.28)
    expect(card.fh).toBeCloseTo(0.32)
    const hero = presetSlotGeometry([], bounds, 'hero')
    expect(hero.fw).toBeGreaterThan(card.fw)
    expect(hero.fh).toBeGreaterThan(card.fh)
  })

  it('finds a free slot at (possibly scaled) preset size on a busy board', () => {
    // Left 62% occupied → a "tall" widget should land on the right at ~30% width.
    const busy = [{ fx: 0, fy: 0, fw: 0.62, fh: 1 }]
    const g = presetSlotGeometry(busy, bounds, 'tall')
    expect(g.fx).toBeGreaterThanOrEqual(0.62)
    expect(g.fw * bounds.w).toBeGreaterThanOrEqual(MIN_PX.w)
    expect(g.fw).toBeLessThanOrEqual(0.31)
    expect(g.fh).toBeGreaterThan(g.fw) // still tall-shaped
  })

  it('falls back to nextSlotGeometry when the board is full', () => {
    const full = [{ fx: 0, fy: 0, fw: 1, fh: 1 }]
    const g = presetSlotGeometry(full, bounds, 'wide')
    // The split fallback halves the full widget — same as nextSlotGeometry.
    expect(g).toEqual({ fx: 0.5, fy: 0, fw: 0.5, fh: 1 })
    expect(full[0]!.fw).toBe(0.5)
  })
})

describe('cascadeResize', () => {
  const screen = { w: 1000, h: 800 }

  it('grows a lone widget toward the desired size', () => {
    const rects = [pr('A', 0, 0, MIN_PX.w, MIN_PX.h)]
    const out = cascadeResize(rects, 'A', 400, 300, screen)!
    expect(out).not.toBeNull()
    expect(out.get('A')!.w).toBeCloseTo(400)
    expect(out.get('A')!.h).toBeCloseTo(300)
  })

  it('caps growth at the screen edge', () => {
    const rects = [pr('A', 800, 600, MIN_PX.w, MIN_PX.h)]
    const out = cascadeResize(rects, 'A', 5000, 5000, screen)!
    expect(out.get('A')!.x + out.get('A')!.w).toBeLessThanOrEqual(screen.w + 0.5)
    expect(out.get('A')!.y + out.get('A')!.h).toBeLessThanOrEqual(screen.h + 0.5)
  })

  it('pushes and shrinks a glued right-neighbour, leaving no overlap', () => {
    const rects = [pr('A', 0, 0, 200, 200), pr('B', 200, 0, 200, 200)]
    const out = cascadeResize(rects, 'A', 300, 200, screen)!
    expect(out).not.toBeNull()
    expect(out.get('A')!.w).toBeGreaterThan(200) // A grew
    expect(out.get('B')!.x).toBeGreaterThan(200) // B was pushed right
    expect(out.get('B')!.w).toBeGreaterThanOrEqual(MIN_PX.w) // never below minimum
    expectNoOverlaps(out)
  })

  it('leaves a widget in a different row untouched', () => {
    const rects = [pr('A', 0, 0, 200, 200), pr('B', 0, 400, 200, 200)]
    const out = cascadeResize(rects, 'A', 300, 250, screen)!
    expect(out.get('B')).toEqual(rects[1]) // B unchanged
    expectNoOverlaps(out)
  })

  it('returns null for an unknown widget id', () => {
    expect(cascadeResize([pr('A', 0, 0, 200, 200)], 'missing', 300, 300, screen)).toBeNull()
  })

  it('overlaps a pushed neighbour by the merge amount so their borders meet seamlessly', () => {
    // B is wide enough to shrink (not displace) so its far edge stays fixed.
    const rects = [pr('A', 0, 0, 200, 200), pr('B', 200, 0, 400, 200)]
    const out = cascadeResize(rects, 'A', 300, 200, screen, 1)!
    expect(out).not.toBeNull()
    const a = out.get('A')!
    const b = out.get('B')!
    // B's left edge sits 1px inside A's right edge (merged 1px seam), never a gap.
    expect(b.x).toBeCloseTo(a.x + a.w - 1)
    // B's far (right) edge stays fixed at its original 600.
    expect(b.x + b.w).toBeCloseTo(600)
  })

  it('with merge=0 keeps exact adjacency (default, unchanged behaviour)', () => {
    const rects = [pr('A', 0, 0, 200, 200), pr('B', 200, 0, 400, 200)]
    const out = cascadeResize(rects, 'A', 300, 200, screen)!
    const a = out.get('A')!
    const b = out.get('B')!
    expect(b.x).toBeCloseTo(a.x + a.w)
    expect(b.x + b.w).toBeCloseTo(600)
  })

  it('never produces overlaps across a denser layout', () => {
    const rects = [
      pr('A', 0, 0, 200, 200),
      pr('B', 200, 0, 200, 200),
      pr('C', 400, 0, 200, 200),
      pr('D', 0, 200, 200, 200)
    ]
    const out = cascadeResize(rects, 'A', 360, 360, screen)
    if (out) expectNoOverlaps(out)
  })

  // Adjacent boxes are stored overlapping by the 1px border-merge seam (the drag
  // magnet snaps a neighbour's edge 1px inside its pusher). That seam must not be
  // mistaken for sharing the perpendicular axis, or a perpendicular resize drags
  // the neighbour into the wrong cascade and violently collapses it.
  describe('border-merge seam does not cross-contaminate the perpendicular axis', () => {
    it('a purely VERTICAL resize leaves a merged ROW-mate untouched', () => {
      // A and B share a row; B sits 1px inside A's right edge (merged seam).
      const rects = [pr('A', 0, 0, 200, 200), pr('B', 199, 0, 200, 200)]
      const out = cascadeResize(rects, 'A', 200, 400, screen, 1)!
      expect(out).not.toBeNull()
      expect(out.get('A')!.h).toBeCloseTo(400) // A grew down
      expect(out.get('B')).toEqual(rects[1]) // B completely unchanged
    })

    it('a purely HORIZONTAL resize leaves a merged COLUMN-mate untouched', () => {
      // C and D share a column; D sits 1px inside C's bottom edge (merged seam).
      const rects = [pr('C', 0, 0, 200, 200), pr('D', 0, 199, 200, 200)]
      const out = cascadeResize(rects, 'C', 400, 200, screen, 1)!
      expect(out).not.toBeNull()
      expect(out.get('C')!.w).toBeCloseTo(400) // C grew right
      expect(out.get('D')).toEqual(rects[1]) // D completely unchanged
    })

    it('still cascades a genuine same-axis merged neighbour, without touching its cross-axis', () => {
      // Column-mates: a vertical resize SHOULD push D down and shrink it, but must
      // keep D's x/width intact (the horizontal pass must not catch the seam).
      const rects = [pr('C', 0, 0, 200, 200), pr('D', 0, 199, 200, 200)]
      const out = cascadeResize(rects, 'C', 200, 300, screen, 1)!
      expect(out).not.toBeNull()
      expect(out.get('C')!.h).toBeCloseTo(300) // C grew by ~100
      const d = out.get('D')!
      expect(d.x).toBeCloseTo(0) // x preserved (not dragged sideways)
      expect(d.w).toBeCloseTo(200) // width preserved
      expect(d.y).toBeGreaterThan(199) // pushed down
      expect(d.h).toBeGreaterThanOrEqual(MIN_PX.h) // shrunk but not below minimum
      // Only the intentional 1px border-merge seam remains between C and D.
      expect(d.y).toBeCloseTo(out.get('C')!.y + out.get('C')!.h - 1)
    })
  })
})

describe('cascadeResizeEdge', () => {
  const screen = { w: 1000, h: 800 }

  it('with no flipped axes behaves exactly like cascadeResize', () => {
    const rects = [pr('A', 0, 0, 200, 200), pr('B', 200, 0, 400, 200)]
    const edge = cascadeResizeEdge(rects, 'A', 300, 200, screen, { merge: 1 })!
    const base = cascadeResize(rects, 'A', 300, 200, screen, 1)!
    expect(edge.get('A')).toEqual(base.get('A'))
    expect(edge.get('B')).toEqual(base.get('B'))
  })

  it('grows A leftward (right edge fixed) and pushes a left-neighbour left', () => {
    // A on the right (x=400,w=200 → right=600). B is A's left neighbour (x=0,w=400
    // → touches A at 400). Grow A to width 300 from the LEFT edge: A.left → 300,
    // right stays 600; B is shrunk on the left with a 1px merged seam.
    const rects = [pr('A', 400, 0, 200, 200), pr('B', 0, 0, 400, 200)]
    const out = cascadeResizeEdge(rects, 'A', 300, 200, screen, { fromLeft: true, merge: 1 })!
    const a = out.get('A')!
    const b = out.get('B')!
    expect(a.x + a.w).toBeCloseTo(600) // right edge fixed
    expect(a.w).toBeCloseTo(300)
    expect(a.x).toBeCloseTo(300)
    expect(b.x).toBeCloseTo(0) // B's left edge fixed
    expect(b.x + b.w).toBeCloseTo(a.x + 1) // B's right merges 1px into A's left
  })

  it('grows A upward (bottom edge fixed) and pushes a top-neighbour up', () => {
    const rects = [pr('A', 0, 400, 200, 200), pr('B', 0, 0, 200, 400)]
    const out = cascadeResizeEdge(rects, 'A', 200, 300, screen, { fromTop: true, merge: 1 })!
    const a = out.get('A')!
    const b = out.get('B')!
    expect(a.y + a.h).toBeCloseTo(600) // bottom edge fixed
    expect(a.h).toBeCloseTo(300)
    expect(a.y).toBeCloseTo(300)
    expect(b.y).toBeCloseTo(0) // B's top edge fixed
    expect(b.y + b.h).toBeCloseTo(a.y + 1) // 1px merged seam
  })
})

describe('computeFlowLayout', () => {
  const fi = (id: string, fx: number, fy: number, fw: number, fh: number): FlowItem => ({ id, fx, fy, fw, fh })

  it('returns nothing for empty input, a zero canvas, or a disabled (0) minimum', () => {
    expect(computeFlowLayout([], 800, 240).rects.size).toBe(0)
    expect(computeFlowLayout([fi('A', 0, 0, 0.5, 0.5)], 0, 240).rects.size).toBe(0)
    expect(computeFlowLayout([fi('A', 0, 0, 0.5, 0.5)], 800, 0).rects.size).toBe(0)
  })

  it('floors every box to the minimum width', () => {
    // Four quarter-width widgets on a 600px canvas would be 150px each (< 240).
    const items = [fi('A', 0, 0, 0.25, 0.5), fi('B', 0.25, 0, 0.25, 0.5), fi('C', 0.5, 0, 0.25, 0.5), fi('D', 0.75, 0, 0.25, 0.5)]
    const { rects } = computeFlowLayout(items, 600, 240, { gap: 0 })
    for (const r of rects.values()) expect(r.w).toBeGreaterThanOrEqual(240 - 0.01)
  })

  it('stacks one box per row and fills the width when the canvas is narrower than the minimum', () => {
    const items = [fi('A', 0, 0, 0.5, 0.4), fi('B', 0.5, 0, 0.5, 0.4)]
    const { rects, height } = computeFlowLayout(items, 200, 240, { gap: 10 })
    const a = rects.get('A')!
    const b = rects.get('B')!
    // Each box is alone on its row, filling the (sub-minimum) canvas width.
    expect(a.w).toBeCloseTo(200)
    expect(b.w).toBeCloseTo(200)
    expect(a.x).toBe(0)
    expect(b.x).toBe(0)
    expect(b.y).toBeGreaterThan(a.y) // B wrapped below A
    expect(height).toBeCloseTo(a.h + 10 + b.h)
  })

  it('keeps several boxes on one row when they fit, growing them to fill it', () => {
    // 0.3-wide boxes have room to share a row (0.5 + 0.5 would leave none for the gap).
    const items = [fi('A', 0, 0, 0.3, 0.4), fi('B', 0.3, 0, 0.3, 0.4)]
    const { rects } = computeFlowLayout(items, 900, 240, { gap: 12 })
    const a = rects.get('A')!
    const b = rects.get('B')!
    expect(a.y).toBe(b.y) // same row
    expect(a.x).toBe(0)
    expect(b.x).toBeCloseTo(a.w + 12) // laid left→right with the gap
    expect(a.w + b.w + 12).toBeCloseTo(900) // the row fills the canvas
  })

  it('keeps relative sizing: a wider box stays wider than its row-mate', () => {
    const items = [fi('A', 0, 0, 0.6, 0.4), fi('B', 0.6, 0, 0.3, 0.4)]
    const { rects } = computeFlowLayout(items, 900, 240, { gap: 12 })
    const a = rects.get('A')!
    const b = rects.get('B')!
    expect(a.y).toBe(b.y)
    expect(a.w).toBeGreaterThan(b.w)
  })

  it('orders boxes in reading order (top→bottom, then left→right) regardless of input order', () => {
    // Provided out of order; expected reading order is TL, TR, BL.
    const items = [
      fi('BL', 0, 0.6, 0.4, 0.4),
      fi('TR', 0.5, 0, 0.4, 0.4),
      fi('TL', 0, 0, 0.4, 0.4)
    ]
    const { rects } = computeFlowLayout(items, 620, 240, { gap: 10 })
    const tl = rects.get('TL')!
    const tr = rects.get('TR')!
    const bl = rects.get('BL')!
    expect(tl.y).toBe(tr.y) // TL and TR share the top row
    expect(tl.x).toBeLessThan(tr.x) // TL left of TR
    expect(bl.y).toBeGreaterThan(tl.y) // BL wrapped to a lower row
  })

  it('stretches boxes in a row to the tallest natural height', () => {
    // 0.3-wide so they share a row; A is taller (0.6) than B (0.3).
    const items = [fi('A', 0, 0, 0.3, 0.6), fi('B', 0.3, 0, 0.3, 0.3)]
    const { rects } = computeFlowLayout(items, 900, 240, { gap: 12, canvasH: 1000 })
    const a = rects.get('A')!
    const b = rects.get('B')!
    expect(a.y).toBe(b.y) // same row
    expect(a.h).toBe(b.h) // stretched to equal row height
    expect(a.h).toBeCloseTo(600) // the taller box (0.6 × 1000) sets it
  })

  // ---- Phone-only overrides -------------------------------------------------
  // These are what let a screen be rearranged/resized on a handset without the
  // desktop layout it was authored on changing at all.

  it('takes a box height from mobileFh when it has one, leaving fh untouched', () => {
    const stacked = [
      { ...fi('A', 0, 0, 1, 0.3), mobileFh: 0.8 },
      fi('B', 0, 0.4, 1, 0.3)
    ]
    const { rects } = computeFlowLayout(stacked, 400, 240, { gap: 10, canvasH: 1000 })
    // A renders at its phone height (0.8), not its canvas fraction (0.3)…
    expect(rects.get('A')!.h).toBeCloseTo(800)
    // …and the fraction the desktop reads is the one we passed in, unmodified.
    expect(stacked[0]!.fh).toBe(0.3)
    expect(rects.get('B')!.h).toBeCloseTo(300)
  })

  it('ignores a zero / negative mobileFh and falls back to the canvas fraction', () => {
    const items = [{ ...fi('A', 0, 0, 1, 0.4), mobileFh: 0 }, { ...fi('B', 0, 0.5, 1, 0.4), mobileFh: -1 }]
    const { rects } = computeFlowLayout(items, 400, 240, { gap: 0, canvasH: 1000 })
    expect(rects.get('A')!.h).toBeCloseTo(400)
    expect(rects.get('B')!.h).toBeCloseTo(400)
  })

  it('stacks in the saved phone order when the screen has one', () => {
    // Reading order would be TL, TR, BL; the phone arrangement says otherwise.
    const items = [fi('TL', 0, 0, 1, 0.3), fi('TR', 0.5, 0, 1, 0.3), fi('BL', 0, 0.6, 1, 0.3)]
    const { rects } = computeFlowLayout(items, 300, 240, { gap: 10, order: ['BL', 'TL', 'TR'] })
    const ys = ['BL', 'TL', 'TR'].map((id) => rects.get(id)!.y)
    expect(ys[0]).toBeLessThan(ys[1]!)
    expect(ys[1]).toBeLessThan(ys[2]!)
  })

  it('never collapses a box on a short (landscape phone) viewport', () => {
    // A phone on its side leaves ~330px of canvas; the reference height floors
    // above that so half-height boxes stay legible instead of becoming strips.
    expect(flowRefHeight(330)).toBeGreaterThanOrEqual(420)
    const { rects } = computeFlowLayout([fi('A', 0, 0, 1, 0.5)], 800, 240, { canvasH: 330 })
    expect(rects.get('A')!.h).toBeGreaterThanOrEqual(200)
  })

  // Parking a widget on a phone used to hand it a full-width, row-tall empty card
  // — the minimum-width floor and the row stretch both applied to something that
  // is an icon, not a box. Tiles stay square and pack like home-screen icons.
  describe('tiles', () => {
    const tile = (id: string, fx: number, fy: number): FlowItem =>
      ({ id, fx, fy, fw: 0.1, fh: 0.1, tiled: true })

    it('keeps a tile square at TILE_PX instead of the minimum widget width', () => {
      const { rects } = computeFlowLayout([tile('A', 0, 0)], 390, 240, { gap: 12, canvasH: 700 })
      const a = rects.get('A')!
      expect(a.w).toBe(TILE_PX)
      expect(a.h).toBe(TILE_PX)
    })

    it('packs several tiles across one row, left-aligned, and wraps the rest', () => {
      // 390px canvas, 92px tiles, 12px gaps → three fit (300px), the fourth wraps.
      const items = [tile('A', 0, 0), tile('B', 0.2, 0), tile('C', 0.4, 0), tile('D', 0.6, 0)]
      const { rects } = computeFlowLayout(items, 390, 240, { gap: 12, canvasH: 700 })
      const at = (id: string) => rects.get(id)!
      expect(['A', 'B', 'C'].map(id => at(id).x)).toEqual([0, TILE_PX + 12, (TILE_PX + 12) * 2])
      expect(['A', 'B', 'C'].map(id => at(id).y)).toEqual([0, 0, 0])
      expect(at('D').y).toBe(TILE_PX + 12)
      expect(at('D').x).toBe(0)
      for (const id of ['A', 'B', 'C', 'D']) expect(at(id).w).toBe(TILE_PX)
    })

    it('a row of tiles is one tile tall, not a stretched widget row', () => {
      const { height } = computeFlowLayout([tile('A', 0, 0), tile('B', 0.2, 0)], 390, 240, {
        gap: 12,
        canvasH: 700
      })
      expect(height).toBe(TILE_PX)
    })

    it('takes no share of the leftover width a real box on the same row grows into', () => {
      // The box floors at the 240 minimum and then swallows every spare pixel;
      // the tile beside it stays 92 whatever the row has left over.
      const items = [fi('BOX', 0, 0, 0.3, 0.4), tile('T', 0.5, 0)]
      const { rects } = computeFlowLayout(items, 800, 240, { gap: 12, canvasH: 700 })
      const box = rects.get('BOX')!
      const t = rects.get('T')!
      expect(t.w).toBe(TILE_PX)
      expect(box.w).toBeCloseTo(800 - TILE_PX - 12)
      expect(t.x).toBeCloseTo(box.w + 12)
      // Square, while the box next to it takes the full row height.
      expect(t.h).toBe(TILE_PX)
      expect(box.h).toBeGreaterThan(TILE_PX)
    })

    it('never renders wider than a canvas narrower than one tile', () => {
      const { rects } = computeFlowLayout([tile('A', 0, 0)], 60, 240, { gap: 12, canvasH: 700 })
      expect(rects.get('A')!.w).toBe(60)
    })
  })
})

describe('shouldReflow', () => {
  const g = (fw: number) => ({ fx: 0, fy: 0, fw, fh: 0.5 })
  const call = (o: Partial<Parameters<typeof shouldReflow>[0]>) =>
    shouldReflow({ canvasW: 1440, minWidth: 240, isPhone: false, items: [g(0.5)], ...o })

  it('never reflows an unmeasured canvas', () => {
    expect(call({ canvasW: 0, isPhone: true })).toBe(false)
  })

  it('always reflows a phone — including one turned to landscape, and with the pref off', () => {
    // 844×390: wide enough to pass every width test, far too short to read a
    // desktop layout in. This is the rotation bug.
    expect(call({ canvasW: 844, isPhone: true })).toBe(true)
    expect(call({ canvasW: 844, isPhone: true, minWidth: 0 })).toBe(true)
    expect(call({ canvasW: 390, isPhone: true, minWidth: 0, items: [] })).toBe(true)
  })

  it('off (0) still disables the width-driven reflow away from a phone', () => {
    expect(call({ canvasW: 400, minWidth: 0 })).toBe(false)
  })

  it('reflows a narrow canvas whose boxes fall under the minimum', () => {
    // 400px canvas, a half-width box = 200px < 240.
    expect(call({ canvasW: 400 })).toBe(true)
    // Same canvas, but the box is already wide enough on its own.
    expect(call({ canvasW: 400, items: [g(0.9)] })).toBe(false)
  })

  it('leaves a wide canvas alone so a deliberate shrink stays shrunk', () => {
    // A minimized box on a full desktop must not be stretched back across a row.
    expect(call({ canvasW: 1440, items: [g(0.05)] })).toBe(false)
  })
})

describe('orderFlowItems', () => {
  const it_ = (id: string, fx: number, fy: number) => ({ id, fx, fy, fw: 0.4, fh: 0.3 })

  it('falls back to reading order with no saved arrangement', () => {
    const items = [it_('BL', 0, 0.6), it_('TR', 0.5, 0), it_('TL', 0, 0)]
    expect(orderFlowItems(items).map((i) => i.id)).toEqual(['TL', 'TR', 'BL'])
    expect(orderFlowItems(items, []).map((i) => i.id)).toEqual(['TL', 'TR', 'BL'])
  })

  it('honours the saved arrangement and drops ids that no longer exist', () => {
    const items = [it_('A', 0, 0), it_('B', 0.5, 0)]
    expect(orderFlowItems(items, ['gone', 'B', 'A']).map((i) => i.id)).toEqual(['B', 'A'])
  })

  it('slots boxes the arrangement never saw in behind it, in reading order', () => {
    // C was added later (on another device, or on the desktop) — it must not
    // barge to the top of a stack the user deliberately arranged.
    const items = [it_('A', 0, 0), it_('B', 0.5, 0), it_('C', 0, 0.6), it_('D', 0.5, 0.6)]
    expect(orderFlowItems(items, ['B', 'A']).map((i) => i.id)).toEqual(['B', 'A', 'C', 'D'])
  })

  it('leaves the input array untouched', () => {
    const items = [it_('B', 0.5, 0), it_('A', 0, 0)]
    orderFlowItems(items, ['A', 'B'])
    expect(items.map((i) => i.id)).toEqual(['B', 'A'])
  })
})

describe('makeRoom', () => {
  const screen = { w: 1000, h: 800 }
  // Every pair must end up separated (the intentional 1px border seam aside).
  const clean = (result: Map<string, PxRect>) => {
    const arr = [...result.values()]
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        if (overlapEps(arr[i]!, arr[j]!, 1.5)) return false
      }
    }
    return true
  }

  it('returns null for an id that is not on the canvas', () => {
    expect(makeRoom([{ id: 'a', x: 0, y: 0, w: 100, h: 100 }], 'ghost', screen)).toBeNull()
  })

  it('leaves a clean layout exactly as it was', () => {
    const rects: PxRect[] = [
      { id: 'a', x: 0, y: 0, w: 300, h: 200 },
      { id: 'b', x: 400, y: 0, w: 300, h: 200 }
    ]
    const out = makeRoom(rects, 'a', screen)!
    expect(out.get('a')).toEqual({ id: 'a', x: 0, y: 0, w: 300, h: 200 })
    expect(out.get('b')).toEqual({ id: 'b', x: 400, y: 0, w: 300, h: 200 })
  })

  it('pins the dropped box and shoves the one it landed on aside', () => {
    // 'a' was dropped 40px into 'b'; 'b' is the only thing that may move, and
    // sideways is its shortest way out.
    const rects: PxRect[] = [
      { id: 'a', x: 240, y: 0, w: 300, h: 200 },
      { id: 'b', x: 500, y: 0, w: 300, h: 200 }
    ]
    const out = makeRoom(rects, 'a', screen)!
    expect(out.get('a')!.x).toBe(240)
    // Pushed right to the seam: a's right edge (540) minus the 1px border merge.
    expect(out.get('b')!.x).toBeCloseTo(539, 5)
    expect(out.get('b')!.y).toBe(0)
    expect(clean(out)).toBe(true)
  })

  it('escapes along the axis it overlaps least', () => {
    // Deep horizontal overlap, shallow vertical one → the neighbour goes DOWN.
    const rects: PxRect[] = [
      { id: 'a', x: 0, y: 150, w: 300, h: 200 },
      { id: 'b', x: 10, y: 300, w: 300, h: 200 }
    ]
    const out = makeRoom(rects, 'a', screen)!
    expect(out.get('b')!.x).toBe(10)
    expect(out.get('b')!.y).toBeCloseTo(349, 5)
  })

  it('cascades the push outward to the neighbour behind the neighbour', () => {
    const rects: PxRect[] = [
      { id: 'a', x: 0, y: 0, w: 300, h: 200 },
      { id: 'b', x: 250, y: 0, w: 300, h: 200 },
      { id: 'c', x: 549, y: 0, w: 300, h: 200 }
    ]
    const out = makeRoom(rects, 'a', screen)!
    expect(out.get('a')!.x).toBe(0)
    expect(out.get('b')!.x).toBeGreaterThan(250)
    expect(out.get('c')!.x).toBeGreaterThan(549)
    expect(clean(out)).toBe(true)
  })

  it('follows the drop direction when the exits are a near tie', () => {
    // Same-height row-mates overlapping edge to edge: escaping down is a few
    // pixels shorter than escaping right, but the drop came in sideways, so the
    // row should slide over rather than shed a box.
    const rects: PxRect[] = [
      { id: 'a', x: 250, y: 40, w: 250, h: 150 },
      { id: 'b', x: 300, y: 40, w: 250, h: 150 }
    ]
    const free = makeRoom(rects, 'a', screen)!
    expect(free.get('b')!.y).toBeCloseTo(189, 5) // shortest way out is downward…
    const alongX = makeRoom(rects, 'a', screen, { prefer: 'x' })!
    expect(alongX.get('b')!.y).toBe(40) // …but the drop was horizontal.
    expect(alongX.get('b')!.x).toBeCloseTo(499, 5)
    expect(clean(alongX)).toBe(true)
  })

  it('ignores the preferred axis when that exit is far longer', () => {
    // A tall neighbour overlapped by a sliver at the top: sideways would mean
    // crossing the whole box, so the drop direction does not get to win.
    const rects: PxRect[] = [
      { id: 'a', x: 0, y: 0, w: 600, h: 200 },
      { id: 'b', x: 0, y: 180, w: 600, h: 400 }
    ]
    const out = makeRoom(rects, 'a', screen, { prefer: 'x' })!
    expect(out.get('b')!.x).toBe(0)
    expect(out.get('b')!.y).toBeCloseTo(199, 5)
  })

  it('takes a longer exit when the shortest one runs off the canvas edge', () => {
    // 'b' is flush against the right edge: nudging it further right (its shortest
    // way out) would push it off-canvas, so it has to leave by another side.
    const rects: PxRect[] = [
      { id: 'a', x: 640, y: 0, w: 300, h: 200 },
      { id: 'b', x: 900, y: 0, w: 100, h: 200 }
    ]
    const out = makeRoom(rects, 'a', screen)!
    expect(out.get('a')).toEqual({ id: 'a', x: 640, y: 0, w: 300, h: 200 })
    expect(out.get('b')!.x + out.get('b')!.w).toBeLessThanOrEqual(screen.w)
    expect(clean(out)).toBe(true)
  })

  it('never moves a locked box — it shoves whatever it can instead', () => {
    const rects: PxRect[] = [
      { id: 'a', x: 240, y: 0, w: 300, h: 200 },
      { id: 'locked', x: 600, y: 0, w: 300, h: 200 },
      { id: 'b', x: 300, y: 0, w: 200, h: 200 }
    ]
    const out = makeRoom(rects, 'a', screen, { immovable: ['locked'] })!
    expect(out.get('locked')).toEqual({ id: 'locked', x: 600, y: 0, w: 300, h: 200 })
    expect(clean(out)).toBe(true)
  })

  it('refuses a drop that lands on a locked box (neither may move)', () => {
    const rects: PxRect[] = [
      { id: 'a', x: 240, y: 0, w: 300, h: 200 },
      { id: 'locked', x: 300, y: 0, w: 300, h: 200 }
    ]
    expect(makeRoom(rects, 'a', screen, { immovable: ['locked'] })).toBeNull()
  })

  it('gives up on a canvas with no room left to shove into', () => {
    // Four boxes already filling the screen, plus a drop across the middle of them.
    const rects: PxRect[] = [
      { id: 'a', x: 350, y: 300, w: 300, h: 200 },
      { id: 'b', x: 0, y: 0, w: 500, h: 400 },
      { id: 'c', x: 500, y: 0, w: 500, h: 400 },
      { id: 'd', x: 0, y: 400, w: 500, h: 400 },
      { id: 'e', x: 500, y: 400, w: 500, h: 400 }
    ]
    expect(makeRoom(rects, 'a', screen)).toBeNull()
  })
})

describe('nearestFreeRect', () => {
  const screen = { w: 1000, h: 800 }

  it('returns the rect untouched when it already fits', () => {
    const rects: PxRect[] = [
      { id: 'a', x: 0, y: 0, w: 200, h: 200 },
      { id: 'b', x: 400, y: 0, w: 200, h: 200 }
    ]
    expect(nearestFreeRect(rects, 'a', screen)).toEqual({ id: 'a', x: 0, y: 0, w: 200, h: 200 })
  })

  it('nudges an overlapping box to the closest clear spot', () => {
    const rects: PxRect[] = [
      { id: 'a', x: 380, y: 0, w: 200, h: 200 },
      { id: 'b', x: 400, y: 0, w: 200, h: 200 }
    ]
    const out = nearestFreeRect(rects, 'a', screen)!
    expect(out.w).toBe(200)
    expect(overlapEps(out, rects[1]!, 1.5)).toBe(false)
    // The 180px overlap is what it has to clear — and it clears no more than that
    // (plus one scan step), rather than being flung across the canvas.
    expect(Math.abs(out.x - 380) + Math.abs(out.y)).toBeLessThanOrEqual(192)
    // Only the dropped box moves; this never touches the rest of the layout.
    expect(rects[1]).toEqual({ id: 'b', x: 400, y: 0, w: 200, h: 200 })
  })

  it('returns null for an id that is not on the canvas', () => {
    expect(nearestFreeRect([{ id: 'a', x: 0, y: 0, w: 10, h: 10 }], 'ghost', screen)).toBeNull()
  })

  it('returns null when nothing on the canvas is free', () => {
    const rects: PxRect[] = [
      { id: 'a', x: 0, y: 0, w: 900, h: 700 },
      { id: 'b', x: 0, y: 0, w: 1000, h: 800 }
    ]
    expect(nearestFreeRect(rects, 'a', screen)).toBeNull()
  })
})

describe('freeSlotGeometry', () => {
  const b = { w: 1200, h: 800 }

  it('returns the hero slot on an empty canvas', () => {
    expect(freeSlotGeometry([], b)).toEqual(nextSlotGeometry([], b))
  })

  it('returns null instead of making room when the canvas is full', () => {
    const full = [{ fx: 0, fy: 0, fw: 1, fh: 1 }]
    expect(freeSlotGeometry(full, b)).toBeNull()
    // ...and leaves the widget it would otherwise have halved untouched.
    expect(full[0]).toEqual({ fx: 0, fy: 0, fw: 1, fh: 1 })
  })
})

describe('adjacentSlotGeometry', () => {
  const b = { w: 1200, h: 800 }
  const anchor = { fx: 0.05, fy: 0.1, fw: 0.3, fh: 0.5 }

  it('places the child immediately to the right of its anchor', () => {
    const geom = adjacentSlotGeometry(anchor, [anchor], b, 'tall')!
    expect(geom.fx * b.w).toBeCloseTo((anchor.fx + anchor.fw) * b.w + 12, 5)
    expect(geom.fy).toBeCloseTo(anchor.fy, 5)
  })

  it('falls to another side when the right is taken', () => {
    const right = { fx: 0.35, fy: 0, fw: 0.65, fh: 0.62 }
    const geom = adjacentSlotGeometry(anchor, [anchor, right], b, 'tall')!
    const rect = { x: geom.fx * b.w, y: geom.fy * b.h, w: geom.fw * b.w, h: geom.fh * b.h }
    for (const other of [anchor, right]) {
      expect(rectsOverlap(rect, { x: other.fx * b.w, y: other.fy * b.h, w: other.fw * b.w, h: other.fh * b.h }))
        .toBe(false)
    }
  })

  it('never overflows the canvas', () => {
    const geom = adjacentSlotGeometry({ fx: 0.8, fy: 0.8, fw: 0.2, fh: 0.2 }, [], b, 'tall')!
    expect(geom.fx).toBeGreaterThanOrEqual(0)
    expect(geom.fy).toBeGreaterThanOrEqual(0)
    expect(geom.fx + geom.fw).toBeLessThanOrEqual(1)
    expect(geom.fy + geom.fh).toBeLessThanOrEqual(1)
  })

  it('makes room on a full canvas that cannot scroll, matching nextSlotGeometry', () => {
    const full = [{ fx: 0, fy: 0, fw: 1, fh: 1 }]
    expect(adjacentSlotGeometry(full[0]!, full, b, 'tall')).not.toBeNull()
    expect(full[0]!.fw).toBeLessThan(1)
  })

  // The whole point of a scroll axis: there is more canvas to be had, so the box
  // that was placed by hand keeps every pixel of the size it was given.
  it('grows the canvas instead of halving anything when an axis scrolls', () => {
    const full = [{ fx: 0, fy: 0, fw: 1, fh: 1 }]
    const geom = adjacentSlotGeometry(full[0]!, full, b, 'tall', { grow: { y: true } })
    expect(full[0]).toEqual({ fx: 0, fy: 0, fw: 1, fh: 1 })
    expect(geom.fy).toBeGreaterThanOrEqual(1)
  })

  it('works with no anchor at all', () => {
    expect(adjacentSlotGeometry(null, [anchor], b, 'tall')).not.toBeNull()
  })
})

describe('grownSlotGeometry', () => {
  const b = { w: 1200, h: 800 }
  const px = (g: { fx: number; fy: number; fw: number; fh: number }) =>
    ({ x: g.fx * b.w, y: g.fy * b.h, w: g.fw * b.w, h: g.fh * b.h })

  it('appends below everything when the canvas scrolls vertically', () => {
    const full = [{ fx: 0, fy: 0, fw: 1, fh: 1 }]
    const geom = grownSlotGeometry(full[0]!, full, b, 'tall', { y: true })
    expect(px(geom).y).toBeGreaterThanOrEqual(b.h)
    expect(full[0]).toEqual({ fx: 0, fy: 0, fw: 1, fh: 1 })
  })

  it('appends to the right when only the horizontal axis scrolls', () => {
    const full = [{ fx: 0, fy: 0, fw: 1, fh: 1 }]
    const geom = grownSlotGeometry(full[0]!, full, b, 'tall', { x: true })
    expect(px(geom).x).toBeGreaterThanOrEqual(b.w)
    // Nothing was pushed off the visible band on the axis that cannot grow.
    expect(px(geom).y + px(geom).h).toBeLessThanOrEqual(b.h + 0.01)
  })

  it('prefers vertical when both axes scroll — a canvas grows downward', () => {
    const full = [{ fx: 0, fy: 0, fw: 1, fh: 1 }]
    const geom = grownSlotGeometry(full[0]!, full, b, 'tall', { x: true, y: true })
    expect(px(geom).y).toBeGreaterThanOrEqual(b.h)
    expect(px(geom).x + px(geom).w).toBeLessThanOrEqual(b.w + 0.01)
  })

  it('reuses a gap that already exists past the fold before growing further', () => {
    // Full viewport, then a second screenful holding one narrow column: the room
    // beside it is already scrollable, so making the canvas taller would be lazy.
    const widgets = [
      { fx: 0, fy: 0, fw: 1, fh: 1 },
      { fx: 0, fy: 1.05, fw: 0.2, fh: 0.9 }
    ]
    const geom = grownSlotGeometry(null, widgets, b, 'tall', { y: true })
    const r = px(geom)
    expect(r.y + r.h).toBeLessThanOrEqual(widgets[1]!.fy * b.h + widgets[1]!.fh * b.h + 0.01)
    for (const w of widgets) expect(rectsOverlap(r, px(w))).toBe(false)
  })

  it('lands in its anchor’s column so a child stays under its parent', () => {
    const anchor = { fx: 0.6, fy: 0, fw: 0.4, fh: 1 }
    const widgets = [{ fx: 0, fy: 0, fw: 0.6, fh: 1 }, anchor]
    const geom = grownSlotGeometry(anchor, widgets, b, 'tall', { y: true })
    expect(px(geom).x).toBeCloseTo(anchor.fx * b.w, 5)
  })
})

describe('the phone preset', () => {
  // A handset is a SHAPE. Every other preset is a pair of viewport fractions, and
  // those give a different rectangle on every screen — which is exactly what a
  // website widget must not do.
  // The whole handset body (screen + bezel + status line + chin), not the bare
  // screen; read from the preset so a refined handset doesn't strand the test.
  const PHONE = presetAspect('phone')!
  const ratio = (g: { fw: number; fh: number }, b: { w: number; h: number }) =>
    (g.fw * b.w) / (g.fh * b.h)

  it('holds its aspect on a wide canvas and on a tall one', () => {
    for (const b of [{ w: 1600, h: 900 }, { w: 900, h: 1600 }, { w: 1200, h: 800 }]) {
      const one = { fx: 0, fy: 0, fw: 0.5, fh: 0.5 }
      expect(ratio(adjacentSlotGeometry(one, [one], b, 'phone'), b)).toBeCloseTo(PHONE, 2)
    }
  })

  it('keeps the shape on every rung of the ladder, not just the first', () => {
    const b = { w: 1200, h: 800 }
    // Empty canvas (hero), full + scrollable (grown), full + fixed (split): none
    // of the three sizes its own answer from the preset, so all three have to be
    // shaped on the way out.
    const full = () => [{ fx: 0, fy: 0, fw: 1, fh: 1 }]
    expect(ratio(adjacentSlotGeometry(null, [], b, 'phone'), b)).toBeCloseTo(PHONE, 2)
    expect(ratio(adjacentSlotGeometry(null, full(), b, 'phone', { grow: { y: true } }), b))
      .toBeCloseTo(PHONE, 2)
    expect(ratio(adjacentSlotGeometry(null, full(), b, 'phone'), b)).toBeCloseTo(PHONE, 2)
  })

  it('never outgrows the slot it was given — a shaped box cannot start overlapping', () => {
    const b = { w: 1200, h: 800 }
    // One column left free, narrower than the phone's bounding box is wide.
    const widgets = [{ fx: 0, fy: 0, fw: 0.78, fh: 1 }]
    const geom = adjacentSlotGeometry(widgets[0]!, widgets, b, 'phone')
    const r = { x: geom.fx * b.w, y: geom.fy * b.h, w: geom.fw * b.w, h: geom.fh * b.h }
    expect(rectsOverlap(r, { x: 0, y: 0, w: 0.78 * b.w, h: b.h })).toBe(false)
    expect(ratio(geom, b)).toBeCloseTo(PHONE, 2)
  })
})
