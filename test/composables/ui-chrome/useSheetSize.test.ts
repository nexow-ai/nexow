// The size a maximized surface (a panel sheet, a full-screen widget) was shrunk to.
// Three things matter: the clamp (never under the minimum, never over the window),
// "full on this axis" staying full when the window grows, and the session memory.

import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import {
  SHEET_MIN, __resetSheetSizeForTests, clampSheetSize, useSheetSize,
  type SheetSize
} from '~/composables/ui-chrome/useSheetSize'

const VIEWPORT = { w: 1200, h: 800 }
const KEY = 'nexow-sheet-sizes'

describe('clampSheetSize', () => {
  it('keeps a size inside the viewport as it is', () => {
    expect(clampSheetSize({ w: 900, h: 600 }, VIEWPORT)).toEqual({ w: 900, h: 600 })
  })

  it('floors at the minimum sheet', () => {
    expect(clampSheetSize({ w: 10, h: -40 }, VIEWPORT)).toEqual({ w: SHEET_MIN.w, h: SHEET_MIN.h })
  })

  // "Fill" is not "today's window width": a null axis follows the window.
  it('turns an axis that reaches the viewport edge into fill', () => {
    expect(clampSheetSize({ w: 5000, h: 600 }, VIEWPORT)).toEqual({ w: null, h: 600 })
    expect(clampSheetSize({ w: 900, h: 800 }, VIEWPORT)).toEqual({ w: 900, h: null })
  })

  it('is no size at all once both axes fill the viewport', () => {
    expect(clampSheetSize({ w: 1200, h: 900 }, VIEWPORT)).toBeNull()
  })

  // A window narrower than the minimum cannot host a smaller sheet: it stays full.
  it('fills an axis whose viewport is under the minimum', () => {
    expect(clampSheetSize({ w: 100, h: 400 }, { w: 320, h: 800 })).toEqual({ w: null, h: 400 })
  })
})

describe('useSheetSize', () => {
  beforeEach(() => {
    sessionStorage.removeItem(KEY)
    __resetSheetSizeForTests()
    useState<Record<string, SheetSize>>(KEY).value = {}
  })

  it('has no size (and no style) until one is set', () => {
    const s = useSheetSize()
    expect(s.sizeFor('panel:library')).toBeNull()
    expect(s.styleFor('panel:library')).toBeUndefined()
  })

  it('hands the size over as the custom properties the sheet CSS reads', () => {
    const s = useSheetSize()
    s.setSize('panel:library', { w: 900, h: 600 }, VIEWPORT)
    expect(s.styleFor('panel:library')).toEqual({ '--nexow-sheet-w': '900px', '--nexow-sheet-h': '600px' })
  })

  it('leaves a filled axis out of the style', () => {
    const s = useSheetSize()
    s.setSize('panel:library', { w: 900, h: 4000 }, VIEWPORT)
    expect(s.styleFor('panel:library')).toEqual({ '--nexow-sheet-w': '900px' })
  })

  it('keeps one size per surface', () => {
    const s = useSheetSize()
    s.setSize('panel:library', { w: 900, h: 600 }, VIEWPORT)
    s.setSize('widget:w1', { w: 500, h: 400 }, VIEWPORT)
    expect(s.sizeFor('panel:library')).toEqual({ w: 900, h: 600 })
    expect(s.sizeFor('widget:w1')).toEqual({ w: 500, h: 400 })
  })

  it('forgets a surface dragged back to the full viewport, and on reset', () => {
    const s = useSheetSize()
    s.setSize('panel:library', { w: 900, h: 600 }, VIEWPORT)
    s.setSize('panel:library', { w: 1200, h: 800 }, VIEWPORT)
    expect(s.sizeFor('panel:library')).toBeNull()

    s.setSize('panel:library', { w: 900, h: 600 }, VIEWPORT)
    s.resetSize('panel:library')
    expect(s.sizeFor('panel:library')).toBeNull()
  })

  it('remembers sizes for the session', async () => {
    const s = useSheetSize()
    s.setSize('panel:library', { w: 900, h: 600 }, VIEWPORT)
    await nextTick()
    expect(JSON.parse(sessionStorage.getItem(KEY)!)).toEqual({ 'panel:library': { w: 900, h: 600 } })

    // A fresh boot in the same tab reads them back.
    __resetSheetSizeForTests()
    useState<Record<string, SheetSize>>(KEY).value = {}
    expect(useSheetSize().sizeFor('panel:library')).toEqual({ w: 900, h: 600 })
  })

  it('ignores a malformed stored value', () => {
    sessionStorage.setItem(KEY, JSON.stringify({ a: { w: 'x', h: null }, b: 4, c: { w: 500, h: -1 } }))
    __resetSheetSizeForTests()
    const s = useSheetSize()
    expect(s.sizeFor('a')).toBeNull()
    expect(s.sizeFor('b')).toBeNull()
    expect(s.sizeFor('c')).toEqual({ w: 500, h: null })
  })
})
