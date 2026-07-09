// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  scaleCaptureDimensions,
  normalizeCropRegion,
  SCREEN_CAPTURE_MAX_EDGE,
  SCREEN_CAPTURE_MAX_PIXELS
} from '~/composables/ui-chrome/useScreenCapture'

describe('scaleCaptureDimensions', () => {
  it('leaves small captures unchanged', () => {
    expect(scaleCaptureDimensions(800, 600)).toEqual({ width: 800, height: 600 })
  })

  it('caps an oversized 4K frame', () => {
    const out = scaleCaptureDimensions(3840, 2160)
    expect(out.width * out.height).toBeLessThanOrEqual(SCREEN_CAPTURE_MAX_PIXELS)
    expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(SCREEN_CAPTURE_MAX_EDGE)
    expect(out.width).toBe(1280)
    expect(out.height).toBe(720)
  })

  it('caps an ultrawide desktop pick', () => {
    const out = scaleCaptureDimensions(5120, 1440)
    expect(out.width * out.height).toBeLessThanOrEqual(SCREEN_CAPTURE_MAX_PIXELS)
    expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(SCREEN_CAPTURE_MAX_EDGE)
  })
})

describe('normalizeCropRegion', () => {
  it('accepts a valid in-bounds crop', () => {
    expect(normalizeCropRegion(800, 600, { x: 10, y: 20, width: 100, height: 80 })).toEqual({
      x: 10,
      y: 20,
      width: 100,
      height: 80
    })
  })

  it('rejects tiny selections', () => {
    expect(normalizeCropRegion(800, 600, { x: 0, y: 0, width: 4, height: 40 })).toBeNull()
  })

  it('clamps to the image edge', () => {
    expect(normalizeCropRegion(800, 600, { x: 750, y: 550, width: 100, height: 100 })).toEqual({
      x: 750,
      y: 550,
      width: 50,
      height: 50
    })
  })
})
