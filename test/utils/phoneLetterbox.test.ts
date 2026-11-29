// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { PHONE_REAL_PX, presetAspect } from '~/utils/dashboard/layout'
import { displayAspect, fitAspect, fitHandset, HANDSET, PHONE_ASPECT } from '~/utils/phones/letterbox'

describe('fitAspect', () => {
  it('defaults to the Pixel 8 profile screen (1080×2400)', () => {
    expect(PHONE_ASPECT).toBeCloseTo(9 / 20, 6)
  })

  it('fills an exactly-shaped body', () => {
    const r = fitAspect({ w: 270, h: 600 })
    expect(r).toEqual({ x: 0, y: 0, w: 270, h: 600 })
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

describe('fitHandset', () => {
  it('frames the life-size body exactly: bezel, status line, a 9:20 screen and the chin', () => {
    const { frame, screen } = fitHandset({ w: PHONE_REAL_PX.w, h: PHONE_REAL_PX.h })
    expect(frame.w).toBeLessThanOrEqual(PHONE_REAL_PX.w)
    expect(frame.h).toBeLessThanOrEqual(PHONE_REAL_PX.h)
    expect(PHONE_REAL_PX.w - frame.w).toBeLessThanOrEqual(2)
    expect(screen.x - frame.x).toBe(HANDSET.side)
    expect(screen.y - frame.y).toBe(HANDSET.top)
    expect(frame.y + frame.h - (screen.y + screen.h)).toBe(HANDSET.chin)
    expect(screen.w / screen.h).toBeCloseTo(9 / 20, 2)
  })

  it('agrees, at life size, with the layout preset the box is reshaped to', () => {
    // The chrome is fixed pixels, so the body's aspect drifts with size; the
    // preset describes the life-size handset.
    const { frame } = fitHandset({ w: PHONE_REAL_PX.w, h: PHONE_REAL_PX.h })
    expect(frame.w / frame.h).toBeCloseTo(presetAspect('phone')!, 2)
  })

  it('fills any box with the handset body: no margin, the slack goes to bezel and chin', () => {
    const { frame, screen } = fitHandset({ w: 400, h: 700 })
    expect(frame).toEqual({ x: 0, y: 0, w: 400, h: 700 })
    expect(screen.y).toBe(HANDSET.top)
    expect(screen.x + screen.w).toBeLessThanOrEqual(400 - HANDSET.side)
    expect(screen.y + screen.h).toBeLessThanOrEqual(700 - HANDSET.chin)
  })

  it('takes the real display aspect when the session reports it', () => {
    const { screen } = fitHandset({ w: 400, h: 900 }, displayAspect({ width: 1080, height: 1920 }))
    expect(screen.w / screen.h).toBeCloseTo(9 / 16, 2)
  })

  it('drops the chrome in a box too small for it, showing the screen alone', () => {
    const r = fitHandset({ w: 50, h: 120 })
    expect(r.frame).toEqual(r.screen)
  })

  it('ignores a nonsense display', () => {
    expect(displayAspect({ width: 0, height: 100 })).toBe(PHONE_ASPECT)
    expect(displayAspect(null)).toBe(PHONE_ASPECT)
    expect(displayAspect({ width: 2400, height: 1080 })).toBeCloseTo(9 / 20, 6)
  })
})
