// Span-grid snap math for the resizable Explore mosaic / moodboard / marketplace
// tiles: a dragged dimension snaps to 2 tracks once it crosses 1.5 tiles, and
// persisted span maps validate before use (corrupted storage must fall back).
//
// The two axes can have DIFFERENT caps, which the square Explore mosaic never
// needed and the marketplace shelf does: its column count follows the panel's own
// width, so in a narrow panel a card must stay one column wide and still be allowed
// to grow downwards. Omitting the second cap keeps the old single-cap behaviour.

import { describe, it, expect } from 'vitest'
import {
  isTileSpan,
  isValidSpanMap,
  nextTileSize,
  sameSpan,
  snapSpan,
  stepSpan
} from '~/utils/community/tileSpan'

const UNIT = { w: 100, h: 100 }

describe('snapSpan', () => {
  it('keeps a tile at 1×1 below the 1.5-tile threshold', () => {
    expect(snapSpan(100, 100, UNIT)).toEqual({ x: 1, y: 1 })
    expect(snapSpan(149, 149, UNIT)).toEqual({ x: 1, y: 1 })
  })

  it('snaps each axis independently past the threshold', () => {
    expect(snapSpan(151, 100, UNIT)).toEqual({ x: 2, y: 1 })
    expect(snapSpan(100, 151, UNIT)).toEqual({ x: 1, y: 2 })
    expect(snapSpan(200, 220, UNIT)).toEqual({ x: 2, y: 2 })
  })

  it('clamps to 3 no matter how far the drag goes', () => {
    expect(snapSpan(900, 900, UNIT)).toEqual({ x: 3, y: 3 })
  })

  it('accounts for the grid gap in the threshold', () => {
    // Threshold with gap 8 is 1.5 * 100 + 4 = 154.
    expect(snapSpan(153, 100, UNIT, 8)).toEqual({ x: 1, y: 1 })
    expect(snapSpan(155, 100, UNIT, 8)).toEqual({ x: 2, y: 1 })
  })

  it('degrades to 1×1 when the unit size is unknown (no layout)', () => {
    expect(snapSpan(500, 500, { w: 0, h: 0 })).toEqual({ x: 1, y: 1 })
  })
})

describe('per-axis caps', () => {
  it('bounds width and height separately when told to', () => {
    // A one-column shelf: the drag may grow downwards, never sideways.
    expect(snapSpan(900, 900, UNIT, 0, 1, 3)).toEqual({ x: 1, y: 3 })
    expect(snapSpan(900, 900, UNIT, 0, 2, 3)).toEqual({ x: 2, y: 3 })
  })

  it('keeps both axes on one cap when only one is given', () => {
    expect(snapSpan(900, 900, UNIT, 0, 2)).toEqual({ x: 2, y: 2 })
  })

  it('turns the tap cycle into a HEIGHT cycle in a one-column grid', () => {
    // Without per-axis caps this would be stuck at 1×1 — a grip that does nothing.
    expect(nextTileSize({ x: 1, y: 1 }, 1, 3)).toEqual({ x: 1, y: 2 })
    expect(nextTileSize({ x: 1, y: 2 }, 1, 3)).toEqual({ x: 1, y: 3 })
    expect(nextTileSize({ x: 1, y: 3 }, 1, 3)).toEqual({ x: 1, y: 1 })
  })

  it('cycles the mixed Explore ladder when both axes share a cap', () => {
    expect(nextTileSize({ x: 1, y: 1 }, 3)).toEqual({ x: 1, y: 2 })
    expect(nextTileSize({ x: 1, y: 2 }, 3)).toEqual({ x: 2, y: 1 })
    expect(nextTileSize({ x: 2, y: 1 }, 3)).toEqual({ x: 2, y: 2 })
    expect(nextTileSize({ x: 3, y: 3 }, 3)).toEqual({ x: 1, y: 1 })
  })

  it('nudges one axis at a time, each against its own cap', () => {
    expect(stepSpan({ x: 1, y: 1 }, 1, 0, 1, 3)).toEqual({ x: 1, y: 1 })
    expect(stepSpan({ x: 1, y: 1 }, 0, 1, 1, 3)).toEqual({ x: 1, y: 2 })
    expect(stepSpan({ x: 1, y: 3 }, 0, 1, 1, 3)).toEqual({ x: 1, y: 3 })
    expect(stepSpan({ x: 2, y: 2 }, -1, -1, 3)).toEqual({ x: 1, y: 1 })
  })
})

describe('sameSpan', () => {
  it('compares by value', () => {
    expect(sameSpan({ x: 1, y: 2 }, { x: 1, y: 2 })).toBe(true)
    expect(sameSpan({ x: 1, y: 2 }, { x: 2, y: 1 })).toBe(false)
  })
})

describe('span validators', () => {
  it('accepts only 1|2|3 spans', () => {
    expect(isTileSpan({ x: 1, y: 2 })).toBe(true)
    expect(isTileSpan({ x: 3, y: 1 })).toBe(true)
    expect(isTileSpan({ x: 4, y: 1 })).toBe(false)
    expect(isTileSpan({ x: 1 })).toBe(false)
    expect(isTileSpan(null)).toBe(false)
  })

  it('validates whole persisted maps', () => {
    expect(isValidSpanMap({})).toBe(true)
    expect(isValidSpanMap({ a: { x: 2, y: 2 }, b: { x: 1, y: 1 } })).toBe(true)
    expect(isValidSpanMap({ a: { x: 9, y: 1 } })).toBe(false)
    expect(isValidSpanMap([])).toBe(false)
    expect(isValidSpanMap('nope')).toBe(false)
    expect(isValidSpanMap(null)).toBe(false)
  })
})
