import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import { createCanvasGeometry } from '~/widgets/dashboards/canvas/canvasGeometry'

// A canvas element whose layout box and on-screen rect disagree by `ui` — what the
// app-wide UI zoom (CSS `zoom` on <html>) does to it.
function canvas(ui: number, scroll = { left: 0, top: 0 }) {
  const el = document.createElement('div')
  Object.defineProperty(el, 'offsetWidth', { value: 1000 })
  Object.defineProperty(el, 'scrollLeft', { value: scroll.left })
  Object.defineProperty(el, 'scrollTop', { value: scroll.top })
  el.getBoundingClientRect = () => ({ left: 20, top: 30, width: 1000 * ui, height: 800 * ui, right: 0, bottom: 0, x: 20, y: 30, toJSON: () => ({}) })
  return el
}

describe('canvasPoint', () => {
  it('lands where the pointer is under the app UI zoom', () => {
    const g = createCanvasGeometry({ canvasEl: ref(canvas(1.1)), size: ref({ w: 1000, h: 800 }), zoom: ref(1) })
    // 110px on screen right of the canvas edge is 100 CSS px into it.
    const p = g.canvasPoint(130, 140)!
    expect(p.x).toBeCloseTo(100)
    expect(p.y).toBeCloseTo(100)
  })

  it('composes UI zoom, canvas zoom and scroll', () => {
    const g = createCanvasGeometry({ canvasEl: ref(canvas(1.1, { left: 50, top: 0 })), size: ref({ w: 1000, h: 800 }), zoom: ref(0.5) })
    const p = g.canvasPoint(130, 140)!
    expect(p.x).toBeCloseTo(300)
    expect(p.y).toBeCloseTo(200)
  })

  it('is the plain offset with no zoom at all', () => {
    const g = createCanvasGeometry({ canvasEl: ref(canvas(1)), size: ref({ w: 1000, h: 800 }), zoom: ref(1) })
    expect(g.canvasPoint(120, 130)).toEqual({ x: 100, y: 100 })
  })
})
