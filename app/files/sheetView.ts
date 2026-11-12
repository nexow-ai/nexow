// Pure helpers for the spreadsheet grid: clipboard text (TSV, the format every
// spreadsheet copies and pastes), column offsets for virtualization, and Ctrl+Arrow jumps.

import type { CellAddr } from './sheetAddress'

/** The selected block: `anchor` is the active cell, `focus` the corner shift/drag moves.
 *  A whole column runs to row MAX_ROWS - 1, a whole row to column MAX_COLS - 1. */
export interface SheetSelection { anchor: CellAddr, focus: CellAddr }

/** A cell being typed into, from the cell itself or the formula bar. */
export interface SheetDraft {
  r: number
  c: number
  text: string
  /** 'enter': typing replaced the cell, arrows commit and move (Excel's Enter mode);
   *  'edit': F2 / double-click / the bar, arrows move the caret. */
  mode: 'enter' | 'edit'
  origin: 'cell' | 'bar'
}

/** Rows of cell texts as TSV; a value holding a tab, newline or quote is quoted. */
export function toTsv(rows: string[][]): string {
  return rows
    .map((row) => row.map((v) => (/[\t\n\r"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join('\t'))
    .join('\n')
}

/** TSV (as Excel, Sheets and LibreOffice copy it) → rows of texts. Quoted fields may
 *  hold tabs and newlines; one trailing newline is not an extra row. */
export function parseTsv(text: string): string[][] {
  const src = text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  const rows: string[][] = []
  let row: string[] = []
  let i = 0
  for (;;) {
    let value = ''
    if (src[i] === '"') {
      i++
      for (;;) {
        if (i >= src.length) break
        if (src[i] === '"') {
          if (src[i + 1] === '"') {
            value += '"'
            i += 2
            continue
          }
          i++
          break
        }
        value += src[i++]
      }
      // Anything after the closing quote up to the separator belongs to the value.
      while (i < src.length && src[i] !== '\t' && src[i] !== '\n') value += src[i++]
    } else {
      while (i < src.length && src[i] !== '\t' && src[i] !== '\n') value += src[i++]
    }
    row.push(value)
    if (i >= src.length) {
      rows.push(row)
      return rows
    }
    if (src[i] === '\n') {
      rows.push(row)
      row = []
    }
    i++
  }
}

/** Left edge of each column (length n + 1: the last entry is the total width). */
export function colOffsets(n: number, width: (c: number) => number): Float64Array {
  const out = new Float64Array(n + 1)
  for (let c = 0; c < n; c++) out[c + 1] = out[c]! + width(c)
  return out
}

/** The column under x (offsets from colOffsets), clamped to [0, n - 1]. */
export function colAt(offsets: Float64Array, x: number): number {
  let lo = 0
  let hi = offsets.length - 2
  if (hi < 0) return 0
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (offsets[mid]! <= x) lo = mid
    else hi = mid - 1
  }
  return lo
}

/**
 * Where Ctrl+Arrow lands from `from`, stepping by `step` (±1) up to `limit` (inclusive)
 * or 0: inside a block of filled cells, its far edge; otherwise the next filled cell;
 * with nothing ahead, the end.
 */
export function jumpTarget(filled: (i: number) => boolean, from: number, step: 1 | -1, limit: number): number {
  const end = step > 0 ? limit : 0
  if (from === end) return from
  let i = from + step
  if (filled(from) && filled(i)) {
    while (i !== end && filled(i + step)) i += step
    return i
  }
  while (i !== end && !filled(i)) i += step
  return i
}

export interface GridWindow { r0: number, r1: number, c0: number, c1: number }

/** The rows and columns to render at a scroll position: blocks of 8 rows with a margin
 *  (and columns in pairs), so scrolling re-renders every few rows, not every pixel. */
export function gridWindow(
  v: { top: number, left: number, width: number, height: number },
  rowH: number,
  offsets: Float64Array,
  nRows: number
): GridWindow {
  const first = Math.floor(v.top / rowH)
  const r0 = Math.max(0, first - (first % 8) - 8)
  const c0 = Math.max(0, colAt(offsets, v.left) - 1)
  return {
    r0,
    r1: Math.max(r0, Math.min(nRows - 1, r0 + Math.ceil(v.height / rowH) + 24)),
    c0: c0 - (c0 % 2),
    c1: Math.min(offsets.length - 2, colAt(offsets, v.left + v.width) + 2)
  }
}

export function sameWindow(a: GridWindow | undefined, b: GridWindow): boolean {
  return !!a && a.r0 === b.r0 && a.r1 === b.r1 && a.c0 === b.c0 && a.c1 === b.c1
}

export interface CellRun { text: string, align: 'left' | 'right' | 'center', w: number, spill: number }

/** Long left-aligned text runs on over empty neighbours, as in Excel (at ~7px a
 *  character; at most 12 columns). Sets `spill` to the width it may use. */
export function spillText(cells: CellRun[]): void {
  cells.forEach((v, i) => {
    if (!v.text || v.align !== 'left' || v.text.length * 7 < v.w) return
    let w = v.w
    for (let j = i + 1; j < cells.length && !cells[j]!.text && j - i <= 12; j++) w += cells[j]!.w
    if (w > v.w) v.spill = w
  })
}

export type GridKeyAction =
  | { kind: 'move', dr: number, dc: number, extend: boolean, jump: boolean }
  | { kind: 'home', top: boolean, extend: boolean }
  | { kind: 'end', extend: boolean }
  | { kind: 'edit', text: string | null }
  | { kind: 'selectAll' | 'collapse' | 'clear' | 'undo' | 'redo' }

type KeyLike = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>

/**
 * What a key does on the focused grid (not in a cell editor), Excel's way: arrows move
 * (Shift extends, Ctrl/⌘ jumps to the data's edge), Tab/Enter step, Page keys move a
 * screen (`page` rows). In edit mode, a printable key starts typing into the cell, F2
 * edits it, Delete/Backspace clear, Ctrl+Z/Y undo and redo. null: not ours.
 */
export function gridKeyAction(e: KeyLike, editing: boolean, page: number): GridKeyAction | null {
  const mod = e.ctrlKey || e.metaKey
  const extend = e.shiftKey
  const lower = e.key.toLowerCase()
  const arrow = ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] } as Record<string, [number, number] | undefined>)[e.key]
  if (arrow) return { kind: 'move', dr: arrow[0], dc: arrow[1], extend, jump: mod }
  switch (e.key) {
    case 'Tab': return { kind: 'move', dr: 0, dc: extend ? -1 : 1, extend: false, jump: false }
    case 'Enter': return { kind: 'move', dr: extend ? -1 : 1, dc: 0, extend: false, jump: false }
    case 'PageDown': return { kind: 'move', dr: page, dc: 0, extend, jump: false }
    case 'PageUp': return { kind: 'move', dr: -page, dc: 0, extend, jump: false }
    case 'Home': return { kind: 'home', top: mod, extend }
  }
  if (e.key === 'End' && mod) return { kind: 'end', extend }
  if (mod && lower === 'a') return { kind: 'selectAll' }
  if (!editing) return null
  // Escape would close a full-screen viewer and lose the edits; here it only collapses
  // the selection.
  if (e.key === 'Escape') return { kind: 'collapse' }
  if (e.key === 'F2') return { kind: 'edit', text: null }
  if (e.key === 'Delete' || e.key === 'Backspace') return { kind: 'clear' }
  if (mod && (lower === 'y' || (lower === 'z' && extend))) return { kind: 'redo' }
  if (mod && lower === 'z') return { kind: 'undo' }
  if (e.key.length === 1 && !mod && !e.altKey) return { kind: 'edit', text: e.key }
  return null
}

