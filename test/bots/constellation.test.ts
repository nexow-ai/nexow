// @vitest-environment node
//
// The living-constellation geometry. The load-bearing guarantee is APPEND-STABILITY:
// a bot's position is a pure function of its index, so adding a bot must never move
// the ones already placed (status drives aura, never position — see constellation.ts).
// Plus the basics: everything stays inside the 0–100 box, the oldest bot anchors the
// center, and no two nodes coincide for realistic fleet sizes.

import { describe, it, expect } from 'vitest'
import {
  constellationLayout,
  constellationNodeScale,
  pulseDurationMs,
  CONSTELLATION_CENTER
} from '~/bots/constellation'

const ids = (n: number) => Array.from({ length: n }, (_, i) => `bot-${i}`)

function minPairwiseDistance(pts: { x: number; y: number }[]): number {
  let min = Infinity
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const dx = pts[i]!.x - pts[j]!.x
      const dy = pts[i]!.y - pts[j]!.y
      const d = Math.hypot(dx, dy)
      if (d < min) min = d
    }
  }
  return min
}

describe('constellationLayout', () => {
  it('is deterministic', () => {
    expect(constellationLayout(ids(12))).toEqual(constellationLayout(ids(12)))
  })

  it('centers the single bot', () => {
    expect(constellationLayout(ids(1))).toEqual([
      { id: 'bot-0', index: 0, x: CONSTELLATION_CENTER, y: CONSTELLATION_CENTER, ringT: 0 }
    ])
  })

  it('anchors the oldest bot (index 0) at the center for any fleet size', () => {
    for (const n of [2, 5, 20, 50]) {
      const p0 = constellationLayout(ids(n))[0]!
      expect(p0.x).toBeCloseTo(CONSTELLATION_CENTER)
      expect(p0.y).toBeCloseTo(CONSTELLATION_CENTER)
      expect(p0.ringT).toBe(0)
    }
  })

  it('keeps every node inside the 0–100 box for 1..50 bots', () => {
    for (const n of [1, 5, 20, 50]) {
      for (const p of constellationLayout(ids(n))) {
        expect(p.x).toBeGreaterThanOrEqual(0)
        expect(p.x).toBeLessThanOrEqual(100)
        expect(p.y).toBeGreaterThanOrEqual(0)
        expect(p.y).toBeLessThanOrEqual(100)
        expect(p.ringT).toBeGreaterThanOrEqual(0)
        expect(p.ringT).toBeLessThan(1)
      }
    }
  })

  it('is append-stable: adding a bot never moves the existing ones', () => {
    const before = constellationLayout(ids(20))
    const after = constellationLayout(ids(21))
    expect(after.slice(0, 20)).toEqual(before)
  })

  it('keeps nodes from coinciding for realistic fleets (n ≤ 50)', () => {
    for (const n of [5, 12, 20, 50]) {
      expect(minPairwiseDistance(constellationLayout(ids(n)))).toBeGreaterThan(2)
    }
  })
})

describe('constellationNodeScale', () => {
  it('is full size for small fleets and shrinks toward a floor for large ones', () => {
    expect(constellationNodeScale(1)).toBe(1)
    expect(constellationNodeScale(8)).toBe(1)
    expect(constellationNodeScale(100)).toBe(0.58)
    const mid = constellationNodeScale(24)
    expect(mid).toBeLessThan(1)
    expect(mid).toBeGreaterThan(0.58)
  })
})

describe('pulseDurationMs', () => {
  it('pulses faster for short cadences than long ones', () => {
    const fast = pulseDurationMs(5 * 60_000) // 5m
    const slow = pulseDurationMs(24 * 60 * 60_000) // 1d
    expect(fast).toBeLessThan(slow)
    expect(fast).toBeGreaterThanOrEqual(2000)
    expect(slow).toBeLessThanOrEqual(8000)
  })

  it('falls back to a calm default when unschedulable', () => {
    expect(pulseDurationMs(null)).toBe(6000)
    expect(pulseDurationMs(0)).toBe(6000)
  })
})
