// The canvas zoom scalar. Small enough to read in one sitting, and worth
// pinning: it is the one value that stands between a corrupted `zoom` in a
// replicated screen doc and a canvas nobody can see.

import { describe, it, expect } from 'vitest'
import {
  CANVAS_ZOOM_DEFAULT,
  CANVAS_ZOOM_MAX,
  CANVAS_ZOOM_MIN,
  CANVAS_ZOOM_STEP,
  clampCanvasZoom,
  fitView,
  steppedCanvasZoom
} from '~/utils/dashboard/zoom'

describe('clampCanvasZoom', () => {
  it('reads anything unusable as 100%', () => {
    // A screen written before zoom existed has no field at all, and a doc that
    // arrives over sync is only as trustworthy as the device that wrote it.
    for (const bad of [undefined, null, 'big', NaN, Infinity, 0, -1, {}]) {
      expect(clampCanvasZoom(bad)).toBe(CANVAS_ZOOM_DEFAULT)
    }
  })

  it('holds the range', () => {
    expect(clampCanvasZoom(10)).toBe(CANVAS_ZOOM_MAX)
    expect(clampCanvasZoom(0.01)).toBe(CANVAS_ZOOM_MIN)
  })

  it('snaps to the 5% grid, so repeated steps cannot drift', () => {
    expect(clampCanvasZoom(0.8300000000000001)).toBe(0.85)
    expect(clampCanvasZoom(1.21)).toBe(1.2)
    expect(clampCanvasZoom(0.12)).toBe(0.1)
  })
})

describe('steppedCanvasZoom', () => {
  it('moves one step per press', () => {
    expect(steppedCanvasZoom(1, 1)).toBe(1 + CANVAS_ZOOM_STEP)
    expect(steppedCanvasZoom(1, -1)).toBe(Number((1 - CANVAS_ZOOM_STEP).toFixed(2)))
  })

  it('stops at the ends instead of wrapping or drifting', () => {
    expect(steppedCanvasZoom(CANVAS_ZOOM_MAX, 1)).toBe(CANVAS_ZOOM_MAX)
    expect(steppedCanvasZoom(CANVAS_ZOOM_MIN, -1)).toBe(CANVAS_ZOOM_MIN)
  })

  it('walks the whole range in float-free steps', () => {
    // 0.1 steps in binary floating point are the classic way to end up at
    // 0.30000000000000004 and never equal the minimum again.
    let z: number = CANVAS_ZOOM_MAX
    const seen: number[] = [z]
    for (let i = 0; i < 50 && z > CANVAS_ZOOM_MIN; i++) {
      z = steppedCanvasZoom(z, -1)
      seen.push(z)
    }
    expect(z).toBe(CANVAS_ZOOM_MIN)
    expect(seen).toContain(CANVAS_ZOOM_DEFAULT)
    for (const v of seen) expect(Number(v.toFixed(2))).toBe(v)
  })
})

describe('fitView', () => {
  const vp = { w: 1000, h: 500 }

  it('frames a far-away cluster by zooming out and scrolling to it', () => {
    // Two viewports to the right and one down, two viewports wide.
    const v = fitView([{ fx: 2, fy: 1, fw: 2, fh: 1 }], vp)!
    expect(v.zoom).toBeLessThanOrEqual(0.5)
    expect(v.zoom).toBeGreaterThanOrEqual(0.4)
    // The box's left edge lands inside the viewport, its right edge too.
    const left = 2000 * v.zoom - v.left
    const right = 4000 * v.zoom - v.left
    expect(left).toBeGreaterThanOrEqual(0)
    expect(right).toBeLessThanOrEqual(vp.w)
  })

  it('zooms in on a small box, capped at the max', () => {
    const v = fitView([{ fx: 0.5, fy: 0.5, fw: 0.001, fh: 0.001 }], vp)!
    expect(v.zoom).toBe(CANVAS_ZOOM_MAX)
  })

  it('is null with nothing to frame or no viewport', () => {
    expect(fitView([], vp)).toBeNull()
    expect(fitView([{ fx: 0, fy: 0, fw: 1, fh: 1 }], { w: 0, h: 0 })).toBeNull()
  })
})
