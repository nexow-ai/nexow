// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { clampView, fitScale, fitView, panBy, wheelFactor, zoomLimits, zoomTo } from '~/files/zoomView'

const BOX = { w: 800, h: 600 }
const PHOTO = { w: 4000, h: 2000 }

describe('zoom view', () => {
  it('fits the content, centred', () => {
    expect(fitScale(BOX, PHOTO)).toBe(0.2)
    expect(fitView(BOX, PHOTO)).toEqual({ scale: 0.2, x: 0, y: 100 })
    // Small content scales up to fill the box.
    expect(fitView(BOX, { w: 100, h: 100 })).toEqual({ scale: 6, x: 100, y: 0 })
    expect(fitScale({ w: 0, h: 0 }, PHOTO)).toBe(1)
  })

  it('zooms from fit (or 100% for small content) to 8×', () => {
    expect(zoomLimits(BOX, PHOTO)).toEqual({ min: 0.2, max: 8 })
    expect(zoomLimits(BOX, { w: 100, h: 100 })).toEqual({ min: 1, max: 48 })
  })

  it('keeps the point under the cursor still while zooming', () => {
    const v = fitView(BOX, PHOTO)
    const at = { x: 600, y: 300 }
    const contentPoint = { x: (at.x - v.x) / v.scale, y: (at.y - v.y) / v.scale }
    const z = zoomTo(v, 1, at, BOX, PHOTO)
    expect(z.scale).toBe(1)
    expect((at.x - z.x) / z.scale).toBeCloseTo(contentPoint.x)
    expect((at.y - z.y) / z.scale).toBeCloseTo(contentPoint.y)
  })

  it('clamps the scale to its limits', () => {
    const v = fitView(BOX, PHOTO)
    expect(zoomTo(v, 0.01, { x: 0, y: 0 }, BOX, PHOTO).scale).toBe(0.2)
    expect(zoomTo(v, 100, { x: 0, y: 0 }, BOX, PHOTO).scale).toBe(8)
  })

  it('pans without leaving a gap at an edge, and centres a small axis', () => {
    const v = { scale: 1, x: 0, y: 0 }
    expect(panBy(v, { x: 100, y: 100 }, BOX, PHOTO)).toEqual({ scale: 1, x: 0, y: 0 })
    expect(panBy(v, { x: -99999, y: -99999 }, BOX, PHOTO)).toEqual({ scale: 1, x: -3200, y: -1400 })
    // At 0.25 the photo is 1000×500: wider than the box, shorter than it.
    expect(clampView({ scale: 0.25, x: 50, y: 7 }, BOX, PHOTO)).toEqual({ scale: 0.25, x: 0, y: 50 })
  })

  it('turns wheel deltas into gentle zoom factors', () => {
    expect(wheelFactor(-100, 0, false)).toBeGreaterThan(1)
    expect(wheelFactor(100, 0, false)).toBeLessThan(1)
    expect(wheelFactor(100, 0, false) * wheelFactor(-100, 0, false)).toBeCloseTo(1)
    // Line-mode deltas (Firefox mice) are scaled to pixels; huge deltas are capped.
    expect(wheelFactor(3, 1, false)).toBeCloseTo(wheelFactor(48, 0, false))
    expect(wheelFactor(100000, 0, false)).toBeCloseTo(wheelFactor(200, 0, false))
    expect(wheelFactor(-10, 0, true)).toBeGreaterThan(wheelFactor(-10, 0, false))
  })
})
