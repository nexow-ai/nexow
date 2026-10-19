import { describe, expect, it } from 'vitest'
import {
  CONTEXT_MENU_FLYOUT_MIN,
  CONTEXT_MENU_MARGIN,
  menuFrame,
  placeMenuPanel,
  placeSubmenu
} from '~/utils/ui/contextMenuPlace'

const M = CONTEXT_MENU_MARGIN

describe('placeMenuPanel', () => {
  it('keeps a menu that is wider than a phone inside the viewport', () => {
    const frame = menuFrame(390, 844)
    const placed = placeMenuPanel(300, 400, { width: 480, height: 200 }, frame)
    expect(placed.x).toBeGreaterThanOrEqual(M)
    expect(placed.x + Math.min(480, frame.maxWidth)).toBeLessThanOrEqual(390 - M)
    expect(placed.y).toBeGreaterThanOrEqual(M)
  })

  it('pins a menu taller than the viewport to the top margin', () => {
    const frame = menuFrame(390, 700)
    const placed = placeMenuPanel(20, 680, { width: 220, height: 900 }, frame)
    expect(placed.y).toBe(M)
    expect(placed.y + frame.maxHeight).toBeLessThanOrEqual(700 - M)
  })
})

describe('placeSubmenu', () => {
  const panel = { left: 16, top: 40, width: 240, height: 360 }

  it('opens to the right of the row when that column fits', () => {
    const frame = menuFrame(1280, 800)
    const placed = placeSubmenu({
      anchor: { left: 16, right: 256, top: 80 },
      panel,
      size: { width: 200, height: 180 },
      frame,
      sheet: false
    })
    expect(placed.mode).toBe('flyout')
    expect(placed.x).toBe(260)
    expect(placed.x + 200).toBeLessThanOrEqual(1280 - M)
  })

  it('flips to the left when the right edge cannot hold a column', () => {
    const frame = menuFrame(1280, 800)
    const placed = placeSubmenu({
      anchor: { left: 1000, right: 1240, top: 80 },
      panel: { left: 1000, top: 40, width: 240, height: 360 },
      size: { width: 220, height: 180 },
      frame,
      sheet: false
    })
    expect(placed.mode).toBe('flyout')
    expect(placed.x).toBeGreaterThanOrEqual(M)
    expect(placed.x + Math.max(220, CONTEXT_MENU_FLYOUT_MIN)).toBeLessThanOrEqual(1280 - M)
    expect(placed.x).toBeLessThan(1000)
  })

  it('sheets a portrait phone so the submenu cannot leave the screen', () => {
    const frame = menuFrame(390, 844)
    const placed = placeSubmenu({
      anchor: { left: 16, right: 280, top: 120 },
      panel,
      size: { width: 260, height: 420 },
      frame,
      sheet: true
    })
    expect(placed.mode).toBe('sheet')
    expect(placed.x).toBeGreaterThanOrEqual(M)
    expect(placed.x + placed.width).toBeLessThanOrEqual(390 - M)
    expect(placed.y).toBeGreaterThanOrEqual(M)
    expect(placed.y).toBeLessThan(844)
  })

  it('sheets a wide screen when neither side of a full-width menu has a column', () => {
    const frame = menuFrame(844, 390)
    const placed = placeSubmenu({
      anchor: { left: 12, right: 820, top: 48 },
      panel: { left: 12, top: 24, width: 808, height: 300 },
      size: { width: 240, height: 200 },
      frame,
      sheet: false
    })
    expect(placed.mode).toBe('sheet')
    expect(placed.x).toBeGreaterThanOrEqual(M)
    expect(placed.y).toBeGreaterThanOrEqual(M)
    expect(placed.x + Math.min(placed.width, frame.maxWidth)).toBeLessThanOrEqual(844 - M)
  })

  it('pulls a tall sheet up so its box stays inside a short viewport', () => {
    const frame = menuFrame(390, 500)
    const placed = placeSubmenu({
      anchor: { left: 16, right: 250, top: 420 },
      panel: { left: 16, top: 360, width: 240, height: 280 },
      size: { width: 240, height: 400 },
      frame,
      sheet: true
    })
    expect(placed.mode).toBe('sheet')
    expect(placed.y).toBeGreaterThanOrEqual(M)
    const used = Math.min(Math.max(400, placed.minHeight), frame.maxHeight)
    expect(placed.y + used).toBeLessThanOrEqual(500 - M)
  })
})
