// The spreadsheet editor's workbook: sheets of sparse cells read from SheetJS, the edits
// the editor makes (cells, rows, columns, sheets, column widths) with undo/redo, and the
// SheetJS workbook a save writes.
//
// Cells are SheetJS cell objects ({ t, v, f, w, z, … }) and are NEVER mutated: an edit or
// a recalculation stores a new object. That is what lets an undo snapshot share them —
// a snapshot copies the row arrays, not the cells.

import type { CellObject, WorkBook, WorkSheet } from 'xlsx'
import { MAX_COLS, MAX_ROWS, parseCellName, parseRangeName, rangeName, type RangeAddr } from './sheetAddress'
import { Calc, cellKey, type CalcHost, type FormulaInfo } from './sheetCalc'
import { FormulaSyntaxError, dropSheetFromFormula, normalizeFormula, renameSheetInFormula, shiftFormula, shiftSpan, type RowColEdit } from './sheetFormula'
import { ERROR_CODES, SheetError, dateToSerial, formatGeneral, parseNumberText, type ErrorCode, type Scalar } from './sheetValues'

export interface SheetCell {
  t: 'n' | 's' | 'b' | 'e' | 'd' | 'z'
  v?: number | string | boolean | Date
  f?: string
  /** An array formula's range (kept, never recalculated). */
  F?: string
  w?: string
  z?: string | number
  /** Typed in this editor (not read from the file): an unknown function is #NAME?. */
  typed?: boolean
  /** A formula this editor couldn't recalculate; `v` is the value the file was saved with. */
  stale?: boolean
  // Carried to the saved file untouched.
  c?: unknown
  l?: unknown
  s?: unknown
}

export interface ColInfo { wpx?: number, wch?: number, width?: number, hidden?: boolean, [k: string]: unknown }
export interface RowInfo { hpx?: number, hpt?: number, hidden?: boolean, [k: string]: unknown }
export interface MergeRange { s: { r: number, c: number }, e: { r: number, c: number } }

export interface Sheet {
  /** Stable across renames and moves (undo entries point at it). */
  id: number
  name: string
  rows: (SheetCell | undefined)[][]
  cols: (ColInfo | undefined)[]
  rowInfo: (RowInfo | undefined)[]
  merges: MergeRange[]
  /** 0 visible, 1 hidden, 2 very hidden. */
  hidden: number
}

export interface BookOptions {
  /** Format a number with a number format code (SheetJS's SSF.format). */
  format?: (fmt: string | number, v: number) => string
  now?: () => Date
  /** A CSV: formulas carry no cached value and are computed on load. */
  csv?: boolean
}

/** The bits of SheetJS's `utils` a save needs (the module itself is loaded lazily). */
export interface SheetUtils {
  book_new: () => WorkBook
  book_append_sheet: (wb: WorkBook, ws: WorkSheet, name?: string) => unknown
}

export const DEFAULT_COL_PX = 64

/** How the editor reads a file with XLSX.read: formulas, number formats, dates, column
 *  widths (`cellStyles` is what brings `!cols`), dense rows (fast for big sheets). */
export const SHEET_READ_OPTS = { type: 'array', cellFormula: true, cellNF: true, cellDates: true, cellStyles: true, dense: true } as const

/** What a save writes for a source extension: .xls is saved as .xlsx (SheetJS writes
 *  the modern format), a CSV stays CSV (its first sheet). */
