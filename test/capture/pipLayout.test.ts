// @vitest-environment node
//
// Every frame of a recording is laid out by these three functions, so a mistake
// here is baked into the file and only discovered on playback.
//
// The two that carry real bugs:
//  - containRect: the shared surface is whatever shape the user's window is, and
//    the output canvas is fixed for the whole recording. Getting this wrong means
//    a stretched recording, which nobody notices until they publish one.
//  - cameraSourceRect: webcams hand back 4:3 or 16:9, never square. Drawing that
//    straight into a circular clip squashes the person's face.

import { describe, it, expect } from 'vitest'
import {
  BUBBLE_CORNERS,
  BUBBLE_SIZES,
  bubbleDiameterFor,
  bubblePlacement,
  bubblePlacementAt,
  cameraSourceRect,
  clampBubbleCentre,
  containRect,
  cornerCentre,
  nextCorner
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

describe('cameraSourceRect', () => {
  it('centre-crops a 4:3 webcam to a square', () => {
    expect(cameraSourceRect(640, 480)).toEqual({ x: 80, y: 0, width: 480, height: 480 })
  })

  it('centre-crops a 16:9 webcam to a square', () => {
    expect(cameraSourceRect(1280, 720)).toEqual({ x: 280, y: 0, width: 720, height: 720 })
  })

  it('crops vertically for a portrait feed', () => {
    expect(cameraSourceRect(480, 640)).toEqual({ x: 0, y: 80, width: 480, height: 480 })
  })

  it('leaves an already-square feed alone', () => {
    expect(cameraSourceRect(500, 500)).toEqual({ x: 0, y: 0, width: 500, height: 500 })
  })

  it('answers an empty box before the first frame lands (videoWidth is 0)', () => {
    expect(cameraSourceRect(0, 0)).toEqual({ x: 0, y: 0, width: 0, height: 0 })
  })
})

describe('bubblePlacement', () => {
  it('puts the bubble in the requested corner', () => {
    const br = bubblePlacement(1920, 1080, 'bottom-right', 'md')
    const tl = bubblePlacement(1920, 1080, 'top-left', 'md')
    expect(br.rect.x).toBeGreaterThan(960)
    expect(br.rect.y).toBeGreaterThan(540)
    expect(tl.rect.x).toBeLessThan(960)
    expect(tl.rect.y).toBeLessThan(540)
  })

  it('keeps the whole bubble inside the frame, in every corner and size', () => {
    for (const corner of BUBBLE_CORNERS) {
      for (const size of ['sm', 'md', 'lg'] as const) {
        const p = bubblePlacement(1920, 1080, corner, size)
        expect(p.rect.x).toBeGreaterThanOrEqual(0)
        expect(p.rect.y).toBeGreaterThanOrEqual(0)
        expect(p.rect.x + p.rect.width).toBeLessThanOrEqual(1920)
        expect(p.rect.y + p.rect.height).toBeLessThanOrEqual(1080)
      }
    }
  })

  it('scales with the SHORT edge, so an ultrawide does not get a huge bubble', () => {
    // Same height, very different width: the bubble should be the same size.
    const wide = bubblePlacement(3440, 1080, 'bottom-right', 'md')
    const normal = bubblePlacement(1920, 1080, 'bottom-right', 'md')
    expect(wide.rect.width).toBeCloseTo(normal.rect.width)
  })

  it('orders the sizes and never exceeds a third of the frame', () => {
    const sm = bubblePlacement(1920, 1080, 'bottom-right', 'sm').rect.width
    const md = bubblePlacement(1920, 1080, 'bottom-right', 'md').rect.width
    const lg = bubblePlacement(1920, 1080, 'bottom-right', 'lg').rect.width
    expect(sm).toBeLessThan(md)
    expect(md).toBeLessThan(lg)
    expect(lg).toBeLessThanOrEqual(1080 / 3)
  })

  it('reports a centre and radius consistent with its rect', () => {
    const p = bubblePlacement(1280, 720, 'top-right', 'lg')
    expect(p.cx).toBeCloseTo(p.rect.x + p.rect.width / 2)
    expect(p.cy).toBeCloseTo(p.rect.y + p.rect.height / 2)
    expect(p.radius).toBeCloseTo(p.rect.width / 2)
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
  it('agrees with bubblePlacement when handed that corner’s own centre', () => {
    // The two placement modes share one definition of "inset from the edge";
    // this is the assertion that keeps them from drifting apart.
    for (const corner of BUBBLE_CORNERS) {
      for (const size of BUBBLE_SIZES) {
        const d = bubbleDiameterFor(1920, 1080, size)
        const viaCorner = bubblePlacement(1920, 1080, corner, size)
        const viaCentre = bubblePlacementAt(1920, 1080, cornerCentre(corner, 1920, 1080, d), size)
        expect(viaCentre.rect.x).toBeCloseTo(viaCorner.rect.x)
        expect(viaCentre.rect.y).toBeCloseTo(viaCorner.rect.y)
        expect(viaCentre.rect.width).toBeCloseTo(viaCorner.rect.width)
      }
    }
  })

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

describe('nextCorner', () => {
  it('cycles through all four and returns to the start', () => {
    let corner = BUBBLE_CORNERS[0]!
    const seen = [corner]
    for (let i = 0; i < 3; i++) {
      corner = nextCorner(corner)
      seen.push(corner)
    }
    expect(new Set(seen).size).toBe(4)
    expect(nextCorner(corner)).toBe(BUBBLE_CORNERS[0])
  })
})
