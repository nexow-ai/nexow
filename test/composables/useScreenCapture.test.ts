// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  scaleCaptureDimensions,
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
  })

  it('caps an ultrawide desktop pick', () => {
    const out = scaleCaptureDimensions(5120, 1440)
    expect(out.width * out.height).toBeLessThanOrEqual(SCREEN_CAPTURE_MAX_PIXELS)
    expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(SCREEN_CAPTURE_MAX_EDGE)
  })
})
