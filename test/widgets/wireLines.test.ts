import { describe, it, expect } from 'vitest'
import { edgeSegment, wireDirection, WIRE_EDGE_GAP } from '~/widgets/wireLines'

describe('wireDirection', () => {
  it('reads A → B from a wire that only listens on A', () => {
    const code = "export function connect(ctx){ ctx.fromA('symbol', s => ctx.toB('symbol', s)) }"
    expect(wireDirection(code, true)).toEqual({ ab: true, ba: false })
  })

  it('reads both ways from a wire that listens on both sides', () => {
    const code = `export function connect(ctx){
      ctx.fromA('symbol', s => ctx.toB('symbol', s))
      ctx.fromB('timeframe', t => ctx.toA('timeframe', t))
    }`
    expect(wireDirection(code, false)).toEqual({ ab: true, ba: true })
  })

  it('reads B → A alone', () => {
    expect(wireDirection("ctx.fromB('x', v => ctx.toA('x', v))", false)).toEqual({ ab: false, ba: true })
  })

  // A computed topic hides which side a call is on; the wire's own setting is what it
  // was generated for.
  it('falls back to the bidirectional setting when it cannot tell', () => {
    expect(wireDirection('ctx.fromA(name, v => ctx.toB(name, v))', true)).toEqual({ ab: true, ba: true })
    expect(wireDirection('export function connect(){}', false)).toEqual({ ab: true, ba: false })
  })
})

describe('edgeSegment', () => {
  const a = { x: 0, y: 0, w: 100, h: 100 }

  it('runs from one box edge to the other, a gap short of each', () => {
    const seg = edgeSegment(a, { x: 300, y: 0, w: 100, h: 100 })
    expect(seg).toEqual({ x1: 100 + WIRE_EDGE_GAP, y1: 50, x2: 300 - WIRE_EDGE_GAP, y2: 50 })
  })

  it('leaves through the side the centre line reaches first', () => {
    // Straight below: out of A's bottom, into B's top.
    const seg = edgeSegment(a, { x: 0, y: 400, w: 100, h: 100 })!
    expect(seg.y1).toBeCloseTo(100 + WIRE_EDGE_GAP)
    expect(seg.y2).toBeCloseTo(400 - WIRE_EDGE_GAP)
    expect(seg.x1).toBeCloseTo(50)
  })

  it('handles boxes of different sizes on a diagonal', () => {
    const seg = edgeSegment({ x: 0, y: 0, w: 200, h: 100 }, { x: 400, y: 300, w: 100, h: 100 })!
    // Both ends lie on the centre line, outside both boxes.
    const onLine = (x: number, y: number) => Math.abs((y - 50) * (450 - 100) - (x - 100) * (350 - 50)) < 1e-6
    expect(onLine(seg.x1, seg.y1) && onLine(seg.x2, seg.y2)).toBe(true)
    expect(seg.x1 > 200 || seg.y1 > 100).toBe(true)
    expect(seg.x2 < 400 || seg.y2 < 300).toBe(true)
  })

  it('draws nothing between overlapping boxes, or boxes that only meet at a corner', () => {
    expect(edgeSegment(a, { x: 50, y: 50, w: 100, h: 100 })).toBeNull()
    expect(edgeSegment(a, { x: 100, y: 100, w: 100, h: 100 })).toBeNull()
    expect(edgeSegment(a, a)).toBeNull()
  })

  // An auto-laid-out screen is tiled with no gaps: without a seam, every wire between
  // neighbours there was invisible.
  describe('neighbours', () => {
    it('puts a side-by-side pair on their shared border, pointing A → B', () => {
      const seg = edgeSegment(a, { x: 100, y: 0, w: 100, h: 100 })!
      expect(seg.seam).toBe(true)
      expect((seg.x1 + seg.x2) / 2).toBe(100)
      expect(seg.x2).toBeGreaterThan(seg.x1)
      // A third of the way down the shared run — the middle is the resize grip's.
      expect(seg.y1).toBeCloseTo(100 / 3)
      expect(seg.y2).toBe(seg.y1)
    })

    it('points back toward A when B is on its left', () => {
      const seg = edgeSegment(a, { x: -100, y: 0, w: 100, h: 100 })!
      expect(seg.seam).toBe(true)
      expect(seg.x2).toBeLessThan(seg.x1)
    })

    it('puts a stacked pair on the border between them, a third along their shared run', () => {
      const seg = edgeSegment(a, { x: 40, y: 104, w: 200, h: 100 })!
      expect(seg.seam).toBe(true)
      expect((seg.y1 + seg.y2) / 2).toBe(102)
      expect(seg.y2).toBeGreaterThan(seg.y1)
      // Shared run is x 40..100.
      expect(seg.x1).toBeCloseTo(40 + 60 / 3)
    })

    it('treats a hair of overlap from rounding as touching', () => {
      expect(edgeSegment(a, { x: 99, y: 0, w: 100, h: 100 })?.seam).toBe(true)
    })

    it('needs a real stretch of shared border to sit on', () => {
      expect(edgeSegment(a, { x: 100, y: 90, w: 100, h: 100 })).toBeNull()
    })
  })
})
