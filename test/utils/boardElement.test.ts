import { describe, expect, it } from 'vitest'
import {
  BOARD_ELEMENT_KINDS,
  BOARD_ELEMENT_SIZES,
  BOARD_NOTE_COLORS,
  boardElementDefaults,
  boardElementHasContent,
  isBoardMediaKind,
  sanitizeBoardElements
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

  // Content is what earns an annotation a slot in the phone stack — a photo
  // inserted on a phone has to be visible on that phone, while a shape whose
  // whole meaning is where it sits keeps sitting the small-screen layout out.
  it('counts media with a source and text with content as content', () => {
    expect(boardElementHasContent({ kind: 'image', src: 'https://x/y.png' })).toBe(true)
    expect(boardElementHasContent({ kind: 'video', src: 'https://x/y.mp4' })).toBe(true)
    expect(boardElementHasContent({ kind: 'note', content: 'call Ana' })).toBe(true)
    expect(boardElementHasContent({ kind: 'rect', content: 'Sales' })).toBe(true)
  })

  it('counts empty media and bare decoration as no content', () => {
    expect(boardElementHasContent({ kind: 'image', src: '' })).toBe(false)
    expect(boardElementHasContent({ kind: 'video' })).toBe(false)
    // A media element never borrows a text label to qualify.
    expect(boardElementHasContent({ kind: 'image', src: '  ', content: 'caption' })).toBe(false)
    expect(boardElementHasContent({ kind: 'rect', content: '   ' })).toBe(false)
    expect(boardElementHasContent({ kind: 'arrow' })).toBe(false)
    expect(boardElementHasContent({ kind: 'text', content: '' })).toBe(false)
  })
})


describe('sanitizeBoardElements', () => {
  it('drops entries that cannot render, keeps unknown kinds a newer client wrote', () => {
    const good = { id: 'a', kind: 'rect', fx: 0, fy: 0, fw: 0.1, fh: 0.1 }
    const future = { id: 'b', kind: 'hologram', fx: 1.5, fy: 2, fw: 0.1, fh: 0.1 }
    const out = sanitizeBoardElements([
      good, future, null, 'x', { id: '', kind: 'rect', fx: 0, fy: 0, fw: 1, fh: 1 },
      { id: 'c', kind: 'rect', fx: NaN, fy: 0, fw: 1, fh: 1 }, { id: 'd', fx: 0, fy: 0, fw: 1, fh: 1 }
    ])
    expect(out).toEqual([good, future])
  })

  it('leaves a missing list missing and repairs a non-array', () => {
    expect(sanitizeBoardElements(undefined)).toBeUndefined()
    expect(sanitizeBoardElements({})).toEqual([])
  })
})
