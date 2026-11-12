// The marks the PDF editor adds — highlights, ink strokes and text notes — and the undo
// history they live in.
//
// Every mark is stored in PDF user space against its SOURCE page index (the page's place in
// the stored file), so it survives zoom, rotation and reordering untouched, and pdf-lib can
// flatten it onto that page on save (applyPdfEdits in ./pdfPageOps) without any conversion.
// Only the marks added in this editing session exist here: the file's own annotations are
// part of what pdf.js draws and are never edited.

import type { PdfPoint, PdfRect } from './pdfView'

export type PdfTool = 'none' | 'highlight' | 'ink' | 'text' | 'erase'

interface MarkBase {
  id: string
  /** Source page index (0-based, in the stored file). */
  page: number
  /** `#rrggbb`. */
  color: string
}
export interface HighlightMark extends MarkBase { kind: 'highlight', rect: PdfRect }
export interface InkMark extends MarkBase { kind: 'ink', points: PdfPoint[], width: number }
export interface TextMark extends MarkBase {
  kind: 'text'
  /** Baseline origin of the first line. */
  at: PdfPoint
  /** Baseline direction, degrees counter-clockwise in user space (0 = upright page). */
  angle: number
  size: number
  /** Already wrapped and WinAnsi-safe: drawn exactly as stored. */
  lines: string[]
  /** Width of the longest line, user-space units (for hit tests). */
  width: number
}
export type PdfMark = HighlightMark | InkMark | TextMark

export const HIGHLIGHT_COLORS = ['#ffd400', '#7ee081', '#5ec8ff', '#ff8ad8']
export const PEN_COLORS = ['#e5372b', '#1e5bd8', '#111111', '#14833b']
export const HIGHLIGHT_OPACITY = 0.35
export const INK_WIDTH = 2
export const TEXT_SIZE = 14
/** Line pitch and first-baseline offset of a note, in ems (matches the note's textarea). */
export const TEXT_LINE_HEIGHT = 1.25
export const TEXT_BASELINE = 0.95

