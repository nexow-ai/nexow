// A1-style addresses for the spreadsheet editor: column letters, cell names, ranges and
// sheet-name quoting. Zero-based rows and columns everywhere; only the text is one-based.

/** Excel's grid limits (xlsx). */
export const MAX_ROWS = 1_048_576
export const MAX_COLS = 16_384

export interface CellAddr { r: number, c: number }
export interface RangeAddr { r1: number, c1: number, r2: number, c2: number }

/** 0 → A, 25 → Z, 26 → AA. */
export function colName(c: number): string {
  let s = ''
  let n = c + 1
  while (n > 0) {
    const m = (n - 1) % 26
    s = String.fromCharCode(65 + m) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

/** A → 0, AA → 26; -1 when it is not a column inside the grid. */
export function colIndex(name: string): number {
  if (!name || name.length > 3) return -1
  let n = 0
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i) & ~32 // upper case
    if (c < 65 || c > 90) return -1
    n = n * 26 + (c - 64)
  }
  return n <= MAX_COLS ? n - 1 : -1
}

export function cellName(r: number, c: number): string {
  return `${colName(c)}${r + 1}`
}

/** `B3` or `$B$3` → { r: 2, c: 1 }; null when it isn't a cell inside the grid. */
export function parseCellName(text: string): CellAddr | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(text.trim())
  if (!m) return null
  const c = colIndex(m[1]!)
  const r = Number(m[2]) - 1
  if (c < 0 || r < 0 || r >= MAX_ROWS) return null
  return { r, c }
}

/** `A1:B5` (or a single cell) → a normalized range; null when unreadable. */
export function parseRangeName(text: string): RangeAddr | null {
  const [a, b] = text.split(':')
  const s = parseCellName(a ?? '')
  const e = b === undefined ? s : parseCellName(b)
  if (!s || !e) return null
  return normRange(s, e)
}

export function normRange(a: CellAddr, b: CellAddr): RangeAddr {
  return { r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c), r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c) }
}

export function rangeName(g: RangeAddr): string {
  const s = cellName(g.r1, g.c1)
  return g.r1 === g.r2 && g.c1 === g.c2 ? s : `${s}:${cellName(g.r2, g.c2)}`
}

export function inRange(g: RangeAddr, r: number, c: number): boolean {
  return r >= g.r1 && r <= g.r2 && c >= g.c1 && c <= g.c2
}

/** A sheet name as a formula prefix needs it: `Data`, `'My Sheet'`, `'It''s'`. */
export function quoteSheetName(name: string): string {
  const plain = /^[A-Za-z_\u00C0-\uFFFF][\w.\u00C0-\uFFFF]*$/.test(name)
    && !/^[A-Za-z]{1,3}\d+$/.test(name)
    && !/^(?:TRUE|FALSE|R\d*C\d*|R|C)$/i.test(name)
  return plain ? name : `'${name.replace(/'/g, "''")}'`
}

/** Why a sheet name can't be used, or null. Excel's rules: 1–31 characters, none of
 *  `: \ / ? * [ ]`, no leading or trailing apostrophe, unique ignoring case. */
export function sheetNameProblem(
  name: string,
  existing: readonly string[]
): 'empty' | 'tooLong' | 'chars' | 'taken' | null {
  if (!name.trim()) return 'empty'
  if (name.length > 31) return 'tooLong'
  if (/[:\\/?*[\]]/.test(name) || name.startsWith("'") || name.endsWith("'")) return 'chars'
  const lower = name.toLowerCase()
  if (existing.some((n) => n.toLowerCase() === lower)) return 'taken'
  return null
}
