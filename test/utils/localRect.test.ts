// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { localFrame } from '~/utils/localRect'

function host(layout: { w: number, h: number }, visual: {
  w: number
  h: number
  left?: number
  top?: number
}) {
  const left = visual.left ?? 0
  const top = visual.top ?? 0
  return {
    offsetWidth: layout.w,
    offsetHeight: layout.h,
    getBoundingClientRect: () => ({
      x: left,
      y: top,
      left,
      top,
      right: left + visual.w,
      bottom: top + visual.h,
      width: visual.w,
      height: visual.h,
      toJSON: () => ({})
    })
  }
}

describe('localFrame', () => {
  it('is a 1:1 map when layout and visual sizes match', () => {
    const frame = localFrame(host({ w: 1000, h: 800 }, { w: 1000, h: 800, left: 10, top: 20 }))
    expect(frame.width).toBe(1000)
    expect(frame.height).toBe(800)
    expect(frame.rel({
      x: 110, y: 60, left: 110, top: 60, right: 310, bottom: 100, width: 200, height: 40, toJSON: () => ({})
    })).toEqual({ left: 100, right: 300, top: 40, bottom: 80 })
    expect(frame.len(6)).toBe(6)
  })

  it('undoes CSS zoom so SVG user units stay in layout pixels', () => {
    // html { zoom: 1.5 } — getBoundingClientRect is 1.5×, offsetWidth is not.
    const frame = localFrame(host({ w: 1000, h: 800 }, { w: 1500, h: 1200 }))
    expect(frame.width).toBe(1000)
    expect(frame.height).toBe(800)
    // A tab 80px from the host's left in layout space sits at 120 visual px.
    expect(frame.rel({
      x: 120, y: 12, left: 120, top: 12, right: 300, bottom: 42, width: 180, height: 30, toJSON: () => ({})
    })).toEqual({ left: 80, right: 200, top: 8, bottom: 28 })
    expect(frame.len(9)).toBe(6)
  })

  it('falls back to visual pixels when layout size is zero (unmeasured / test stubs)', () => {
    const frame = localFrame(host({ w: 0, h: 0 }, { w: 100, h: 30 }))
    expect(frame.width).toBe(100)
    expect(frame.height).toBe(30)
    expect(frame.len(8)).toBe(8)
  })
})
