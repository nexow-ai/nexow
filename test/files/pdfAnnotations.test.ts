// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  commitHistory,
  createHistory,
  hexToRgb,
  hitMark,
  inkSvgPath,
  markAt,
  redoHistory,
  simplifyStroke,
  toWinAnsi,
  undoHistory,
  wrapText,
  type PdfMark,
  type TextMark
} from '~/files/pdfAnnotations'
import {
  CSS_UNITS,
  pageViewSize,
  pdfRectFromView,
  resolveZoom,
  screenAngle,
  stepZoom,
  viewBaselineAngle,
  viewRectFromPdf,
  viewTransform,
  type PageGeometry
} from '~/files/pdfView'
import { buildPageText, findAll, hitRects, searchPage, type TextRun } from '~/files/pdfSearch'

const LETTER: PageGeometry = { view: [0, 0, 612, 792], userUnit: 1, rotate: 0 }

describe('viewTransform (pdf.js PageViewport maths)', () => {
  it('flips y at 0° and maps the corners', () => {
    const t = viewTransform(LETTER, 1, 0)
    expect([t.width, t.height]).toEqual([612, 792])
    expect(t.toView({ x: 0, y: 0 })).toEqual({ x: 0, y: 792 })
    expect(t.toView({ x: 612, y: 792 })).toEqual({ x: 612, y: 0 })
  })

  it('rotates clockwise: at 90° the bottom-left corner is top-left', () => {
    const t = viewTransform(LETTER, 2, 90)
    expect([t.width, t.height]).toEqual([1584, 1224])
    expect(t.toView({ x: 0, y: 0 })).toEqual({ x: 0, y: 0 })
    expect(t.toView({ x: 612, y: 0 })).toEqual({ x: 0, y: 1224 })
  })

  it('round-trips points for every rotation, offset boxes and user units', () => {
    const geom: PageGeometry = { view: [10, 20, 310, 420], userUnit: 2, rotate: 0 }
    for (const rot of [0, 90, 180, 270, -90, 450]) {
      const t = viewTransform(geom, 1.5, rot)
      const size = pageViewSize(geom, 1.5, rot)
      expect([t.width, t.height]).toEqual([size.width, size.height])
      for (const p of [{ x: 10, y: 20 }, { x: 155.5, y: 333.25 }, { x: 310, y: 420 }]) {
        const v = t.toView(p)
        expect(v.x).toBeGreaterThanOrEqual(-1e-9)
        expect(v.y).toBeLessThanOrEqual(t.height + 1e-9)
        const back = t.toPdf(v.x, v.y)
        expect(back.x).toBeCloseTo(p.x, 9)
        expect(back.y).toBeCloseTo(p.y, 9)
      }
    }
  })

  it('converts dragged rectangles both ways, normalized', () => {
    const t = viewTransform(LETTER, 1, 270)
    const r = pdfRectFromView(t, 300, 100, 120, 40)
    expect(r.width).toBeGreaterThan(0)
    expect(r.height).toBeGreaterThan(0)
    const v = viewRectFromPdf(t, r)
    expect(v.x).toBeCloseTo(120)
    expect(v.y).toBeCloseTo(40)
    expect(v.width).toBeCloseTo(180)
    expect(v.height).toBeCloseTo(60)
  })

  it('gives a note the PDF angle that reads upright on the rotated view', () => {
    for (const rot of [0, 90, 180, 270]) {
      const t = viewTransform(LETTER, 1, rot)
      const angle = viewBaselineAngle(t)
      // The view's left-to-right runs along the PDF direction the page was turned by.
      expect(angle).toBe(rot)
      expect(screenAngle(t, angle)).toBe(0)
    }
  })
})

