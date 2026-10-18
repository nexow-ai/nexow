// @vitest-environment node
//
// Pure geometry for the harness radial: evenly-spaced points on a circle in the
// 0–100 space, first node at the top, going clockwise. The SVG connectors and the
// HTML node overlay both read these coordinates, so a regression here would visibly
// misalign the rings/lines from the nodes.

import { describe, it, expect } from 'vitest'
import { harnessPositions, RADIAL_CENTER, RADIAL_RADIUS } from '~/utils/links/radial'

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps

describe('harnessPositions', () => {
  it('returns [] for n <= 0', () => {
    expect(harnessPositions(0)).toEqual([])
    expect(harnessPositions(-3)).toEqual([])
  })

  it('places n points and indexes them 0..n-1', () => {
    const pts = harnessPositions(6)
    expect(pts).toHaveLength(6)
    expect(pts.map((p) => p.index)).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('puts the first node straight up (top of the circle)', () => {
    const [first] = harnessPositions(6)
    expect(near(first!.x, RADIAL_CENTER)).toBe(true)
    expect(near(first!.y, RADIAL_CENTER - RADIAL_RADIUS)).toBe(true)
  })

  it('spaces nodes evenly (equidistant from center, 60° apart for n=6)', () => {
    const pts = harnessPositions(6)
    for (const p of pts) {
      const dist = Math.hypot(p.x - RADIAL_CENTER, p.y - RADIAL_CENTER)
      expect(near(dist, RADIAL_RADIUS, 1e-9)).toBe(true)
    }
    // Second node is 60° clockwise from top.
    const second = pts[1]!
    expect(near(second.x, RADIAL_CENTER + RADIAL_RADIUS * Math.cos(-Math.PI / 2 + Math.PI / 3))).toBe(true)
    expect(near(second.y, RADIAL_CENTER + RADIAL_RADIUS * Math.sin(-Math.PI / 2 + Math.PI / 3))).toBe(true)
  })

  it('honours custom radius / center overrides', () => {
    const [first] = harnessPositions(4, 10, 0)
    expect(near(first!.x, 0)).toBe(true)
    expect(near(first!.y, -10)).toBe(true)
  })
})
