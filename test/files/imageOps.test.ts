// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  EMPTY_HISTORY, MAX_EDGE, applyOp, arrowHead, aspectRatio, clampRect, exportTarget, fitAspect, lockedResize,
  mapPoint, opMatrix, opSize, opsSize, pushOp, rectFromDrag, redoOp, renderOps, resizeRect, undoOp,
  type EditCanvas, type ImageOp, type Matrix, type Size
} from '~/files/imageOps'

const SIZE: Size = { w: 400, h: 300 }

/** Where each corner of the source lands under an op's matrix. */
function corners(size: Size, op: ImageOp) {
  const m = opMatrix(size, op) as Matrix
  return [
    mapPoint(m, { x: 0, y: 0 }),
    mapPoint(m, { x: size.w, y: 0 }),
    mapPoint(m, { x: size.w, y: size.h }),
    mapPoint(m, { x: 0, y: size.h })
  ].map((p) => ({ x: Math.round(p.x * 1e9) / 1e9 + 0, y: Math.round(p.y * 1e9) / 1e9 + 0 }))
}

describe('geometry', () => {
  it('sizes every op', () => {
    expect(opSize(SIZE, { type: 'rotate', dir: 1 })).toEqual({ w: 300, h: 400 })
    expect(opSize(SIZE, { type: 'rotate', dir: -1 })).toEqual({ w: 300, h: 400 })
    expect(opSize(SIZE, { type: 'flip', axis: 'h' })).toEqual(SIZE)
    expect(opSize(SIZE, { type: 'crop', rect: { x: 10, y: 20, w: 50, h: 60 } })).toEqual({ w: 50, h: 60 })
    expect(opSize(SIZE, { type: 'resize', w: 200, h: 150 })).toEqual({ w: 200, h: 150 })
    expect(opSize(SIZE, { type: 'draw', color: '#000', width: 2, points: [] })).toEqual(SIZE)
    expect(opsSize(SIZE, [
      { type: 'rotate', dir: 1 },
      { type: 'crop', rect: { x: 0, y: 0, w: 100, h: 200 } },
      { type: 'rotate', dir: -1 }
    ])).toEqual({ w: 200, h: 100 })
  })

  it('rotates clockwise: the top-left corner goes to the top-right', () => {
    // Output is 300 wide; source (0,0) → (300,0), (400,0) → (300,400), (400,300) → (0,400).
    expect(corners(SIZE, { type: 'rotate', dir: 1 })).toEqual([
      { x: 300, y: 0 }, { x: 300, y: 400 }, { x: 0, y: 400 }, { x: 0, y: 0 }
    ])
  })

  it('rotates counter-clockwise: the top-left corner goes to the bottom-left', () => {
    expect(corners(SIZE, { type: 'rotate', dir: -1 })).toEqual([
      { x: 0, y: 400 }, { x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 400 }
    ])
  })

  it('four turns, or a turn and its inverse, are the identity', () => {
    const p = { x: 37, y: 91 }
    let size = SIZE
    let q = p
    for (let i = 0; i < 4; i++) {
      const op: ImageOp = { type: 'rotate', dir: 1 }
      q = mapPoint(opMatrix(size, op)!, q)
      size = opSize(size, op)
    }
    expect(q).toEqual(p)
    expect(size).toEqual(SIZE)
    const cw = mapPoint(opMatrix(SIZE, { type: 'rotate', dir: 1 })!, p)
    expect(mapPoint(opMatrix({ w: 300, h: 400 }, { type: 'rotate', dir: -1 })!, cw)).toEqual(p)
  })

  it('flips mirror across the centre', () => {
    expect(corners(SIZE, { type: 'flip', axis: 'h' })[0]).toEqual({ x: 400, y: 0 })
    expect(corners(SIZE, { type: 'flip', axis: 'v' })[0]).toEqual({ x: 0, y: 300 })
    const m = opMatrix(SIZE, { type: 'flip', axis: 'h' })!
    expect(mapPoint(m, mapPoint(m, { x: 12, y: 34 }))).toEqual({ x: 12, y: 34 })
  })

  it('crops by shifting the rectangle to the origin, and resizes by scaling', () => {
    const crop = opMatrix(SIZE, { type: 'crop', rect: { x: 10, y: 20, w: 50, h: 60 } })!
    expect(mapPoint(crop, { x: 10, y: 20 })).toEqual({ x: 0, y: 0 })
    expect(mapPoint(crop, { x: 60, y: 80 })).toEqual({ x: 50, y: 60 })
    const resize = opMatrix(SIZE, { type: 'resize', w: 200, h: 600 })!
    expect(mapPoint(resize, { x: 400, y: 300 })).toEqual({ x: 200, y: 600 })
  })

  it('has no matrix for drawing ops', () => {
    expect(opMatrix(SIZE, { type: 'text', at: { x: 0, y: 0 }, text: 'a', color: '#000', size: 10 })).toBeNull()
  })
})