export function saveFormat(ext: string): { bookType: 'xlsx' | 'csv', ext: string, mime: string } {
  return ext === 'csv'
    ? { bookType: 'csv', ext: 'csv', mime: 'text/csv' }
    : { bookType: 'xlsx', ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
}

const ERROR_NUMBERS: Partial<Record<ErrorCode, number>> = {
  '#NULL!': 0x00, '#DIV/0!': 0x07, '#VALUE!': 0x0F, '#REF!': 0x17, '#NAME?': 0x1D, '#NUM!': 0x24, '#N/A': 0x2A, '#GETTING_DATA': 0x2B
}
const ERROR_BY_NUMBER = new Map(Object.entries(ERROR_NUMBERS).map(([k, v]) => [v, k as ErrorCode]))

export function cellError(cell: SheetCell): SheetError {
  if (cell.w && (ERROR_CODES as readonly string[]).includes(cell.w)) return SheetError.of(cell.w as ErrorCode)
  return SheetError.of(ERROR_BY_NUMBER.get(Number(cell.v)) ?? '#VALUE!')
}

/** A cell's value as the evaluator reads it (dates are serial numbers). */
export function cellScalar(cell: SheetCell | undefined): Scalar {
  if (!cell || cell.v === undefined) return null
  switch (cell.t) {
    case 'n': return typeof cell.v === 'number' ? cell.v : Number(cell.v)
    case 's': return String(cell.v)
    case 'b': return !!cell.v
    case 'e': return cellError(cell)
    case 'd': return dateToSerial(cell.v instanceof Date ? cell.v : new Date(String(cell.v)))
    default: return null
  }
}

function resultCell(prev: SheetCell, v: Scalar): SheetCell {
  const { w: _w, stale: _s, h: _h, r: _r, ...rest } = prev as SheetCell & { h?: unknown, r?: unknown }
  if (v instanceof SheetError) return { ...rest, t: 'e', v: ERROR_NUMBERS[v.code] ?? 0x0F, w: v.code }
  if (typeof v === 'number') return { ...rest, t: 'n', v }
  if (typeof v === 'boolean') return { ...rest, t: 'b', v }
  return { ...rest, t: 's', v: v ?? '' }
}

/** Number formats that show a date or time (format code or built-in id). */
export function isDateFormat(z: string | number | undefined): boolean {
  if (typeof z === 'number') return (z >= 14 && z <= 22) || (z >= 45 && z <= 47)
  if (!z || /^general$/i.test(z)) return false
  return /[dmyhs]/i.test(z.replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''))
}

function isoDate(serial: number): string {
  const d = new Date(Math.round((serial - 25_569) * 86_400_000))
  const day = d.toISOString().slice(0, 10)
  const time = d.toISOString().slice(11, 19)
  return time === '00:00:00' ? day : `${day} ${time.endsWith(':00') ? time.slice(0, 5) : time}`
}

const textCache = new WeakMap<SheetCell, string>()

/** What a cell shows: the file's formatted text while it's untouched, else its value in
 *  its number format, else a General rendering. */
export function cellText(cell: SheetCell | undefined, format?: BookOptions['format']): string {
  if (!cell) return ''
  if (cell.w !== undefined) return cell.w
  const hit = textCache.get(cell)
  if (hit !== undefined) return hit
  let out: string
  switch (cell.t) {
    case 's': out = String(cell.v ?? ''); break
    case 'b': out = cell.v ? 'TRUE' : 'FALSE'; break
    case 'e': out = cellError(cell).code; break
    case 'z': out = ''; break
    default: {
      const n = cellScalar(cell)
      if (typeof n !== 'number') {
        out = ''
        break
      }
      const z = cell.z ?? (cell.t === 'd' ? 'yyyy-mm-dd' : undefined)
      out = ''
      if (format && z !== undefined && z !== 'General') {
        try {
          out = format(z, n)
        } catch {
          out = ''
        }
      }
      if (!out) out = isDateFormat(z) ? isoDate(n) : format ? format('General', n) : formatGeneral(n, 10)
    }
  }
  textCache.set(cell, out)
  return out
}

/** What the formula bar and the cell editor start from. */
export function cellEditText(cell: SheetCell | undefined): string {
  if (!cell) return ''
  if (cell.f) return `=${cell.f}`
  switch (cell.t) {
    case 'b': return cell.v ? 'TRUE' : 'FALSE'
    case 'e': return cellError(cell).code
    case 'z': return ''
    case 's': {
      const s = String(cell.v ?? '')
      // Text that would read back as something else keeps Excel's leading apostrophe.
      const back = parseInput(s)
      return 'cell' in back && back.cell?.t !== 's' ? `'${s}` : s
    }
    default: {
      const n = cellScalar(cell)
      if (typeof n !== 'number') return ''
      if (cell.t === 'd' || isDateFormat(cell.z)) return isoDate(n)
      if (typeof cell.z === 'string' && cell.z.includes('%')) return `${formatGeneral(n * 100)}%`
      return formatGeneral(n)
    }
  }
}

