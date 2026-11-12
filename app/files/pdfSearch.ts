// Text search over pdf.js text content: find a query in a page's text runs and turn each
// hit into rectangles in PDF user space, which the page overlay draws like any other mark.
//
// A page's runs are joined into one string (a line end becomes a space) so a phrase that
// pdf.js split across runs or lines still matches; a hit spanning runs yields one rect per
// run. Positions inside a run are interpolated by character count — exact for monospaced
// text and close enough to mark a word in proportional text.

import type { PdfRect } from './pdfView'

/** The part of a pdf.js TextItem this needs. */
export interface TextRun {
  str: string
  /** Text matrix × CTM: [a, b, c, d, e, f] in user space. */
  transform: number[]
  /** Advance width along the run, user space. */
  width: number
  /** Font height, user space. */
  height: number
  hasEOL?: boolean
}

export interface PageText {
  text: string
  /** Where each run sits in `text`. */
  spans: Array<{ start: number, end: number, run: number }>
}

/** Lower-case per character, keeping offsets aligned (a few characters grow when lowered). */
export function foldCase(s: string): string {
  let out = ''
  for (const ch of s) {
    const low = ch.toLowerCase()
    out += low.length === ch.length ? low : ch
  }
  return out
}

export function buildPageText(runs: readonly TextRun[]): PageText {
  let text = ''
  const spans: PageText['spans'] = []
  runs.forEach((run, i) => {
    const start = text.length
    text += run.str
    spans.push({ start, end: text.length, run: i })
    if (run.hasEOL && !/\s$/.test(text)) text += ' '
  })
  return { text: foldCase(text), spans }
}

/** Start/end offsets of every (case-insensitive) occurrence of `query` in `text`. */
export function findAll(text: string, query: string): Array<[number, number]> {
  const q = foldCase(query.replace(/\s+/g, ' ').trim())
  if (!q) return []
  const out: Array<[number, number]> = []
  let at = text.indexOf(q)
  while (at !== -1) {
    out.push([at, at + q.length])
    at = text.indexOf(q, at + q.length)
  }
  return out
}

function runRect(run: TextRun, from: number, to: number): PdfRect | null {
  const len = run.str.length
  if (!len || to <= from) return null
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = run.transform
  const height = run.height || Math.hypot(c, d) || 1
  const angle = Math.atan2(b, a)
  const ux = Math.cos(angle)
  const uy = Math.sin(angle)
  const s0 = run.width * from / len
  const s1 = run.width * to / len
  // A glyph box: a little below the baseline to a little above the font height.
  const lo = -0.2 * height
  const hi = 0.95 * height
  const xs: number[] = []
  const ys: number[] = []
  for (const s of [s0, s1]) {
    for (const v of [lo, hi]) {
      xs.push(e + ux * s - uy * v)
      ys.push(f + uy * s + ux * v)
    }
  }
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

/** The rectangles covering text offsets [start, end) of a page. */
export function hitRects(runs: readonly TextRun[], page: PageText, start: number, end: number): PdfRect[] {
  const out: PdfRect[] = []
  for (const span of page.spans) {
    if (span.end <= start || span.start >= end) continue
    const r = runRect(runs[span.run]!, Math.max(start, span.start) - span.start, Math.min(end, span.end) - span.start)
    if (r) out.push(r)
  }
  return out
}

export interface SearchHit {
  /** Source page index. */
  page: number
  rects: PdfRect[]
}

/** Every hit of `query` on one page, in reading order. */
export function searchPage(page: number, runs: readonly TextRun[], query: string): SearchHit[] {
  const text = buildPageText(runs)
  return findAll(text.text, query)
    .map(([s, e]) => ({ page, rects: hitRects(runs, text, s, e) }))
    .filter((h) => h.rects.length > 0)
}