describe('crop rectangle', () => {
  it('clamps to whole pixels inside the image', () => {
    expect(clampRect({ x: -5.4, y: 10.6, w: 500, h: 20.2 }, SIZE)).toEqual({ x: 0, y: 11, w: 400, h: 20 })
    expect(clampRect({ x: 399.9, y: 299.9, w: 0, h: 0 }, SIZE)).toEqual({ x: 399, y: 299, w: 1, h: 1 })
  })

  it('fits an aspect ratio centred in the image', () => {
    expect(fitAspect(SIZE, null)).toEqual({ x: 0, y: 0, w: 400, h: 300 })
    expect(fitAspect(SIZE, 1)).toEqual({ x: 50, y: 0, w: 300, h: 300 })
    expect(fitAspect(SIZE, 16 / 9)).toEqual({ x: 0, y: 37.5, w: 400, h: 225 })
    expect(aspectRatio('4:3', true)).toBeCloseTo(3 / 4)
    expect(aspectRatio('free', true)).toBeNull()
  })

  it('draws a new rectangle in any direction, held to the image', () => {
    expect(rectFromDrag({ x: 100, y: 100 }, { x: 50, y: 20 }, null, SIZE)).toEqual({ x: 50, y: 20, w: 50, h: 80 })
    expect(rectFromDrag({ x: 100, y: 100 }, { x: 900, y: 900 }, null, SIZE)).toEqual({ x: 100, y: 100, w: 300, h: 200 })
    // Square from (300, 200) towards the corner: only 100×100 of room.
    expect(rectFromDrag({ x: 300, y: 200 }, { x: 390, y: 260 }, 1, SIZE)).toEqual({ x: 300, y: 200, w: 90, h: 90 })
    expect(rectFromDrag({ x: 300, y: 200 }, { x: 900, y: 900 }, 1, SIZE)).toEqual({ x: 300, y: 200, w: 100, h: 100 })
  })

  it('moves inside the image', () => {
    const r = { x: 10, y: 10, w: 100, h: 100 }
    expect(resizeRect(r, 'move', { x: -50, y: 500 }, null, SIZE)).toEqual({ x: 0, y: 200, w: 100, h: 100 })
  })

  it('resizes freely from an edge or a corner, never past the opposite side', () => {
    const r = { x: 100, y: 100, w: 100, h: 100 }
    expect(resizeRect(r, 'e', { x: 50, y: 999 }, null, SIZE)).toEqual({ x: 100, y: 100, w: 150, h: 100 })
    expect(resizeRect(r, 'nw', { x: -20, y: -30 }, null, SIZE)).toEqual({ x: 80, y: 70, w: 120, h: 130 })
    expect(resizeRect(r, 'w', { x: 500, y: 0 }, null, SIZE, 8)).toEqual({ x: 192, y: 100, w: 8, h: 100 })
    expect(resizeRect(r, 'se', { x: 1000, y: 1000 }, null, SIZE)).toEqual({ x: 100, y: 100, w: 300, h: 200 })
  })

  it('keeps the aspect ratio, anchored opposite the handle, shrinking to stay inside', () => {
    const r = { x: 100, y: 100, w: 100, h: 100 }
    // East edge on a square: height follows, centred vertically.
    expect(resizeRect(r, 'e', { x: 20, y: 0 }, 1, SIZE)).toEqual({ x: 100, y: 90, w: 120, h: 120 })
    // South-west corner pulled far: the north-east corner stays at (200, 100).
    const sw = resizeRect(r, 'sw', { x: -500, y: 500 }, 1, SIZE)
    expect(sw.x + sw.w).toBe(200)
    expect(sw.y).toBe(100)
    expect(sw.w).toBe(sw.h)
    expect(sw.x).toBeGreaterThanOrEqual(0)
    expect(sw.y + sw.h).toBeLessThanOrEqual(300)
    const wide = resizeRect({ x: 0, y: 0, w: 160, h: 90 }, 'se', { x: 1000, y: 0 }, 16 / 9, SIZE)
    expect(wide).toEqual({ x: 0, y: 0, w: 400, h: 225 })
  })
})

