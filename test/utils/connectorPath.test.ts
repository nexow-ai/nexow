import { describe, expect, it } from 'vitest'
import { anchorPoint, connectorCache, connectorRoute, DEFAULT_ROUTE, facingSide, routeBounds, routeConnector, shiftRoute, type Pt, type PxRect } from '~/utils/dashboard/connectorPath'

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
    const local = shiftRoute(r, 'elbow', -b.x, -b.y)
    expect(local.pts[0]).toEqual({ x: r.pts[0]!.x - b.x, y: r.pts[0]!.y - b.y })
    expect(local.d).toBe(connectorRoute({ rect: { ...A, x: A.x - b.x, y: A.y - b.y }, side: 'r' }, { rect: { ...B, x: B.x - b.x, y: B.y - b.y }, side: 'l' }, 'elbow').d)
  })
})

/** Does any leg of `pts` pass through `r`? */
const crosses = (pts: Pt[], r: PxRect) => pts.some((p, i) => {
  if (!i) return false
  const a = pts[i - 1]!
  return Math.max(a.x, p.x) > r.x && Math.min(a.x, p.x) < r.x + r.w && Math.max(a.y, p.y) > r.y && Math.min(a.y, p.y) < r.y + r.h
})

describe('routing round obstacles', () => {
  const L = { x: 0, y: 100, w: 100, h: 50 }
  const R = { x: 500, y: 100, w: 100, h: 50 }
  const wall = { x: 250, y: 60, w: 60, h: 130 }

  it('keeps the plain elbow when nothing is in the way', () => {
    const r = connectorRoute({ rect: L, side: 'r' }, { rect: R, side: 'l' }, 'elbow', [{ x: 250, y: 400, w: 50, h: 50 }])
    expect(r.pts).toEqual([anchorPoint(L, 'r'), anchorPoint(R, 'l')])
  })

  it('goes round a box between the ends, orthogonally, ending where it should', () => {
    const r = connectorRoute({ rect: L, side: 'r' }, { rect: R, side: 'l' }, 'elbow', [wall])
    expect(crosses(r.pts, wall)).toBe(false)
    expect(r.pts[0]).toEqual(anchorPoint(L, 'r'))
    expect(r.pts[r.pts.length - 1]).toEqual(anchorPoint(R, 'l'))
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1]!, b = r.pts[i]!
      expect(a.x === b.x || a.y === b.y).toBe(true)
    }
    // And not through its own boxes either.
    expect(crosses(r.pts.slice(1, -1), L)).toBe(false)
    expect(crosses(r.pts.slice(1, -1), R)).toBe(false)
  })

  it('threads a row of boxes', () => {
    const row = [0, 1, 2].map((i) => ({ x: 180 + i * 110, y: 40 + (i % 2) * 60, w: 60, h: 110 }))
    const r = connectorRoute({ rect: L, side: 'r' }, { rect: R, side: 'l' }, 'elbow', row)
    for (const b of row) expect(crosses(r.pts, b)).toBe(false)
  })

  it('still goes round a box hard by an end (inside the usual clearance)', () => {
    const near = [{ x: 125, y: 90, w: 50, h: 90 }, { x: 445, y: 80, w: 30, h: 90 }]
    const r = connectorRoute({ rect: L, side: 'r' }, { rect: R, side: 'l' }, 'elbow', near)
    for (const b of near) expect(crosses(r.pts, b)).toBe(false)
  })

  it('leaves straight and curved connectors alone', () => {
    expect(connectorRoute({ rect: L, side: 'r' }, { rect: R, side: 'l' }, 'straight', [wall]).pts).toHaveLength(2)
  })

  it('routes a bound connector round solid board boxes, over frames and text', () => {
    const size = { w: 1000, h: 1000 }
    const frac = (r: PxRect, kind?: string) => ({ fx: r.x / 1000, fy: r.y / 1000, fw: r.w / 1000, fh: r.h / 1000, ...(kind ? { kind } : {}) })
    const el = { id: 'c', from: { id: 'l' }, to: { id: 'r' } }
    const run = (kind?: string) => routeConnector(el, new Map([['l', frac(L)], ['r', frac(R)], ['w', frac(wall, kind)]]), size)!.pts
    expect(crosses(run('note'), wall)).toBe(false)
    expect(crosses(run(), wall)).toBe(false) // a widget
    expect(run('frame')).toHaveLength(2)
    expect(run('text')).toHaveLength(2)
    // A box that holds an end (a group round it) is never an obstacle.
    const around = { x: -20, y: 80, w: 200, h: 100 }
    expect(routeConnector(el, new Map([['l', frac(L)], ['r', frac(R)], ['g', frac(around)]]), size)!.pts).toHaveLength(2)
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

describe('fanning out shared sides', () => {
  it('spreads the ends sharing a side, ordered by where they come from', async () => {
    const { connectorPorts } = await import('~/utils/dashboard/connectorPath')
    const size = { w: 1000, h: 1000 }
    const boxes = new Map([
      ['hub', { fx: 0.4, fy: 0.6, fw: 0.2, fh: 0.1 }],
      ['l', { fx: 0.1, fy: 0.1, fw: 0.1, fh: 0.1 }],
      ['m', { fx: 0.45, fy: 0.1, fw: 0.1, fh: 0.1 }],
      ['r', { fx: 0.8, fy: 0.1, fw: 0.1, fh: 0.1 }]
    ])
    const els = [
      { id: 'c2', from: { id: 'r' }, to: { id: 'hub', side: 't' as const } },
      { id: 'c1', from: { id: 'l' }, to: { id: 'hub', side: 't' as const } },
      { id: 'c3', from: { id: 'm' }, to: { id: 'hub', side: 't' as const } }
    ]
    const ports = connectorPorts(els, boxes, size)
    expect(ports.get('c1')!.to!).toBeLessThan(ports.get('c3')!.to!)
    expect(ports.get('c3')!.to!).toBeCloseTo(0)
    expect(ports.get('c2')!.to!).toBeGreaterThan(0)
    // A lone end keeps the middle.
    expect(ports.get('c1')!.from).toBeUndefined()
    const r1 = routeConnector(els[1]!, boxes, size, ports.get('c1'))!
    expect(r1.pts[r1.pts.length - 1]!.x).toBeLessThan(500)
  })
})
