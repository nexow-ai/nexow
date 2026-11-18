// Build a spreadsheet from plain rows of typed text — what Copilot writes — as a SheetJS
// workbook the Sheet editor opens and edits like any uploaded .xlsx.
//
// Cell text follows the editor's own typing rules (~/files/sheetModel parseInput): `42`
// is a number, `12%` a percent, `2026-01-31` a date, `TRUE` a boolean, `=SUM(A1:A3)` a
// formula, a leading `'` forces text. A formula that does not parse is kept as text and
// reported, never dropped. Formulas are written WITHOUT a cached value; the editor
// recalculates them on open (SheetBook.fromWorkbook), and Excel does the same.
//
// Pure apart from the `xlsx` module, which the caller passes in (it is lazy-loaded).

import type * as XLSX from 'xlsx'
import { MAX_COLS, MAX_ROWS, cellName } from './sheetAddress'
import { parseInput, type SheetCell } from './sheetModel'

export const MAX_BUILD_SHEETS = 10
export const MAX_BUILD_ROWS = 1000
export const MAX_BUILD_COLS = 60
export const MAX_CELL_CHARS = 2000

export interface SheetSpec {
  name: string
  /** Rows of cell text (numbers and booleans are accepted and stringified). */
  rows: unknown[][]
  /** Column widths in characters, by column. */
  widths?: number[]
}

export interface BuiltSheet {
  name: string
  cells: Array<Array<SheetCell | undefined>>
  widths?: number[]
  rows: number
  cols: number
}

export interface BuiltBook {
  sheets: BuiltSheet[]
  warnings: string[]
}

/** Sheet names: Excel's rules (31 chars, none of : \ / ? * [ ]), unique case-insensitively. */
function sheetName(raw: unknown, used: Set<string>, index: number): string {
  let name = String(raw ?? '').replace(/[:\\/?*[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || `Sheet${index + 1}`
  let n = 2
  const base = name
  while (used.has(name.toLowerCase())) name = `${base.slice(0, 28)} ${n++}`
  used.add(name.toLowerCase())
  return name
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : ''
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  return String(v).slice(0, MAX_CELL_CHARS)
}

export function buildBook(specs: unknown): BuiltBook {
  const warnings: string[] = []
  const list = Array.isArray(specs) ? specs : []
  if (!list.length) return { sheets: [], warnings: ['sheets must be a non-empty array of {name, rows}.'] }
  if (list.length > MAX_BUILD_SHEETS) warnings.push(`Only the first ${MAX_BUILD_SHEETS} sheets were written.`)
  const used = new Set<string>()
  const sheets: BuiltSheet[] = []
  const bad: string[] = []

  list.slice(0, MAX_BUILD_SHEETS).forEach((raw, si) => {
    const spec = (raw && typeof raw === 'object' ? raw : {}) as Partial<SheetSpec>
    const name = sheetName(spec.name, used, si)
    const rowsIn = Array.isArray(spec.rows) ? spec.rows : []
    if (rowsIn.length > Math.min(MAX_BUILD_ROWS, MAX_ROWS)) warnings.push(`"${name}": only the first ${MAX_BUILD_ROWS} rows were written.`)
    const cells: Array<Array<SheetCell | undefined>> = []
    let cols = 0
    rowsIn.slice(0, Math.min(MAX_BUILD_ROWS, MAX_ROWS)).forEach((row, r) => {
      const arr = Array.isArray(row) ? row : [row]
      if (arr.length > Math.min(MAX_BUILD_COLS, MAX_COLS)) warnings.push(`"${name}" row ${r + 1}: only the first ${MAX_BUILD_COLS} columns were written.`)
      const out: Array<SheetCell | undefined> = []
      arr.slice(0, Math.min(MAX_BUILD_COLS, MAX_COLS)).forEach((v, c) => {
        // A real number or boolean from JSON is that type, whatever its text looks like.
        if (typeof v === 'number' && Number.isFinite(v)) { out[c] = { t: 'n', v }; return }
        if (typeof v === 'boolean') { out[c] = { t: 'b', v }; return }
        const text = cellText(v)
        const parsed = parseInput(text)
        if ('error' in parsed) {
          bad.push(`${name}!${cellName(r, c)}`)
          out[c] = { t: 's', v: text }
        } else out[c] = parsed.cell
      })
      cols = Math.max(cols, out.length)
      cells[r] = out
    })
    const widths = Array.isArray(spec.widths)
      ? spec.widths.slice(0, MAX_BUILD_COLS).map((w) => (typeof w === 'number' && w > 0 ? Math.min(80, Math.max(4, Math.round(w))) : 0))
      : undefined
    sheets.push({ name, cells, ...(widths?.some(Boolean) ? { widths } : {}), rows: cells.length, cols })
  })
  if (bad.length) warnings.push(`Formula did not parse, kept as text: ${bad.slice(0, 6).join(', ')}${bad.length > 6 ? '…' : ''}.`)
  return { sheets, warnings }
}

/** The SheetJS workbook for a built book. `typed` is the editor's own flag and is not saved. */
export function toWorkbook(xlsx: typeof XLSX, book: BuiltBook): XLSX.WorkBook {
  const wb = xlsx.utils.book_new()
  for (const sheet of book.sheets) {
    const ws: XLSX.WorkSheet = {}
    sheet.cells.forEach((row, r) => row?.forEach((cell, c) => {
      if (!cell) return
      const { typed: _typed, stale: _stale, ...rest } = cell
      ws[cellName(r, c)] = rest as XLSX.CellObject
    }))
    ws['!ref'] = sheet.rows && sheet.cols ? `A1:${cellName(sheet.rows - 1, Math.max(0, sheet.cols - 1))}` : 'A1'
    if (sheet.widths) ws['!cols'] = sheet.widths.map((w) => (w ? { wch: w } : {}))
    xlsx.utils.book_append_sheet(wb, ws, sheet.name)
  }
  return wb
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** The .xlsx bytes of a built book. */
export function writeXlsx(xlsx: typeof XLSX, book: BuiltBook): Blob {
  const out = xlsx.write(toWorkbook(xlsx, book), { type: 'array', bookType: 'xlsx', cellDates: false }) as ArrayBuffer
  return new Blob([out], { type: XLSX_MIME })
}