describe('resize form', () => {
  it('follows the typed side when locked', () => {
    expect(lockedResize(SIZE, { w: 200 }, true)).toEqual({ w: 200, h: 150 })
    expect(lockedResize(SIZE, { h: 600 }, true)).toEqual({ w: 800, h: 600 })
    expect(lockedResize(SIZE, { w: 200 }, false)).toEqual({ w: 200, h: 300 })
  })

  it('rounds, and stays between 1 and the canvas limit', () => {
    expect(lockedResize(SIZE, { w: 0.2 }, true)).toEqual({ w: 1, h: 1 })
    expect(lockedResize(SIZE, { w: 99999 }, true)).toEqual({ w: MAX_EDGE, h: MAX_EDGE * 0.75 })
    expect(lockedResize(SIZE, { w: 133.4 }, true)).toEqual({ w: 133, h: 100 })
  })
})

describe('arrow head', () => {
  it('points along the shaft, with the shaft stopping short of the tip', () => {
    const h = arrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 4)
    expect(h.tip).toEqual({ x: 100, y: 0 })
    expect(h.left.x).toBeLessThan(100)
    expect(h.right.x).toBeLessThan(100)
    expect(h.left.y).toBeCloseTo(-h.right.y)
    expect(h.base.y).toBeCloseTo(0)
    expect(h.base.x).toBeGreaterThan(80)
    expect(h.base.x).toBeLessThan(100)
  })

  it('never outgrows a short arrow', () => {
    const h = arrowHead({ x: 0, y: 0 }, { x: 5, y: 0 }, 20)
    expect(h.base.x).toBeGreaterThanOrEqual(0)
  })
})

describe('export format', () => {
  it('keeps PNG, JPEG and WebP, and turns the rest into PNG', () => {
    expect(exportTarget('png')).toEqual({ mime: 'image/png' })
    expect(exportTarget('jpg')).toEqual({ mime: 'image/jpeg', quality: 0.92 })
    expect(exportTarget('jpeg')).toEqual({ mime: 'image/jpeg', quality: 0.92 })
    expect(exportTarget('webp')).toEqual({ mime: 'image/webp', quality: 0.92 })
    expect(exportTarget('avif')).toEqual({ mime: 'image/png', ext: 'png' })
    expect(exportTarget('bmp')).toEqual({ mime: 'image/png', ext: 'png' })
  })
})

