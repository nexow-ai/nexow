import { describe, expect, it } from 'vitest'
import {
  BOARD_ELEMENT_KINDS,
  BOARD_ELEMENT_SIZES,
  BOARD_NOTE_COLORS,
  boardElementDefaults,
  isBoardMediaKind
} from '~/utils/dashboard/boardElement'

describe('boardElement', () => {
  it('has a positive default size for every kind', () => {
    for (const kind of BOARD_ELEMENT_KINDS) {
      expect(BOARD_ELEMENT_SIZES[kind].w).toBeGreaterThan(0)
      expect(BOARD_ELEMENT_SIZES[kind].h).toBeGreaterThan(0)
    }
  })

  it('seeds per-kind defaults (notes get paper color, others theme ink)', () => {
    for (const kind of BOARD_ELEMENT_KINDS) {
      const d = boardElementDefaults(kind)
      expect(d.kind).toBe(kind)
      expect(d.content).toBe('')
      expect(d.src).toBe('')
      expect(d.color).toBe(kind === 'note' ? BOARD_NOTE_COLORS[0] : '')
      expect(d.fontSize).toBeGreaterThan(0)
      expect(d.thickness).toBeGreaterThan(0)
    }
  })

  it('treats image and video as media kinds', () => {
    expect(isBoardMediaKind('image')).toBe(true)
    expect(isBoardMediaKind('video')).toBe(true)
    expect(isBoardMediaKind('text')).toBe(false)
  })
})

