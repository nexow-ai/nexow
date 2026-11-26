import { describe, expect, it } from 'vitest'
import { anchorPoint, connectorCache, connectorRoute, DEFAULT_ROUTE, facingSide, routeBounds, shiftEnd } from '~/utils/dashboard/connectorPath'

const A = { x: 0, y: 0, w: 100, h: 50 }
const B = { x: 300, y: 200, w: 100, h: 50 }

describe('connectorPath', () => {
  it('leaves through the side facing the other box', () => {
    expect(facingSide(A, { x: 500, y: 25 })).toBe('r')
    expect(facingSide(A, { x: 50, y: 500 })).toBe('b')
    expect(facingSide(A, { x: -500, y: 25 })).toBe('l')
    // Normalised by the box: a wide box is left through its bottom for a point below-right.
    expect(facingSide({ x: 0, y: 0, w: 400, h: 20 }, { x: 300, y: 200 })).toBe('b')
  })

  it('anchors on edge midpoints', () => {
    expect(anchorPoint(A, 't')).toEqual({ x: 50, y: 0 })
    expect(anchorPoint(A, 'r')).toEqual({ x: 100, y: 25 })
  })

  it('runs straight between facing sides and puts the label halfway', () => {
    const right = { x: 300, y: 10, w: 100, h: 50 }
    const r = connectorRoute({ rect: A }, { rect: right }, 'straight')
    expect(r.pts).toHaveLength(2)
    expect(r.pts[0]).toEqual(anchorPoint(A, 'r'))
    expect(r.pts[1]).toEqual(anchorPoint(right, 'l'))
    expect(r.mid.x).toBeCloseTo((100 + 300) / 2)
    // B is further below A than beside it, relative to the boxes' size.
    const down = connectorRoute({ rect: A }, { rect: B }, 'straight')
    expect(down.pts[0]).toEqual(anchorPoint(A, 'b'))
    expect(down.pts[1]).toEqual(anchorPoint(B, 't'))
  })

  it('honours an explicit side and a free point', () => {
    const r = connectorRoute({ rect: A, side: 'b' }, { pt: { x: 50, y: 400 } }, 'straight')
    expect(r.pts[0]).toEqual({ x: 50, y: 50 })
    expect(r.pts[1]).toEqual({ x: 50, y: 400 })
  })

  it('elbows with axis-aligned segments only', () => {
    const r = connectorRoute({ rect: A, side: 'r' }, { rect: B, side: 'l' }, 'elbow')
    expect(r.pts).toHaveLength(4)
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1]!, b = r.pts[i]!
      expect(a.x === b.x || a.y === b.y).toBe(true)
    }
    const mixed = connectorRoute({ rect: A, side: 'r' }, { rect: B, side: 't' }, 'elbow')
    expect(mixed.pts).toHaveLength(3)
    expect(mixed.pts[1]).toEqual({ x: anchorPoint(B, 't').x, y: anchorPoint(A, 'r').y })
  })

  it('curves out along each side normal', () => {
    const r = connectorRoute({ rect: A, side: 'r' }, { rect: B, side: 'l' }, 'curve')
    expect(r.d.startsWith('M100,25 C')).toBe(true)
    expect(r.pts[1]!.x).toBeGreaterThan(100)
    expect(r.pts[2]!.x).toBeLessThan(300)
  })

  it('bounds and shifts consistently', () => {
    const r = connectorRoute({ rect: A, side: 'r' }, { rect: B, side: 'l' }, 'elbow')
    const b = routeBounds(r.pts, 10)
    expect(b).toEqual({ x: 90, y: 15, w: 220, h: 220 })
    const local = connectorRoute(shiftEnd({ rect: A, side: 'r' }, b.x, b.y), shiftEnd({ rect: B, side: 'l' }, b.x, b.y), 'elbow')
    expect(local.pts[0]).toEqual({ x: r.pts[0]!.x - b.x, y: r.pts[0]!.y - b.y })
  })
})