export function cellAlign(cell: SheetCell | undefined): 'left' | 'right' | 'center' {
  if (!cell) return 'left'
  if (cell.t === 'n' || cell.t === 'd') return 'right'
  if (cell.t === 'b' || cell.t === 'e') return 'center'
  return 'left'
}

/** What typing `text` into a cell stores: `{ cell }` (undefined clears it), or
 *  `{ error }` for a formula that doesn't parse. */
export function parseInput(text: string): { cell: SheetCell | undefined } | { error: string } {
  if (text === '') return { cell: undefined }
  if (text.startsWith("'")) return { cell: { t: 's', v: text.slice(1) } }
  if (text.startsWith('=') && text.length > 1) {
    try {
      return { cell: { t: 'n', f: normalizeFormula(text.slice(1)), typed: true } }
    } catch (err) {
      return { error: err instanceof FormulaSyntaxError ? err.message : 'Invalid formula' }
    }
  }
  const trimmed = text.trim()
  const upper = trimmed.toUpperCase()
  if (upper === 'TRUE' || upper === 'FALSE') return { cell: { t: 'b', v: upper === 'TRUE' } }
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(trimmed)
  if (iso) {
    const [, y, mo, d, h, mi, s] = iso
    const ms = Date.UTC(+y!, +mo! - 1, +d!, +(h ?? 0), +(mi ?? 0), +(s ?? 0))
    if (!Number.isNaN(ms)) return { cell: { t: 'n', v: ms / 86_400_000 + 25_569, z: h ? 'yyyy-mm-dd hh:mm' : 'yyyy-mm-dd' } }
  }
  const n = parseNumberText(trimmed)
  if (n !== null) {
    if (trimmed.endsWith('%')) return { cell: { t: 'n', v: n, z: /\.\d/.test(trimmed) ? '0.00%' : '0%' } }
    return { cell: { t: 'n', v: n } }
  }
  return { cell: { t: 's', v: text } }
}

function denseRows(ws: WorkSheet): (SheetCell | undefined)[][] {
  const data = (ws as { '!data'?: (SheetCell | undefined)[][] })['!data']
  if (data) return data
  const rows: (SheetCell | undefined)[][] = []
  for (const key of Object.keys(ws)) {
    if (key.startsWith('!')) continue
    const at = parseCellName(key)
    if (at) (rows[at.r] ??= [])[at.c] = ws[key] as SheetCell
  }
  return rows
}

function cloneMerge(m: MergeRange): MergeRange {
  return { s: { r: m.s.r, c: m.s.c }, e: { r: m.e.r, c: m.e.c } }
}

export type Restructure = 'rowsAbove' | 'rowsBelow' | 'deleteRows' | 'colsLeft' | 'colsRight' | 'deleteCols'

interface Snapshot { sheets: Sheet[], cost: number }

type Entry =
  | { id: number, kind: 'cells', sheet: number, before: Array<[number, number, SheetCell | undefined]>, after: Array<[number, number, SheetCell | undefined]> }
  | { id: number, kind: 'cols', sheet: number, before: (ColInfo | undefined)[], after: (ColInfo | undefined)[] }
  | { id: number, kind: 'snap', before: Snapshot, after: Snapshot }

/** Undo history may hold this many copied row slots (structural edits snapshot rows). */
const SNAPSHOT_BUDGET = 4_000_000
const MAX_UNDO = 200

export class SheetBook {
  sheets: Sheet[]
  /** Bumped on every change (the view's reactivity hook). */
  version = 0
  readonly format?: BookOptions['format']
  private readonly clock: () => Date
  private readonly calc: Calc
  private extents: Array<{ rows: number, cols: number } | undefined> = []
  private undoStack: Entry[] = []
  private redoStack: Entry[] = []
  private seq = 0
  private baseId = 0
  private nextSheetId: number
  private extra: { Names?: unknown, Props?: unknown } = {}

  constructor(sheets: Sheet[], opts: BookOptions = {}) {
    this.sheets = sheets.length ? sheets : [SheetBook.emptySheet(1, 'Sheet1')]
    this.format = opts.format
    this.clock = opts.now ?? (() => new Date())
    this.calc = new Calc(this.host())
    this.nextSheetId = Math.max(0, ...this.sheets.map((s) => s.id)) + 1
  }

