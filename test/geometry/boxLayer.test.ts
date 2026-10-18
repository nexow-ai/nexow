// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { CANVAS_BOX_Z, canvasBoxZIndex } from '~/utils/dashboard/boxLayer'

describe('canvasBoxZIndex', () => {
  it('uses the same rest layer for widgets, groups, and joins', () => {
    expect(canvasBoxZIndex({})).toBe(CANVAS_BOX_Z.rest)
    expect(canvasBoxZIndex({ active: false, raised: false })).toBe(CANVAS_BOX_Z.rest)
  })

  it('raises a focused box over a resting sibling', () => {
    expect(canvasBoxZIndex({ active: true })).toBe(CANVAS_BOX_Z.active)
    expect(canvasBoxZIndex({ active: true })).toBeGreaterThan(canvasBoxZIndex({}))
  })

  it('keeps a maximized or fullscreen box above a focused group or join', () => {
    expect(canvasBoxZIndex({ raised: true })).toBe(CANVAS_BOX_Z.raised)
    expect(canvasBoxZIndex({ raised: true })).toBeGreaterThan(canvasBoxZIndex({ active: true }))
    expect(canvasBoxZIndex({ raised: true, active: true })).toBe(CANVAS_BOX_Z.raised)
  })

  it('buries every other box while one sibling is raised', () => {
    expect(canvasBoxZIndex({ othersRaised: true })).toBe(CANVAS_BOX_Z.buried)
    expect(canvasBoxZIndex({ othersRaised: true, active: true })).toBe(CANVAS_BOX_Z.buried)
    expect(canvasBoxZIndex({ raised: true, othersRaised: true })).toBe(CANVAS_BOX_Z.raised)
  })

  it('lets a drag ride above a raised overlay', () => {
    expect(canvasBoxZIndex({ dragging: true, raised: true })).toBe(CANVAS_BOX_Z.dragging)
    expect(canvasBoxZIndex({ dragging: true })).toBeGreaterThan(canvasBoxZIndex({ raised: true }))
  })

  it('stacks a floating window above a focused tile and under a fullscreen box', () => {
    expect(canvasBoxZIndex({ floating: true })).toBe(CANVAS_BOX_Z.floating)
    expect(canvasBoxZIndex({ floating: true })).toBeGreaterThan(canvasBoxZIndex({ active: true }))
    expect(canvasBoxZIndex({ floating: true, floatZ: 2 })).toBeGreaterThan(canvasBoxZIndex({ floating: true, floatZ: 1 }))
    expect(canvasBoxZIndex({ floating: true, floatZ: 40 })).toBeLessThan(CANVAS_BOX_Z.raised)
    expect(canvasBoxZIndex({ raised: true, floating: true })).toBe(CANVAS_BOX_Z.raised)
    expect(canvasBoxZIndex({ othersRaised: true, floating: true })).toBe(CANVAS_BOX_Z.buried)
    expect(canvasBoxZIndex({ dragging: true, floating: true })).toBe(CANVAS_BOX_Z.dragging)
  })
})