describe('connectorCache', () => {
  const size = { w: 1000, h: 500 }
  const boxes = new Map([
    ['a', { fx: 0.1, fy: 0.1, fw: 0.1, fh: 0.1 }],
    ['b', { fx: 0.6, fy: 0.1, fw: 0.1, fh: 0.1 }]
  ])

  it('boxes the route and points the legacy line at the target', () => {
    const c = connectorCache({ from: { id: 'b' }, to: { id: 'a' } }, boxes, size)!
    expect(c.dir).toBe('h')
    // b → a runs right-to-left.
    expect(c.reverse).toBe(true)
    expect(c.fx).toBeLessThan(0.2 + 0.001)
    expect(c.fx + c.fw).toBeGreaterThan(0.6 - 0.001)
  })

  it('is null when unbound or a box is gone', () => {
    expect(connectorCache({}, boxes, size)).toBeNull()
    expect(connectorCache({ from: { id: 'a' }, to: { id: 'gone' } }, boxes, size)).toBeNull()
    expect(connectorCache({ from: { id: 'a' }, to: { x: 0.5, y: 0.9 } }, boxes, size)).not.toBeNull()
  })
})

describe('orthogonal routing (the default)', () => {
  const axisAligned = (pts: Array<{ x: number, y: number }>) => {
    for (let i = 1; i < pts.length; i++) expect(pts[i - 1]!.x === pts[i]!.x || pts[i - 1]!.y === pts[i]!.y).toBe(true)
  }
  const inside = (p: { x: number, y: number }, r: { x: number, y: number, w: number, h: number }) =>
    p.x > r.x + 0.5 && p.x < r.x + r.w - 0.5 && p.y > r.y + 0.5 && p.y < r.y + r.h - 0.5

  it('is the default, with rounded bends', () => {
    expect(DEFAULT_ROUTE).toBe('elbow')
    const r = connectorRoute({ rect: A }, { rect: B })
    axisAligned(r.pts)
    expect(r.d).toMatch(/ Q/)
  })

  it('goes round both boxes when the sides face away from each other', () => {
    // A's right side → B's left side, but B sits to A's LEFT and lower down.
    const left = { x: -300, y: 200, w: 100, h: 50 }
    const r = connectorRoute({ rect: A, side: 'r' }, { rect: left, side: 'l' }, 'elbow')
    axisAligned(r.pts)
    // It leaves A rightwards and enters B from its left…
    expect(r.pts[1]!.x).toBeGreaterThan(100)
    expect(r.pts[r.pts.length - 2]!.x).toBeLessThan(-300)
    // …and no bend sits inside either box.
    for (const p of r.pts.slice(1, -1)) {
      expect(inside(p, A)).toBe(false)
      expect(inside(p, left)).toBe(false)
    }
  })

  it('makes a C round the outer box when both sides face the same way', () => {
    const below = { x: 50, y: 200, w: 300, h: 50 }
    const r = connectorRoute({ rect: A, side: 'r' }, { rect: below, side: 'r' }, 'elbow')
    expect(r.pts).toHaveLength(4)
    expect(r.pts[1]!.x).toBeGreaterThanOrEqual(350 + 20)
  })

  it('uses an L only when its corner is ahead of both ends', () => {
    const ok = connectorRoute({ rect: A, side: 'r' }, { rect: B, side: 't' }, 'elbow')
    expect(ok.pts).toHaveLength(3)
    // B is up-left of where A's right side points: the corner would be behind A.
    const upLeft = { x: -300, y: -300, w: 100, h: 50 }
    const r = connectorRoute({ rect: A, side: 'r' }, { rect: upLeft, side: 'b' }, 'elbow')
    axisAligned(r.pts)
    expect(r.pts.length).toBeGreaterThan(3)
    expect(r.pts[1]!.x).toBeGreaterThan(100)
  })

  it('never keeps a point that is not a bend', () => {
    const r = connectorRoute({ rect: A, side: 'r' }, { rect: { x: 300, y: 0, w: 100, h: 50 }, side: 'l' }, 'elbow')
    expect(r.pts).toHaveLength(2)
  })
})