  static emptySheet(id: number, name: string): Sheet {
    return { id, name, rows: [], cols: [], rowInfo: [], merges: [], hidden: 0 }
  }

  static fromWorkbook(wb: WorkBook, opts: BookOptions = {}): SheetBook {
    const sheets = wb.SheetNames.map((name, i): Sheet => {
      const ws = wb.Sheets[name] ?? {}
      return {
        id: i + 1,
        name,
        rows: denseRows(ws),
        cols: ((ws['!cols'] ?? []) as (ColInfo | undefined)[]).slice(),
        rowInfo: ((ws['!rows'] ?? []) as (RowInfo | undefined)[]).slice(),
        merges: (ws['!merges'] ?? []).map(cloneMerge),
        hidden: Number(wb.Workbook?.Sheets?.[i]?.Hidden ?? 0)
      }
    })
    const book = new SheetBook(sheets, opts)
    book.extra = { Names: wb.Workbook?.Names, Props: wb.Props }
    // A CSV's formulas, and formulas some tools save without a value, are computed now.
    const pending: number[] = []
    book.sheets.forEach((sh, s) => sh.rows.forEach((row, r) => row?.forEach((cell, c) => {
      if (!cell?.f) return
      if (opts.csv) row[c] = { ...cell, typed: true }
      if (opts.csv || cell.v === undefined) pending.push(cellKey(s, r, c))
    })))
    if (pending.length) book.calc.recalc(pending)
    return book
  }

  // ---- Reading --------------------------------------------------------------------

  cell(s: number, r: number, c: number): SheetCell | undefined {
    return this.sheets[s]?.rows[r]?.[c]
  }

  text(s: number, r: number, c: number): string {
    return cellText(this.cell(s, r, c), this.format)
  }

  /** Rows and columns in use (cells, merges); 0 × 0 for an empty sheet. */
  extent(s: number): { rows: number, cols: number } {
    let e = this.extents[s]
    if (!e) {
      const sh = this.sheets[s]
      let rows = 0
      let cols = 0
      sh?.rows.forEach((row, r) => {
        if (!row) return
        for (let c = row.length - 1; c >= 0; c--) {
          if (row[c]) {
            rows = r + 1
            if (c + 1 > cols) cols = c + 1
            break
          }
        }
      })
      for (const m of sh?.merges ?? []) {
        rows = Math.max(rows, m.e.r + 1)
        cols = Math.max(cols, m.e.c + 1)
      }
      this.extents[s] = e = { rows, cols }
    }
    return e
  }

  colWidth(s: number, c: number): number {
    const info = this.sheets[s]?.cols[c]
    if (!info) return DEFAULT_COL_PX
    if (info.hidden) return 0
    if (info.wpx) return Math.round(info.wpx)
    if (info.wch) return Math.round(info.wch * 7 + 5)
    if (info.width) return Math.round(info.width * 7 + 5)
    return DEFAULT_COL_PX
  }

  get dirty(): boolean {
    return (this.undoStack[this.undoStack.length - 1]?.id ?? this.baseId) !== 0
  }

  get canUndo(): boolean { return this.undoStack.length > 0 }
  get canRedo(): boolean { return this.redoStack.length > 0 }

  sheetIndex(name: string): number {
    const lower = name.toLowerCase()
    return this.sheets.findIndex((s) => s.name.toLowerCase() === lower)
  }

  /** The recalculation engine's view of this workbook. */
  private host(): CalcHost {
    return {
      sheetIndex: (name) => this.sheetIndex(name),
      cell: (s, r, c) => cellScalar(this.cell(s, r, c)),
      extent: (s) => this.extent(s),
      now: () => this.clock(),
      formula: (s, r, c): FormulaInfo | undefined => {
        const cell = this.cell(s, r, c)
        return cell?.f ? { f: cell.f, typed: !!cell.typed, array: !!cell.F } : undefined
      },
      forEachFormula: (fn) => this.sheets.forEach((sh, s) => sh.rows.forEach((row, r) => row?.forEach((cell, c) => {
        if (cell?.f) fn(s, r, c)
      }))),
      setResult: (s, r, c, value) => {
        const row = this.sheets[s]?.rows[r]
        const prev = row?.[c]
        if (!row || !prev) return
        row[c] = value === undefined ? { ...prev, stale: true } : resultCell(prev, value)
      }
    }
  }

