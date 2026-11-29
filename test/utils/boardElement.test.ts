import { describe, expect, it } from 'vitest'
import {
  BOARD_ELEMENT_KINDS,
  BOARD_ELEMENT_SIZES,
  BOARD_NOTE_COLORS,
  boardElementDefaults,
  boardElementHasContent,
  isBoardMediaKind,
  boardHeads,
  cleanBoardElement,
  parseChecklist,
  parseEndpoint,
  reidBoardElements,
  remapBoardEnds,
  safeLinkHref,
  sanitizeBoardElements,
  toggleChecklistItem
} from '~/utils/dashboard/boardElement'
import { shapePath } from '~/utils/dashboard/boardShapes'
import type { BoardElement } from '~/utils/dashboard/boardElement'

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

describe('board content helpers', () => {
  it('reads and toggles checklists without touching other lines', () => {
    const src = '- [ ] buy\n\n- [x] ship\nplain'
    expect(parseChecklist(src)).toEqual([
      { done: false, text: 'buy' }, { done: true, text: 'ship' }, { done: false, text: 'plain' }
    ])
    expect(toggleChecklistItem(src, 0)).toBe('- [x] buy\n\n- [x] ship\nplain')
    expect(toggleChecklistItem(src, 2)).toBe('- [ ] buy\n\n- [x] ship\n- [x] plain')
  })

  it('only links plain http(s) URLs', () => {
    expect(safeLinkHref('https://example.com/a')).toBe('https://example.com/a')
    expect(safeLinkHref('javascript:alert(1)')).toBeNull()
    expect(safeLinkHref('data:text/html,x')).toBeNull()
    expect(safeLinkHref('')).toBeNull()
  })

  it('parses endpoints from ids, objects and points, rejecting junk', () => {
    expect(parseEndpoint('abc')).toEqual({ id: 'abc' })
    expect(parseEndpoint({ id: 'abc', side: 'l' })).toEqual({ id: 'abc', side: 'l' })
    expect(parseEndpoint({ id: 'abc', side: 'auto' })).toEqual({ id: 'abc' })
    expect(parseEndpoint({ x: -1, y: 2 })).toEqual({ x: 0, y: 2 })
    expect(parseEndpoint({ x: 'a' })).toBeUndefined()
    expect(parseEndpoint(null)).toBeUndefined()
  })

  it('puts heads where the kind or the head field says', () => {
    expect(boardHeads({ kind: 'arrow' })).toEqual({ start: false, end: true })
    expect(boardHeads({ kind: 'line' })).toEqual({ start: false, end: false })
    expect(boardHeads({ kind: 'line', head: 'both' })).toEqual({ start: true, end: true })
  })

  it('has an outline for every shape kind and none for the rest', () => {
    for (const k of ['rect', 'ellipse', 'diamond', 'triangle', 'hexagon', 'parallelogram', 'cylinder'] as const) {
      expect(shapePath(k, 200, 100, 8)).toMatch(/^M/)
    }
    expect(shapePath('note', 200, 100, 8)).toBeNull()
  })
})

describe('cleanBoardElement', () => {
  it('keeps known fields, drops ids, locks, unknown fields and unsafe URLs', () => {
    const out = cleanBoardElement({
      id: 'x', locked: true, evil: '<script>', kind: 'image', fx: 0.1, fy: 0.2, fw: 0.3, fh: 0.4,
      src: 'javascript:alert(1)', color: 'red; background:url(x)', content: 'hi'
    })
    expect(out).toEqual({ kind: 'image', fx: 0.1, fy: 0.2, fw: 0.3, fh: 0.4, content: 'hi' })
  })

  it('accepts http links on link cards only, and bindings on lines only', () => {
    expect(cleanBoardElement({ kind: 'link', fx: 0, fy: 0, fw: 0.1, fh: 0.1, src: 'http://a.example' })!.src).toBe('http://a.example')
    expect(cleanBoardElement({ kind: 'image', fx: 0, fy: 0, fw: 0.1, fh: 0.1, src: 'http://a.example/x.png' })!.src).toBeUndefined()
    const arrow = cleanBoardElement({ kind: 'arrow', fx: 0, fy: 0, fw: 0.1, fh: 0.1, from: 'a', to: { id: 'b', side: 'l' } })!
    expect(arrow.from).toEqual({ id: 'a' })
    expect(arrow.to).toEqual({ id: 'b', side: 'l' })
    expect(cleanBoardElement({ kind: 'rect', fx: 0, fy: 0, fw: 0.1, fh: 0.1, from: 'a', to: 'b' })!.from).toBeUndefined()
  })

  it('rejects what is not a board element', () => {
    expect(cleanBoardElement(null)).toBeNull()
    expect(cleanBoardElement({ kind: 'hologram', fx: 0, fy: 0, fw: 1, fh: 1 })).toBeNull()
    expect(cleanBoardElement({ kind: 'rect', fx: NaN, fy: 0, fw: 1, fh: 1 })).toBeNull()
  })
})

describe('remapping connector ends', () => {
  const arrow: BoardElement = { id: 'a', kind: 'arrow', fx: 0, fy: 0, fw: 0.1, fh: 0.1, from: { id: 'x', side: 't' }, to: { x: 0.5, y: 0.5 } }

  it('rewrites bound ends, keeps free points and sides', () => {
    expect(remapBoardEnds(arrow, (id) => (id === 'x' ? 'X' : undefined))).toMatchObject({ from: { id: 'X', side: 't' }, to: { x: 0.5, y: 0.5 } })
  })

  it('drops both bindings when an end has nowhere to go', () => {
    const out = remapBoardEnds(arrow, () => undefined)
    expect(out.from).toBeUndefined()
    expect(out.to).toBeUndefined()
    expect(out.fx).toBe(0)
  })

  it('re-ids a whole screen, rebinding to new element ids and mapped widgets', () => {
    let n = 0
    const out = reidBoardElements([
      { id: 'n1', kind: 'note', fx: 0, fy: 0, fw: 0.1, fh: 0.1 },
      { id: 'c1', kind: 'arrow', fx: 0, fy: 0, fw: 0.1, fh: 0.1, from: { id: 'n1' }, to: { id: 'w-ref' } }
    ], () => `new${++n}`, (ref) => (ref === 'w-ref' ? 'W' : undefined))
    expect(out[0]!.id).toBe('new1')
    expect(out[1]).toMatchObject({ id: 'new2', from: { id: 'new1' }, to: { id: 'W' } })
  })
})
