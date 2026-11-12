// Values for the spreadsheet formula evaluator: Excel's error values, scalars and range
// references, and Excel's coercion rules (a blank is 0 or "", TRUE is 1, "3" is 3 in
// arithmetic but text in SUM's ranges). Shared by the evaluator (sheetFormula.ts) and
// the function library (sheetFunctions.ts).

export type ErrorCode = '#NULL!' | '#DIV/0!' | '#VALUE!' | '#REF!' | '#NAME?' | '#NUM!' | '#N/A' | '#CIRC!' | '#GETTING_DATA'

export class SheetError {
  private static all = new Map<ErrorCode, SheetError>()
  private constructor(readonly code: ErrorCode) {}
  /** One instance per code, so errors compare with ===. */
  static of(code: ErrorCode): SheetError {
    let e = SheetError.all.get(code)
    if (!e) SheetError.all.set(code, e = new SheetError(code))
    return e
  }

  toString(): string { return this.code }
}

export const ERR = {
  NULL: SheetError.of('#NULL!'),
  DIV0: SheetError.of('#DIV/0!'),
  VALUE: SheetError.of('#VALUE!'),
  REF: SheetError.of('#REF!'),
  NAME: SheetError.of('#NAME?'),
  NUM: SheetError.of('#NUM!'),
  NA: SheetError.of('#N/A'),
  CIRC: SheetError.of('#CIRC!')
} as const

export const ERROR_CODES: readonly ErrorCode[] = ['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#CIRC!', '#GETTING_DATA']

/** A cell's value. `null` is a blank cell (not an empty string). */
export type Scalar = number | string | boolean | SheetError | null

/** A reference to a block of cells (`A1:B5`, or a single cell). */
export interface RangeValue {
  kind: 'range'
  sheet: number
  r1: number
  c1: number
  r2: number
  c2: number
}

export type Value = Scalar | RangeValue

export interface EvalContext {
  /** A sheet's index by name (any case), or -1. */
  sheetIndex: (name: string) => number
  cell: (sheet: number, r: number, c: number) => Scalar
  /** Row/column counts of the sheet's used area; whole-column ranges stop there. */
  extent: (sheet: number) => { rows: number, cols: number }
  now: () => Date
}

/** Where the formula being evaluated lives. */
export interface EvalFrame {
  ctx: EvalContext
  sheet: number
  r: number
  c: number
  /** Typed in this editor (unknown names are #NAME?), rather than read from the file
   *  (unknown names keep the file's cached value). */
  typed?: boolean
}

export function isError(v: unknown): v is SheetError {
  return v instanceof SheetError
}

export function isRange(v: unknown): v is RangeValue {
  return typeof v === 'object' && v !== null && (v as RangeValue).kind === 'range'
}

/** The part of a range inside the sheet's used area (whole columns end at the data). */
export function clampRange(frame: EvalFrame, rg: RangeValue): { r1: number, c1: number, r2: number, c2: number } {
  const ext = frame.ctx.extent(rg.sheet)
  return { r1: rg.r1, c1: rg.c1, r2: Math.min(rg.r2, ext.rows - 1), c2: Math.min(rg.c2, ext.cols - 1) }
}

/** Visit every cell of a range, row by row; return true from `fn` to stop. */
export function forEachCell(
  frame: EvalFrame,
  rg: RangeValue,
  fn: (v: Scalar, r: number, c: number) => boolean | void
): void {
  const b = clampRange(frame, rg)
  for (let r = b.r1; r <= b.r2; r++) {
    for (let c = b.c1; c <= b.c2; c++) {
      if (fn(frame.ctx.cell(rg.sheet, r, c), r, c) === true) return
    }
  }
}

/** A range in a single-value spot: one cell is itself; a column or row meets the
 *  formula's own row or column (Excel's implicit intersection); anything else is #VALUE!. */
export function deref(frame: EvalFrame, v: Value): Scalar {
  if (!isRange(v)) return v
  if (v.r1 === v.r2 && v.c1 === v.c2) return frame.ctx.cell(v.sheet, v.r1, v.c1)
  if (v.c1 === v.c2 && frame.r >= v.r1 && frame.r <= v.r2) return frame.ctx.cell(v.sheet, frame.r, v.c1)
  if (v.r1 === v.r2 && frame.c >= v.c1 && frame.c <= v.c2) return frame.ctx.cell(v.sheet, v.r1, frame.c)
  return ERR.VALUE
}