export function newMarkId(): string {
  return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

// ── Hit testing (the eraser) ────────────────────────────────────────────────

function distToSegment(p: PdfPoint, a: PdfPoint, b: PdfPoint): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/** A note's box in its own frame: u along the baseline, v up from the first baseline. */
export function textMarkFrame(m: TextMark): { u0: number, u1: number, v0: number, v1: number } {
  const lead = m.size * TEXT_LINE_HEIGHT
  return {
    u0: 0,
    u1: m.width,
    v0: -((m.lines.length - 1) * lead + (TEXT_LINE_HEIGHT - TEXT_BASELINE) * m.size),
    v1: TEXT_BASELINE * m.size
  }
}

/** Is `p` (user space) on the mark, within `tol` user-space units? */
export function hitMark(m: PdfMark, p: PdfPoint, tol: number): boolean {
  if (m.kind === 'highlight') {
    const r = m.rect
    return p.x >= r.x - tol && p.x <= r.x + r.width + tol && p.y >= r.y - tol && p.y <= r.y + r.height + tol
  }
  if (m.kind === 'ink') {
    const reach = tol + m.width / 2
    if (m.points.length === 1) return Math.hypot(p.x - m.points[0]!.x, p.y - m.points[0]!.y) <= reach
    for (let i = 1; i < m.points.length; i++) {
      if (distToSegment(p, m.points[i - 1]!, m.points[i]!) <= reach) return true
    }
    return false
  }
  const r = m.angle * Math.PI / 180
  const dx = p.x - m.at.x
  const dy = p.y - m.at.y
  const u = dx * Math.cos(r) + dy * Math.sin(r)
  const v = -dx * Math.sin(r) + dy * Math.cos(r)
  const f = textMarkFrame(m)
  return u >= f.u0 - tol && u <= f.u1 + tol && v >= f.v0 - tol && v <= f.v1 + tol
}

/** The topmost (last added) mark on `page` under `p`. */
export function markAt(marks: readonly PdfMark[], page: number, p: PdfPoint, tol: number): PdfMark | undefined {
  for (let i = marks.length - 1; i >= 0; i--) {
    const m = marks[i]!
    if (m.page === page && hitMark(m, p, tol)) return m
  }
  return undefined
}

// ── Ink ─────────────────────────────────────────────────────────────────────

/** Ramer–Douglas–Peucker: a freehand stroke samples every pointer event; most of those
 *  points are redundant and would only bloat the saved content stream. */
export function simplifyStroke(points: readonly PdfPoint[], tolerance: number): PdfPoint[] {
  if (points.length <= 2) return points.slice()
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const stack: Array<[number, number]> = [[0, points.length - 1]]
  while (stack.length) {
    const [s, e] = stack.pop()!
    let max = 0
    let at = -1
    for (let i = s + 1; i < e; i++) {
      const d = distToSegment(points[i]!, points[s]!, points[e]!)
      if (d > max) {
        max = d
        at = i
      }
    }
    if (at >= 0 && max > tolerance) {
      keep[at] = 1
      stack.push([s, at], [at, e])
    }
  }
  return points.filter((_, i) => keep[i])
}

/** An ink stroke as an SVG path for pdf-lib's drawSvgPath drawn at origin (0, 0): SVG's y
 *  axis points down, so user-space y is negated. A single point becomes a zero-length
 *  segment, which a round cap draws as a dot. */
export function inkSvgPath(points: readonly PdfPoint[]): string {
  if (!points.length) return ''
  const fmt = (n: number) => String(Math.round(n * 100) / 100)
  const pts = points.length === 1 ? [points[0]!, points[0]!] : points
  return pts.map((p, i) => `${i ? 'L' : 'M'}${fmt(p.x)} ${fmt(-p.y)}`).join(' ')
}

// ── Text ────────────────────────────────────────────────────────────────────

/** Greedy word wrap of `text` (explicit newlines kept) to `maxWidth`, as measured by
 *  `measure`. A word longer than a line is broken between characters. */
export function wrapText(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const breakWord = (word: string): string[] => {
    const parts: string[] = []
    let part = ''
    for (const ch of word) {
      if (part && measure(part + ch) > maxWidth) {
        parts.push(part)
        part = ''
      }
      part += ch
    }
    return part ? [...parts, part] : parts
  }
  const out: string[] = []
  for (const para of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = ''
    let wrapped = false
    for (const tok of para.match(/\S+|\s+/g) ?? []) {
      // Spaces carry over inside a line (and as a paragraph's indent), never onto a new one.
      if (/^\s/.test(tok)) {
        if (line || !wrapped) line += tok
        continue
      }
      if (measure((line + tok).trimEnd()) <= maxWidth) {
        line += tok
        continue
      }
      if (line.trim()) out.push(line.trimEnd())
      wrapped = true
      const parts = measure(tok) <= maxWidth ? [tok] : breakWord(tok)
      out.push(...parts.slice(0, -1))
      line = parts[parts.length - 1] ?? ''
    }
    out.push(line.trimEnd())
  }
  while (out.length > 1 && out[out.length - 1] === '') out.pop()
  return out
}

// The 0x80–0x9F block of WinAnsiEncoding. Everything else it holds is printable Latin-1.
const WIN_ANSI_EXTRA = new Set([
  0x20AC, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039,
  0x0152, 0x017D, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122,
  0x0161, 0x203A, 0x0153, 0x017E, 0x0178
])

/** Notes are drawn with the standard Helvetica (no font file to embed), which encodes
 *  WinAnsi only: anything outside it becomes '?', here — so the note shows what will be
 *  saved — rather than failing the save. */
export function toWinAnsi(text: string): string {
  let out = ''
  for (const ch of text.normalize('NFC')) {
    const cp = ch.codePointAt(0)!
    if (ch === '\n') out += ch
    else if (ch === '\t') out += ' '
    else if ((cp >= 0x20 && cp <= 0x7E) || (cp >= 0xA1 && cp <= 0xFF && cp !== 0xAD) || WIN_ANSI_EXTRA.has(cp)) out += ch
    else if (cp === 0xA0) out += ' '
    else if (cp === 0xAD) continue
    else out += '?'
  }
  return out
}

/** `#rgb` / `#rrggbb` → [r, g, b] in 0..1. */
export function hexToRgb(hex: string): [number, number, number] {
  let h = hex.replace('#', '').trim()
  if (h.length === 3) h = h.split('').map((c) => c + c).join('')
  const n = Number.parseInt(h.slice(0, 6), 16)
  if (!Number.isFinite(n)) return [0, 0, 0]
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

// ── Undo history ────────────────────────────────────────────────────────────

/** Snapshots of an immutable edit state. */
export interface EditHistory<T> {
  past: T[]
  present: T
  future: T[]
}

export const HISTORY_LIMIT = 200

export function createHistory<T>(initial: T): EditHistory<T> {
  return { past: [], present: initial, future: [] }
}

export function commitHistory<T>(h: EditHistory<T>, next: T, limit = HISTORY_LIMIT): EditHistory<T> {
  if (next === h.present) return h
  const past = [...h.past, h.present]
  if (past.length > limit) past.splice(0, past.length - limit)
  return { past, present: next, future: [] }
}

export function undoHistory<T>(h: EditHistory<T>): EditHistory<T> {
  if (!h.past.length) return h
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1]!, future: [h.present, ...h.future] }
}

export function redoHistory<T>(h: EditHistory<T>): EditHistory<T> {
  if (!h.future.length) return h
  return { past: [...h.past, h.present], present: h.future[0]!, future: h.future.slice(1) }
}