  // ---- Cell edits ---------------------------------------------------------------

  /** Write cells, then recalculate what depends on them. One undo step. */
  setCells(s: number, edits: Array<{ r: number, c: number, cell: SheetCell | undefined }>): void {
    const sh = this.sheets[s]
    if (!sh) return
    const before: Array<[number, number, SheetCell | undefined]> = []
    const after: Array<[number, number, SheetCell | undefined]> = []
    for (const e of edits) {
      if (e.r < 0 || e.c < 0 || e.r >= MAX_ROWS || e.c >= MAX_COLS) continue
      const prev = sh.rows[e.r]?.[e.c]
      if (!prev && !e.cell) continue
      before.push([e.r, e.c, prev])
      after.push([e.r, e.c, e.cell])
    }
    if (!after.length) return
    this.push({ id: 0, kind: 'cells', sheet: sh.id, before, after })
    this.applyCells(s, after)
  }

  /** Clear every cell in a range. */
  clearRange(s: number, g: RangeAddr): void {
    const sh = this.sheets[s]
    if (!sh) return
    const edits: Array<{ r: number, c: number, cell: undefined }> = []
    const last = Math.min(g.r2, sh.rows.length - 1)
    for (let r = g.r1; r <= last; r++) {
      const row = sh.rows[r]
      if (!row) continue
      const end = Math.min(g.c2, row.length - 1)
      for (let c = g.c1; c <= end; c++) if (row[c]) edits.push({ r, c, cell: undefined })
    }
    this.setCells(s, edits)
  }

  /** Paste a block of text values at `at`; a single value fills `fill` when given.
   *  Returns the range written. */
  paste(s: number, at: { r: number, c: number }, grid: string[][], fill?: RangeAddr): RangeAddr {
    const edits: Array<{ r: number, c: number, cell: SheetCell | undefined }> = []
    const one = grid.length === 1 && grid[0]!.length === 1
    const toCell = (text: string) => {
      const res = parseInput(text)
      return 'error' in res ? { t: 's' as const, v: text } : res.cell
    }
    if (one && fill) {
      const cell = toCell(grid[0]![0]!)
      for (let r = fill.r1; r <= fill.r2; r++) for (let c = fill.c1; c <= fill.c2; c++) edits.push({ r, c, cell })
      this.setCells(s, edits)
      return fill
    }
    let width = 0
    grid.forEach((line, i) => {
      width = Math.max(width, line.length)
      line.forEach((text, j) => edits.push({ r: at.r + i, c: at.c + j, cell: toCell(text) }))
    })
    this.setCells(s, edits)
    return { r1: at.r, c1: at.c, r2: at.r + Math.max(0, grid.length - 1), c2: at.c + Math.max(0, width - 1) }
  }

  /** Paste text cells over a selection: one value over a block fills it (a whole column
   *  only down to the data); several land at the selection's top-left. */
  pasteInto(s: number, g: RangeAddr, cells: string[][]): RangeAddr {
    const ext = this.extent(s)
    const fill = g.r1 !== g.r2 || g.c1 !== g.c2
      ? { ...g, r2: Math.min(g.r2, Math.max(g.r1, ext.rows - 1)), c2: Math.min(g.c2, Math.max(g.c1, ext.cols - 1)) }
      : undefined
    return this.paste(s, { r: g.r1, c: g.c1 }, cells, fill)
  }

  /** The shown text of a block, cut to the data (a whole column gives its filled rows)
   *  and to `limit` rows. */
  blockText(s: number, g: RangeAddr, limit = 100_000): string[][] {
    const ext = this.extent(s)
    const r2 = Math.min(g.r2, Math.max(g.r1, ext.rows - 1), g.r1 + limit - 1)
    const c2 = Math.min(g.c2, Math.max(g.c1, ext.cols - 1))
    const rows: string[][] = []
    for (let r = g.r1; r <= r2; r++) {
      const row: string[] = []
      for (let c = g.c1; c <= c2; c++) row.push(this.text(s, r, c))
      rows.push(row)
    }
    return rows
  }