describe('history', () => {
  const a: ImageOp = { type: 'rotate', dir: 1 }
  const b: ImageOp = { type: 'flip', axis: 'h' }
  const c: ImageOp = { type: 'resize', w: 10, h: 10 }

  it('undoes and redoes in order', () => {
    let h = pushOp(pushOp(EMPTY_HISTORY, a), b)
    h = undoOp(h)
    expect(h).toEqual({ done: [a], undone: [b] })
    h = undoOp(h)
    expect(h).toEqual({ done: [], undone: [b, a] })
    expect(undoOp(h)).toBe(h)
    h = redoOp(h)
    expect(h).toEqual({ done: [a], undone: [b] })
    h = redoOp(h)
    expect(h).toEqual({ done: [a, b], undone: [] })
    expect(redoOp(h)).toBe(h)
  })

  it('a new op drops the redo stack', () => {
    const h = pushOp(undoOp(pushOp(pushOp(EMPTY_HISTORY, a), b)), c)
    expect(h).toEqual({ done: [a, c], undone: [] })
  })

  it('never mutates the history it was given', () => {
    const h = pushOp(EMPTY_HISTORY, a)
    const frozen = JSON.stringify(h)
    undoOp(h)
    pushOp(h, b)
    expect(JSON.stringify(h)).toBe(frozen)
    expect(EMPTY_HISTORY).toEqual({ done: [], undone: [] })
  })
})

// A canvas that records what was done to it, so the renderer is tested without a DOM.
class FakeCanvas implements EditCanvas {
  calls: string[] = []
  constructor(public width: number, public height: number) {}
  getContext() {
    const calls = this.calls
    const rec = (name: string) => (...args: unknown[]) => { calls.push(`${name}(${args.map((a) => (a instanceof FakeCanvas ? `canvas ${a.width}x${a.height}` : typeof a === 'number' ? Math.round(a * 1000) / 1000 : typeof a === 'object' ? 'img' : a)).join(',')})`) }
    return new Proxy({} as Record<string, unknown>, {
      get: (_t, k: string) => rec(k),
      set: (_t, k: string, v) => { calls.push(`${k}=${v}`); return true }
    })
  }
}
const make = (w: number, h: number) => new FakeCanvas(w, h)

describe('renderer', () => {
  it('copies the source, then gives each geometric op a new canvas of the right size', () => {
    const out = renderOps({} as CanvasImageSource, SIZE, [
      { type: 'rotate', dir: 1 },
      { type: 'crop', rect: { x: 10, y: 20, w: 100, h: 50 } }
    ], make)
    expect([out.width, out.height]).toEqual([100, 50])
    expect(out.calls).toContain('setTransform(1,0,0,1,-10,-20)')
    expect(out.calls).toContain('drawImage(canvas 300x400,0,0)')
  })

  it('leaves the context untransformed for the drawing ops that follow', () => {
    const flipped = applyOp(new FakeCanvas(400, 300), { type: 'flip', axis: 'h' }, make)
    const calls = flipped.calls
    expect(calls.indexOf('setTransform(-1,0,0,1,400,0)')).toBeLessThan(calls.indexOf('drawImage(canvas 400x300,0,0)'))
    expect(calls[calls.length - 1]).toBe('setTransform(1,0,0,1,0,0)')
  })

  it('paints drawing ops onto the same canvas', () => {
    const base = new FakeCanvas(400, 300)
    const op: ImageOp = { type: 'shape', shape: 'rect', from: { x: 50, y: 40 }, to: { x: 10, y: 20 }, color: '#f00', width: 3 }
    expect(applyOp(base, op, make)).toBe(base)
    expect(base.calls).toContain('rect(10,20,40,20)')
    expect(base.calls).toContain('strokeStyle=#f00')
  })

  it('writes text one line at a time', () => {
    const base = new FakeCanvas(400, 300)
    applyOp(base, { type: 'text', at: { x: 5, y: 10 }, text: 'a\nb', color: '#fff', size: 10 }, make)
    expect(base.calls.filter((c) => c.startsWith('fillText'))).toEqual(['fillText(a,5,11)', 'fillText(b,5,23)'])
  })
})
