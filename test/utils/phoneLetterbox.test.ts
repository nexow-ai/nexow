// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { fitAspect, PHONE_ASPECT } from '~/utils/phones/letterbox'

describe('fitAspect', () => {
  it('uses the handset aspect from the layout preset', () => {
    expect(PHONE_ASPECT).toBeCloseTo(9 / 19.5, 6)
  })

  it('fills an exactly-shaped body', () => {
    const r = fitAspect({ w: 270, h: 585 })
    expect(r).toEqual({ x: 0, y: 0, w: 270, h: 585 })
  })

  it('is height-limited in a wide body and centred horizontally', () => {
    const r = fitAspect({ w: 800, h: 400 })
    expect(r.h).toBe(400)
    expect(r.w).toBe(Math.floor(400 * PHONE_ASPECT))
    expect(r.x).toBe(Math.floor((800 - r.w) / 2))
    expect(r.y).toBe(0)
  })

  it('is width-limited in a tall body and centred vertically', () => {
    const r = fitAspect({ w: 200, h: 900 })
    expect(r.w).toBe(200)
    expect(r.h).toBe(Math.floor(200 / PHONE_ASPECT))
    expect(r.x).toBe(0)
    expect(r.y).toBe(Math.floor((900 - r.h) / 2))
  })

  it('never exceeds the body on either axis, on whole pixels', () => {
    for (const box of [{ w: 333.7, h: 777.2 }, { w: 1000, h: 50 }, { w: 51, h: 1000 }]) {
      const r = fitAspect(box)
      expect(r.w).toBeLessThanOrEqual(Math.floor(box.w))
      expect(r.h).toBeLessThanOrEqual(Math.floor(box.h))
      expect(Number.isInteger(r.w) && Number.isInteger(r.h) && Number.isInteger(r.x) && Number.isInteger(r.y)).toBe(true)
      expect(Math.abs(r.w / r.h - PHONE_ASPECT)).toBeLessThan(0.02)
    }
  })

  it('answers zero for an empty box', () => {
    expect(fitAspect({ w: 0, h: 400 })).toEqual({ x: 0, y: 0, w: 0, h: 0 })
    expect(fitAspect({ w: 400, h: 0 })).toEqual({ x: 0, y: 0, w: 0, h: 0 })
  })
})