describe('zoom', () => {
  const page = { width: 612 * CSS_UNITS, height: 792 * CSS_UNITS }
  const box = { width: 900, height: 600 }

  it('fits width, page, and auto (capped full screen, filling a widget box)', () => {
    expect(resolveZoom('width', page, box)).toBeCloseTo(900 / page.width, 2)
    expect(resolveZoom('page', page, box)).toBeCloseTo(600 / page.height, 2)
    expect(resolveZoom('auto', page, { width: 2000, height: 600 })).toBe(1.25)
    expect(resolveZoom('auto', page, { width: 2000, height: 600 }, { capAuto: false })).toBeGreaterThan(2)
    // Landscape pages fit whole in auto.
    const wide = { width: page.height, height: page.width }
    expect(resolveZoom('auto', wide, box)).toBe(resolveZoom('page', wide, box))
    expect(resolveZoom(9, page, box)).toBe(5)
    expect(resolveZoom('width', page, { width: 0, height: 0 })).toBe(1)
  })

  it('steps through the presets', () => {
    expect(stepZoom(1, 1)).toBe(1.1)
    expect(stepZoom(1, -1)).toBe(0.9)
    expect(stepZoom(1.17, 1)).toBe(1.25)
    expect(stepZoom(5, 1)).toBe(5)
    expect(stepZoom(0.25, -1)).toBe(0.25)
  })
})

describe('marks', () => {
  const highlight: PdfMark = { id: 'h', kind: 'highlight', page: 0, color: '#ff0', rect: { x: 10, y: 10, width: 100, height: 20 } }
  const ink: PdfMark = { id: 'i', kind: 'ink', page: 0, color: '#f00', width: 2, points: [{ x: 0, y: 100 }, { x: 100, y: 100 }] }
  const note: TextMark = { id: 't', kind: 'text', page: 1, color: '#00f', at: { x: 50, y: 50 }, angle: 90, size: 10, lines: ['a', 'b'], width: 30 }

  it('hit-tests each kind in user space', () => {
    expect(hitMark(highlight, { x: 50, y: 25 }, 0)).toBe(true)
    expect(hitMark(highlight, { x: 50, y: 40 }, 0)).toBe(false)
    expect(hitMark(highlight, { x: 50, y: 33 }, 4)).toBe(true)
    expect(hitMark(ink, { x: 50, y: 103 }, 2.5)).toBe(true)
    expect(hitMark(ink, { x: 50, y: 106 }, 2.5)).toBe(false)
    // A note at 90°: its baseline runs up the page, its lines stack towards +x.
    expect(hitMark(note, { x: 50, y: 70 }, 0)).toBe(true)
    expect(hitMark(note, { x: 58, y: 70 }, 0)).toBe(true)
    expect(hitMark(note, { x: 50, y: 85 }, 0)).toBe(false)
    expect(hitMark(note, { x: 30, y: 70 }, 0)).toBe(false)
  })

  it('finds the topmost mark on the right page', () => {
    const over: PdfMark = { ...highlight, id: 'h2' }
    expect(markAt([highlight, over, note], 0, { x: 20, y: 20 }, 1)?.id).toBe('h2')
    expect(markAt([highlight, over], 1, { x: 20, y: 20 }, 1)).toBeUndefined()
  })

  it('simplifies a stroke but keeps its corners', () => {
    const line = Array.from({ length: 50 }, (_, i) => ({ x: i, y: 0 }))
    const corner = [...line, ...Array.from({ length: 50 }, (_, i) => ({ x: 49, y: i + 1 }))]
    const s = simplifyStroke(corner, 0.5)
    expect(s).toEqual([{ x: 0, y: 0 }, { x: 49, y: 0 }, { x: 49, y: 50 }])
    expect(simplifyStroke([{ x: 1, y: 1 }], 1)).toEqual([{ x: 1, y: 1 }])
  })

  it('writes ink as an SVG path in a flipped y axis', () => {
    expect(inkSvgPath([{ x: 1, y: 2 }, { x: 3.333, y: 4 }])).toBe('M1 -2 L3.33 -4')
    expect(inkSvgPath([{ x: 5, y: 5 }])).toBe('M5 -5 L5 -5')
    expect(inkSvgPath([])).toBe('')
  })

  it('parses colours', () => {
    expect(hexToRgb('#ff0000')).toEqual([1, 0, 0])
    expect(hexToRgb('#0f0')).toEqual([0, 1, 0])
    expect(hexToRgb('nope')).toEqual([0, 0, 0])
  })
})

