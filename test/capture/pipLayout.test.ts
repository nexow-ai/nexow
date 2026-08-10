// @vitest-environment node
//
// Every frame of a recording is laid out by these functions, so a mistake here is
// baked into the file and only discovered on playback.
//
// The two that carry real bugs:
//  - containRect: the shared surface is whatever shape the user's window is, and
//    the output canvas is fixed for the whole recording. Getting this wrong means
//    a stretched recording, which nobody notices until they publish one.
//  - clampBubbleCentre: the camera circle is a DOM element INSIDE the region being
//    recorded, so a position that escapes the frame is a circle cut in half in the
//    file — and the frame can change size mid-take.

import { describe, it, expect } from 'vitest'
import {
  BUBBLE_SIZES,
  bubbleDiameterFor,
  bubblePlacementAt,
  clampBubbleCentre,
  containRect
} from '~/capture/pipLayout'

describe('containRect', () => {
  it('leaves a matching aspect ratio full-bleed', () => {
    expect(containRect(1920, 1080, 1280, 720)).toEqual({ x: 0, y: 0, width: 1280, height: 720 })
  })

  it('letterboxes a wider source (top and bottom bars)', () => {
    // 21:9 into a 16:9 canvas: full width, centred vertically.
    const fit = containRect(2560, 1080, 1920, 1080)
    expect(fit.width).toBe(1920)
    expect(fit.height).toBeCloseTo(810)
    expect(fit.x).toBe(0)
    expect(fit.y).toBeCloseTo(135)
  })

  it('pillarboxes a taller source (left and right bars)', () => {
    const fit = containRect(1080, 1920, 1920, 1080)
    expect(fit.height).toBe(1080)
    expect(fit.width).toBeCloseTo(607.5)
    expect(fit.y).toBe(0)
    expect(fit.x).toBeCloseTo(656.25)
  })

  it('never crops — the fitted box always stays inside the canvas', () => {
    for (const [w, h] of [[3000, 500], [500, 3000], [1234, 987]] as const) {
      const fit = containRect(w, h, 1920, 1080)
      expect(fit.width).toBeLessThanOrEqual(1920 + 0.001)
      expect(fit.height).toBeLessThanOrEqual(1080 + 0.001)
      expect(fit.x).toBeGreaterThanOrEqual(0)
      expect(fit.y).toBeGreaterThanOrEqual(0)
    }
  })

  it('preserves the source aspect ratio exactly', () => {
    const fit = containRect(1600, 1000, 1920, 1080)
    expect(fit.width / fit.height).toBeCloseTo(1.6)
  })

  it('answers an empty box for degenerate input instead of dividing by zero', () => {
    expect(containRect(0, 1080, 1920, 1080)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
    expect(containRect(1920, 1080, 0, 0)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })
})



// The widget recording puts the bubble wherever the user drags it, inside the
// widget's own body. Those coordinates are NORMALIZED so they survive the widget
// being resized mid-take — which makes "is it still fully inside the frame?" the
// only question that matters, and the one asked repeatedly below.
describe('clampBubbleCentre', () => {
  it('pulls a centre dragged past each edge back inside the frame', () => {
    const w = 800
    const h = 500
    const d = bubbleDiameterFor(w, h, 'md')

    for (const [x, y] of [[-5, 0.5], [5, 0.5], [0.5, -5], [0.5, 5]] as const) {
      const c = clampBubbleCentre({ x, y }, w, h, d)
      const p = bubblePlacementAt(w, h, c, 'md')
      expect(p.rect.x).toBeGreaterThanOrEqual(0)
      expect(p.rect.y).toBeGreaterThanOrEqual(0)
      expect(p.rect.x + p.rect.width).toBeLessThanOrEqual(w)
      expect(p.rect.y + p.rect.height).toBeLessThanOrEqual(h)
    }
  })

  it('leaves a centre that is already comfortably inside alone', () => {
    const c = clampBubbleCentre({ x: 0.5, y: 0.5 }, 800, 500, bubbleDiameterFor(800, 500, 'md'))
    expect(c).toEqual({ x: 0.5, y: 0.5 })
  })

  it('centres rather than crossing over when the frame cannot hold the circle', () => {
    // A widget dragged narrower than its own bubble: the low and high bounds
    // cross, and a naive clamp would return a position outside the frame.
    const c = clampBubbleCentre({ x: 1, y: 1 }, 40, 40, 200)
    expect(c).toEqual({ x: 0.5, y: 0.5 })
  })

  it('survives a garbage centre without producing NaN', () => {
    const c = clampBubbleCentre({ x: Number.NaN, y: Number.POSITIVE_INFINITY }, 800, 500, 80)
    expect(Number.isFinite(c.x)).toBe(true)
    expect(Number.isFinite(c.y)).toBe(true)
  })

  it('answers with a real position for a degenerate frame', () => {
    // A body measured before layout: 0×0. Rendering must not divide by it.
    expect(clampBubbleCentre({ x: 0.9, y: 0.9 }, 0, 0, 0)).toEqual({ x: 0.5, y: 0.5 })
  })
})

describe('bubblePlacementAt', () => {
  it('clamps on the way in, so a stored position can never render out of frame', () => {
    // The bubble's persisted default is {1,1} — deliberately not a renderable
    // position, resolved to the bottom-right corner by this clamp.
    const p = bubblePlacementAt(600, 400, { x: 1, y: 1 }, 'md')
    expect(p.rect.x + p.rect.width).toBeLessThanOrEqual(600)
    expect(p.rect.y + p.rect.height).toBeLessThanOrEqual(400)
    expect(p.rect.x).toBeGreaterThan(300)
    expect(p.rect.y).toBeGreaterThan(200)
  })
})

describe('bubbleDiameterFor', () => {
  it('follows the short edge and never passes a third of it', () => {
    expect(bubbleDiameterFor(3440, 1080, 'md')).toBeCloseTo(bubbleDiameterFor(1920, 1080, 'md'))
    for (const size of BUBBLE_SIZES) {
      expect(bubbleDiameterFor(1920, 1080, size)).toBeLessThanOrEqual(1080 / 3)
    }
  })

  it('gives a tiny widget a bubble it can actually hold', () => {
    // A 120px-tall widget: a third of the short edge, not a fixed pixel size.
    expect(bubbleDiameterFor(300, 120, 'lg')).toBeLessThanOrEqual(120 / 3)
  })
})