/** `1,234.5`, `12%`, `-3e2`, `$5` → a number; null when the text isn't one. */
export function parseNumberText(text: string): number | null {
  let s = text.trim()
  if (!s) return null
  let scale = 1
  if (s.endsWith('%')) {
    scale = 0.01
    s = s.slice(0, -1).trim()
  }
  let sign = 1
  if (s.startsWith('-')) {
    sign = -1
    s = s.slice(1)
  } else if (s.startsWith('+')) {
    s = s.slice(1)
  }
  s = s.replace(/^[$€£]/, '')
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(s)) s = s.replace(/,/g, '')
  if (!/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return null
  const n = sign * Number(s) * scale
  return Number.isFinite(n) ? n : null
}

/** Excel serial day number of a date, reading its UTC fields (SheetJS's convention). */
export function dateToSerial(d: Date): number {
  return d.getTime() / 86_400_000 + 25_569
}

export function serialToDate(n: number): Date {
  return new Date(Math.round((n - 25_569) * 86_400_000))
}

export function toNumber(v: Scalar): number | SheetError {
  if (typeof v === 'number') return v
  if (v === null) return 0
  if (typeof v === 'boolean') return v ? 1 : 0
  if (isError(v)) return v
  const n = parseNumberText(v)
  if (n !== null) return n
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim())
  if (iso) return Date.UTC(+iso[1]!, +iso[2]! - 1, +iso[3]!) / 86_400_000 + 25_569
  return ERR.VALUE
}

export function toText(v: Scalar): string | SheetError {
  if (typeof v === 'string') return v
  if (v === null) return ''
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (isError(v)) return v
  return formatGeneral(v)
}

export function toBool(v: Scalar): boolean | SheetError {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  if (v === null) return false
  if (isError(v)) return v
  const u = v.trim().toUpperCase()
  if (u === 'TRUE') return true
  if (u === 'FALSE') return false
  return ERR.VALUE
}

function typeRank(v: number | string | boolean): number {
  return typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2
}

/** Excel's ordering for `<`, `=`, MATCH and VLOOKUP: numbers < text < logicals; text
 *  ignores case; a blank is 0, "" or FALSE, whichever the other side is. Errors are the
 *  caller's business. */
export function compareValues(a: Exclude<Scalar, SheetError>, b: Exclude<Scalar, SheetError>): number {
  if (a === null && b === null) return 0
  const x = a ?? blankLike(b!)
  const y = b ?? blankLike(a!)
  const rx = typeRank(x)
  const ry = typeRank(y)
  if (rx !== ry) return rx - ry
  if (typeof x === 'string') {
    const p = x.toLowerCase()
    const q = (y as string).toLowerCase()
    return p < q ? -1 : p > q ? 1 : 0
  }
  const p = Number(x)
  const q = Number(y)
  return p < q ? -1 : p > q ? 1 : 0
}

function blankLike(v: number | string | boolean): number | string | boolean {
  return typeof v === 'number' ? 0 : typeof v === 'string' ? '' : false
}

/** A number as Excel's General format writes it into text: up to 15 significant digits,
 *  scientific notation only for very large or very small magnitudes. */
export function formatGeneral(n: number, digits = 15): string {
  if (!Number.isFinite(n)) return '#NUM!'
  if (n === 0) return '0'
  const abs = Math.abs(n)
  if (abs >= 1e15 || abs < 1e-9) {
    const [m, e] = n.toExponential(Math.min(digits, 15) - 1).split('e')
    const mant = m!.includes('.') ? m!.replace(/\.?0+$/, '') : m!
    const exp = Number(e)
    return `${mant}E${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`
  }
  if (Number.isInteger(n)) return String(n)
  const fixed = Number(n.toPrecision(digits))
  if (Math.abs(fixed) >= 1e-6) return String(fixed)
  // JS writes 1e-7 here; spell the decimals out like Excel.
  return fixed.toFixed(Math.min(20, digits + Math.ceil(-Math.log10(Math.abs(fixed))))).replace(/\.?0+$/, '')
}