  setColWidth(s: number, c: number, px: number): void {
    const sh = this.sheets[s]
    if (!sh) return
    const before = sh.cols.slice()
    const after = sh.cols.slice()
    const { width: _w, wch: _c, MDW: _m, ...rest } = after[c] ?? {}
    after[c] = { ...rest, wpx: Math.max(16, Math.round(px)), hidden: undefined }
    sh.cols = after.slice()
    this.push({ id: 0, kind: 'cols', sheet: sh.id, before, after })
    this.version++
  }

  // ---- Structural edits -----------------------------------------------------------

  /** Insert as many rows/columns as the block spans, beside it; or delete the block's. */
  restructure(s: number, g: RangeAddr, kind: Restructure): void {
    const rows = g.r2 - g.r1 + 1
    const cols = g.c2 - g.c1 + 1
    switch (kind) {
      case 'rowsAbove': return this.insertRows(s, g.r1, rows)
      case 'rowsBelow': return this.insertRows(s, g.r2 + 1, rows)
      case 'deleteRows': return this.deleteRows(s, g.r1, rows)
      case 'colsLeft': return this.insertCols(s, g.c1, cols)
      case 'colsRight': return this.insertCols(s, g.c2 + 1, cols)
      case 'deleteCols': return this.deleteCols(s, g.c1, cols)
    }
  }

  insertRows(s: number, at: number, count: number): void { this.rowCol(s, 'row', at, count) }
  deleteRows(s: number, at: number, count: number): void { this.rowCol(s, 'row', at, -count) }
  insertCols(s: number, at: number, count: number): void { this.rowCol(s, 'col', at, count) }
  deleteCols(s: number, at: number, count: number): void { this.rowCol(s, 'col', at, -count) }

  /** Add an empty sheet after the last one; returns its index. */
  addSheet(name: string): number {
    this.structural(() => {
      this.sheets.push(SheetBook.emptySheet(this.nextSheetId++, name))
      // A formula that named this sheet before it existed now finds it.
      return this.rewriteFormulas((f) => ({ text: f, touched: f.toLowerCase().includes(name.toLowerCase()) }))
    })
    return this.sheets.length - 1
  }

  renameSheet(s: number, name: string): void {
    const sh = this.sheets[s]
    if (!sh || sh.name === name) return
    const from = sh.name
    this.structural(() => {
      const touched = this.rewriteFormulas((f) => {
        const text = renameSheetInFormula(f, from, name)
        return { text, touched: false }
      })
      sh.name = name
      return touched
    })
  }

  deleteSheet(s: number): void {
    const sh = this.sheets[s]
    if (!sh || this.sheets.length < 2) return
    this.structural(() => {
      this.sheets.splice(s, 1)
      return this.rewriteFormulas((f) => {
        const text = dropSheetFromFormula(f, sh.name)
        return { text, touched: text !== f }
      })
    })
  }

  /** A name like `Sheet4` that isn't taken. */
  freeSheetName(base: string): string {
    for (let n = this.sheets.length + 1; ; n++) {
      const name = `${base}${n}`
      if (this.sheetIndex(name) < 0) return name
    }
  }

  // ---- Undo -----------------------------------------------------------------------

  undo(): void {
    const e = this.undoStack.pop()
    if (!e) return
    this.redoStack.push(e)
    this.applyEntry(e, 'before')
  }

  redo(): void {
    const e = this.redoStack.pop()
    if (!e) return
    this.undoStack.push(e)
    this.applyEntry(e, 'after')
  }

  /** Back to the file as loaded (or as last saved). */
  reset(to: Snapshot): void {
    this.restore(to)
    this.undoStack = []
    this.redoStack = []
    this.baseId = 0
  }

  snapshot(): Snapshot {
    let cost = 0
    const sheets = this.sheets.map((sh) => {
      cost += sh.rows.length
      return { ...sh, rows: sh.rows.map((row) => row?.slice()), cols: sh.cols.slice(), rowInfo: sh.rowInfo.slice(), merges: sh.merges.map(cloneMerge) }
    })
    return { sheets, cost }
  }

  // ---- Saving -----------------------------------------------------------------------