describe('text notes', () => {
  const measure = (s: string) => s.length

  it('wraps words, keeps paragraphs and breaks a word longer than a line', () => {
    expect(wrapText('the quick brown fox', 10, measure)).toEqual(['the quick', 'brown fox'])
    expect(wrapText('one\n\ntwo', 10, measure)).toEqual(['one', '', 'two'])
    expect(wrapText('abcdefghijklmnop', 5, measure)).toEqual(['abcde', 'fghij', 'klmno', 'p'])
    expect(wrapText('  indented line here', 12, measure)).toEqual(['  indented', 'line here'])
    expect(wrapText('trailing\n\n', 20, measure)).toEqual(['trailing'])
  })

  it('keeps what Helvetica can draw and replaces the rest', () => {
    expect(toWinAnsi('café “quoted” – 5 € ™')).toBe('café “quoted” – 5 € ™')
    expect(toWinAnsi('漢字 ok')).toBe('?? ok')
    expect(toWinAnsi('a\tb c­d')).toBe('a b cd')
    expect(toWinAnsi('café')).toBe('café')
    expect(toWinAnsi('line\nnext')).toBe('line\nnext')
  })
})

describe('undo history', () => {
  it('commits, undoes and redoes snapshots', () => {
    let h = createHistory(0)
    h = commitHistory(h, 1)
    h = commitHistory(h, 2)
    expect(h.present).toBe(2)
    h = undoHistory(h)
    expect(h.present).toBe(1)
    h = redoHistory(h)
    expect(h.present).toBe(2)
    h = undoHistory(undoHistory(h))
    expect(h.present).toBe(0)
    expect(undoHistory(h)).toBe(h)
    h = commitHistory(h, 5)
    expect(h.future).toEqual([])
    expect(redoHistory(h)).toBe(h)
    expect(commitHistory(h, h.present)).toBe(h)
  })

  it('drops the oldest steps past the limit', () => {
    let h = createHistory(0)
    for (let i = 1; i <= 10; i++) h = commitHistory(h, i, 3)
    expect(h.past).toEqual([7, 8, 9])
  })
})

describe('search', () => {
  // Two runs on one line, then a run on the next line.
  const runs: TextRun[] = [
    { str: 'Hello Wor', transform: [10, 0, 0, 10, 100, 700], width: 45, height: 10 },
    { str: 'ld again', transform: [10, 0, 0, 10, 145, 700], width: 40, height: 10, hasEOL: true },
    { str: 'hello', transform: [10, 0, 0, 10, 100, 680], width: 25, height: 10 }
  ]

  it('finds case-insensitive matches across runs and line ends', () => {
    const page = buildPageText(runs)
    expect(page.text).toBe('hello world again hello')
    expect(findAll(page.text, 'HELLO')).toEqual([[0, 5], [18, 23]])
    expect(findAll(page.text, 'again  hello')).toEqual([[12, 23]])
    expect(findAll(page.text, '  ')).toEqual([])
  })

  it('turns a hit spanning two runs into one rect per run', () => {
    const page = buildPageText(runs)
    const [[s, e]] = findAll(page.text, 'world') as [[number, number]]
    const rects = hitRects(runs, page, s, e)
    expect(rects).toHaveLength(2)
    expect(rects[0]!.x).toBeCloseTo(130)
    expect(rects[0]!.width).toBeCloseTo(15)
    expect(rects[1]!.x).toBeCloseTo(145)
    expect(rects[1]!.width).toBeCloseTo(10)
    expect(rects[0]!.y).toBeCloseTo(698)
    expect(rects[0]!.height).toBeCloseTo(11.5)
  })

  it('boxes rotated text', () => {
    const up: TextRun[] = [{ str: 'abcd', transform: [0, 10, -10, 0, 50, 50], width: 40, height: 10 }]
    const [hit] = searchPage(3, up, 'bc')
    expect(hit!.page).toBe(3)
    const r = hit!.rects[0]!
    expect(r.y).toBeCloseTo(60)
    expect(r.height).toBeCloseTo(20)
    expect(r.x).toBeCloseTo(40.5)
    expect(r.width).toBeCloseTo(11.5)
  })
})