/** CSS box of a block of cells in the cell layer, clamped to the rendered grid. */
export function cellBox(offsets: Float64Array, rowH: number, nRows: number, r1: number, c1: number, r2 = r1, c2 = c1) {
  const last = offsets.length - 2
  const a = Math.min(c1, last)
  const b = Math.max(a, Math.min(c2, last))
  return {
    left: `${offsets[a]}px`,
    top: `${r1 * rowH}px`,
    width: `${offsets[b + 1]! - offsets[a]!}px`,
    height: `${(Math.max(r1, Math.min(r2, nRows - 1)) - r1 + 1) * rowH}px`
  }
}

/** The scroll position that brings a cell box into a viewport (`inset`: the sticky
 *  headers' sizes), changing as little as possible. */
export function scrollToShow(
  view: { top: number, left: number, width: number, height: number },
  cell: { x: number, y: number, w: number, h: number },
  inset: { top: number, left: number }
): { top: number, left: number } {
  const viewH = view.height - inset.top
  const viewW = view.width - inset.left
  let { top, left } = view
  if (cell.y < top) top = cell.y
  else if (cell.y + cell.h > top + viewH) top = cell.y + cell.h - viewH
  if (cell.x < left) left = cell.x
  else if (cell.x + cell.w > left + viewW) left = Math.min(cell.x, cell.x + cell.w - viewW)
  return { top, left }
}