  /** A SheetJS workbook of the current state: values recalculated, formulas as text. */
  toWorkbook(utils: SheetUtils): WorkBook {
    const wb = utils.book_new()
    for (const sh of this.sheets) {
      const data: CellObject[][] = []
      let maxR = 0
      let maxC = 0
      sh.rows.forEach((row, r) => {
        if (!row) return
        const out: CellObject[] = []
        row.forEach((cell, c) => {
          const o = exportCell(cell)
          if (!o) return
          out[c] = o
          maxR = Math.max(maxR, r)
          maxC = Math.max(maxC, c)
        })
        if (out.length) data[r] = out
      })
      for (const m of sh.merges) {
        maxR = Math.max(maxR, m.e.r)
        maxC = Math.max(maxC, m.e.c)
      }
      for (let r = 0; r <= maxR; r++) data[r] ??= []
      const ws: WorkSheet = { '!ref': rangeName({ r1: 0, c1: 0, r2: maxR, c2: maxC }) }
      ;(ws as { '!data'?: CellObject[][] })['!data'] = data
      if (sh.cols.some(Boolean)) ws['!cols'] = sh.cols.map((c) => c ?? {}) as WorkSheet['!cols']
      if (sh.rowInfo.some(Boolean)) ws['!rows'] = sh.rowInfo.map((r) => r ?? {}) as WorkSheet['!rows']
      if (sh.merges.length) ws['!merges'] = sh.merges.map(cloneMerge)
      utils.book_append_sheet(wb, ws, sh.name)
    }
    wb.Workbook = {
      ...(this.extra.Names ? { Names: this.extra.Names as NonNullable<WorkBook['Workbook']>['Names'] } : {}),
      Sheets: this.sheets.map((sh) => ({ name: sh.name, Hidden: sh.hidden as 0 | 1 | 2 }))
    }
    if (this.extra.Props) wb.Props = this.extra.Props as WorkBook['Props']
    return wb
  }

  // ---- Internals ------------------------------------------------------------------

  private put(s: number, r: number, c: number, cell: SheetCell | undefined): void {
    const sh = this.sheets[s]!
    const row = sh.rows[r] ?? (sh.rows[r] = [])
    const prev = row[c]
    if (cell) row[c] = cell
    else delete row[c]
    const e = this.extents[s]
    if (e && cell) {
      e.rows = Math.max(e.rows, r + 1)
      e.cols = Math.max(e.cols, c + 1)
    } else if (!cell) {
      this.extents[s] = undefined
    }
    if (prev?.f || cell?.f) this.calc.update(s, r, c)
  }

  private applyCells(s: number, cells: Array<[number, number, SheetCell | undefined]>): void {
    for (const [r, c, cell] of cells) this.put(s, r, c, cell)
    this.calc.recalc(cells.map(([r, c]) => cellKey(s, r, c)))
    this.version++
  }

  private applyEntry(e: Entry, side: 'before' | 'after'): void {
    if (e.kind === 'snap') {
      this.restore(e[side])
      return
    }
    const s = this.sheets.findIndex((sh) => sh.id === e.sheet)
    if (s < 0) return
    if (e.kind === 'cols') {
      this.sheets[s]!.cols = e[side].slice()
      this.version++
      return
    }
    this.applyCells(s, e[side])
  }

  private push(e: Entry): void {
    e.id = ++this.seq
    this.undoStack.push(e)
    this.redoStack = []
    let cost = 0
    for (const x of this.undoStack) if (x.kind === 'snap') cost += x.before.cost + x.after.cost
    while (this.undoStack.length > 1 && (this.undoStack.length > MAX_UNDO || cost > SNAPSHOT_BUDGET)) {
      const dropped = this.undoStack.shift()!
      if (dropped.kind === 'snap') cost -= dropped.before.cost + dropped.after.cost
      this.baseId = dropped.id
    }
  }

  private restore(snap: Snapshot): void {
    this.sheets = snap.sheets.map((sh) => ({ ...sh, rows: sh.rows.map((row) => row?.slice()), cols: sh.cols.slice(), rowInfo: sh.rowInfo.slice(), merges: sh.merges.map(cloneMerge) }))
    this.nextSheetId = Math.max(this.nextSheetId, ...this.sheets.map((sh) => sh.id + 1))
    this.extents = []
    this.calc.invalidate()
    this.version++
  }

  /** Run a structural change as one undo step: snapshot, change, recalc what it
   *  touched, snapshot again. */
  private structural(apply: () => number[]): void {
    const before = this.snapshot()
    const touched = apply()
    this.extents = []
    this.calc.invalidate()
    if (touched.length) this.calc.recalc(touched)
    this.push({ id: 0, kind: 'snap', before, after: this.snapshot() })
    this.version++
  }

  /** Rewrite every formula; returns the cells whose value may have changed. */
  private rewriteFormulas(edit: (f: string, own: string) => { text: string, touched: boolean }): number[] {
    const touched: number[] = []
    this.sheets.forEach((sh, s) => sh.rows.forEach((row, r) => row?.forEach((cell, c) => {
      if (!cell?.f) return
      const res = edit(cell.f, sh.name)
      if (res.text !== cell.f) row[c] = { ...cell, f: res.text }
      if (res.touched) touched.push(cellKey(s, r, c))
    })))
    return touched
  }

  private rowCol(s: number, axis: 'row' | 'col', at: number, count: number): void {
    const sh = this.sheets[s]
    if (!sh || count === 0 || at < 0) return
    const edit: RowColEdit = { sheet: sh.name, axis, at, count }
    // Moves in place rather than splice(at, 0, ...new Array(n)): spreading thousands of
    // arguments can overflow the stack, and holes stay holes.
    const splice = <T>(list: T[]) => {
      const len = list.length
      if (at >= len) return
      if (count < 0) {
        list.splice(at, -count)
        return
      }
      list.length = len + count
      list.copyWithin(at + count, at, len)
      for (let i = at; i < at + count; i++) delete list[i]
    }
    this.structural(() => {
      if (axis === 'row') {
        splice(sh.rows)
        splice(sh.rowInfo)
      } else {
        for (const row of sh.rows) if (row) splice(row)
        splice(sh.cols)
      }
      sh.merges = sh.merges.flatMap((m) => {
        const span = axis === 'row'
          ? shiftSpan(m.s.r, m.e.r, at, count, MAX_ROWS)
          : shiftSpan(m.s.c, m.e.c, at, count, MAX_COLS)
        if (!span) return []
        const next = axis === 'row'
          ? { s: { r: span[0], c: m.s.c }, e: { r: span[1], c: m.e.c } }
          : { s: { r: m.s.r, c: span[0] }, e: { r: m.e.r, c: span[1] } }
        return next.s.r === next.e.r && next.s.c === next.e.c ? [] : [next]
      })
      const touched = this.rewriteFormulas((f, own) => {
        // A formula on another sheet that names no sheet can't point here.
        if (own !== sh.name && !f.includes('!')) return { text: f, touched: false }
        return shiftFormula(f, own, edit)
      })
      this.shiftArrayRanges(s, edit)
      return touched
    })
  }

  private shiftArrayRanges(s: number, edit: RowColEdit): void {
    this.sheets[s]!.rows.forEach((row) => row?.forEach((cell, c) => {
      if (!cell?.F) return
      const g = parseRangeName(cell.F)
      if (!g) return
      const span = edit.axis === 'row'
        ? shiftSpan(g.r1, g.r2, edit.at, edit.count, MAX_ROWS)
        : shiftSpan(g.c1, g.c2, edit.at, edit.count, MAX_COLS)
      if (!span) return
      const next = edit.axis === 'row' ? { ...g, r1: span[0], r2: span[1] } : { ...g, c1: span[0], c2: span[1] }
      row[c] = { ...cell, F: rangeName(next) }
    }))
  }
}

function exportCell(cell: SheetCell | undefined): CellObject | undefined {
  if (!cell || (cell.t === 'z' && !cell.c)) return undefined
  let o: CellObject
  if (cell.t === 'e') {
    const err = cellError(cell)
    // Excel has no circular-reference error value; it shows 0.
    o = err.code === '#CIRC!' ? { t: 'n', v: 0 } : { t: 'e', v: ERROR_NUMBERS[err.code] ?? 0x0F, w: err.code }
  } else {
    o = { t: cell.t, v: cell.v } as CellObject
    if (cell.w !== undefined) o.w = cell.w
  }
  if (cell.f) o.f = cell.f
  if (cell.F) o.F = cell.F
  if (cell.z !== undefined) o.z = cell.z
  if (cell.c) o.c = cell.c as CellObject['c']
  if (cell.l) o.l = cell.l as CellObject['l']
  if (cell.s) o.s = cell.s
  return o
}
