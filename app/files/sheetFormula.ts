// Spreadsheet formulas: tokenizer, parser and evaluator, plus the reference rewriting
// that row/column inserts, deletes and sheet renames need.
//
// Precedence, lowest first, as Excel has it: comparison, `&`, `+ -`, `* /`, `^`, unary
// minus, `%` — so `-2^2` is 4 and `2^3^2` is 64 (left to right). References: `A1`,
// `$A$1`, `A1:B5`, whole columns `A:C` and rows `1:3`, on another sheet with
// `Sheet2!A1` or `'My Sheet'!A1:B2`. The function library is sheetFunctions.ts.
//
// Rewriting works on the token stream and splices only the references it changes, so
// the rest of a formula keeps the author's spacing and spelling.

import { MAX_COLS, MAX_ROWS, colIndex, colName, quoteSheetName } from './sheetAddress'
import { FUNCTIONS } from './sheetFunctions'
import {
  ERR, SheetError, compareValues, deref, isError, isRange, toNumber, toText,
  type ErrorCode, type EvalFrame, type RangeValue, type Scalar, type Value
} from './sheetValues'

export interface RefSpec {
  /** The sheet named in front of the reference, unquoted; null for this sheet. */
  sheet: string | null
  /** The original text in front of the reference, `!` included ('' for none). */
  prefix: string
  area: 'cell' | 'range' | 'cols' | 'rows'
  r1: number
  c1: number
  r2: number
  c2: number
  /** `$` flags (row/column absolute) of each corner. */
  ar1: boolean
  ac1: boolean
  ar2: boolean
  ac2: boolean
}

type Tok =
  | { k: 'num', v: number, s: number, e: number }
  | { k: 'str', v: string, s: number, e: number }
  | { k: 'bool', v: boolean, s: number, e: number }
  | { k: 'err', v: ErrorCode, s: number, e: number }
  | { k: 'ref', ref: RefSpec, s: number, e: number }
  | { k: 'func', name: string, s: number, e: number }
  | { k: 'name', name: string, s: number, e: number }
  | { k: 'op', v: string, s: number, e: number }
  | { k: '(' | ')' | ',', s: number, e: number }

export type FormulaNode =
  | { t: 'num', v: number }
  | { t: 'str', v: string }
  | { t: 'bool', v: boolean }
  | { t: 'err', v: ErrorCode }
  | { t: 'ref', ref: RefSpec }
  | { t: 'neg' | 'pos' | 'pct', a: FormulaNode }
  | { t: 'bin', op: string, a: FormulaNode, b: FormulaNode }
  | { t: 'call', name: string, args: FormulaNode[] }
  | { t: 'name', name: string }
  | { t: 'missing' }

export class FormulaSyntaxError extends Error {}

/** A function or name this evaluator doesn't know, in a formula that came from the file:
 *  the caller keeps the file's cached value instead of showing #NAME?. */
export class UnsupportedFormulaError extends Error {
  constructor(readonly what: string) {
    super(`Unsupported: ${what}`)
  }
}

const RE_NUM = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y
const RE_CELL = /(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?::(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7}))?/y
const RE_COLS = /(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})/y
const RE_ROWS = /(\$?)(\d{1,7}):(\$?)(\d{1,7})/y
const RE_IDENT = /[A-Za-z_\\\u00C0-\uFFFF][\w.\u00C0-\uFFFF]*/y
const RE_ERR = /#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|CIRC!|GETTING_DATA)/iy
const OPS2 = ['<=', '>=', '<>']
const OPS1 = '+-*/^&=<>%'

function match(re: RegExp, src: string, i: number): RegExpExecArray | null {
  re.lastIndex = i
  return re.exec(src)
}

// Character tests by code, not regex: the tokenizer runs over every formula of a
// workbook when rows or columns move.
function isDigit(c: number): boolean { return c >= 48 && c <= 57 }
function isLetter(c: number): boolean { return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) }
function isSpace(c: number): boolean { return c === 32 || c === 9 || c === 10 || c === 13 || c === 160 }
/** Can start a name: a letter, `_`, a backslash, or a non-ASCII letter. */
function isNameStart(c: number): boolean { return isLetter(c) || c === 95 || c === 92 || c >= 0xC0 }

/** A reference ends at a character that can't continue a name (`A1B`, `LOG10(`, `A1!`). */
function boundary(src: string, i: number): boolean {
  if (i >= src.length) return true
  const c = src.charCodeAt(i)
  return !(isLetter(c) || isDigit(c) || c === 95 || c === 46 || c === 40 || c === 33 || c === 36 || c >= 0xC0)
}

function readArea(src: string, i: number, sheet: string | null, prefix: string): { ref: RefSpec, e: number } | null {
  let m = match(RE_CELL, src, i)
  if (m && boundary(src, i + m[0].length)) {
    const c1 = colIndex(m[2]!)
    const r1 = Number(m[4]) - 1
    const ranged = m[6] !== undefined
    const c2 = ranged ? colIndex(m[6]!) : c1
    const r2 = ranged ? Number(m[8]) - 1 : r1
    if (c1 >= 0 && c2 >= 0 && r1 >= 0 && r2 >= 0 && r1 < MAX_ROWS && r2 < MAX_ROWS) {
      return {
        e: i + m[0].length,
        ref: {
          sheet,
          prefix,
          area: ranged ? 'range' : 'cell',
          r1: Math.min(r1, r2),
          r2: Math.max(r1, r2),
          c1: Math.min(c1, c2),
          c2: Math.max(c1, c2),
          ac1: !!m[1],
          ar1: !!m[3],
          ac2: ranged ? !!m[5] : !!m[1],
          ar2: ranged ? !!m[7] : !!m[3]
        }
      }
    }
  }
  m = match(RE_COLS, src, i)
  if (m && boundary(src, i + m[0].length)) {
    const c1 = colIndex(m[2]!)
    const c2 = colIndex(m[4]!)
    if (c1 >= 0 && c2 >= 0) {
      return {
        e: i + m[0].length,
        ref: { sheet, prefix, area: 'cols', r1: 0, r2: MAX_ROWS - 1, c1: Math.min(c1, c2), c2: Math.max(c1, c2), ac1: !!m[1], ac2: !!m[3], ar1: false, ar2: false }
      }
    }
  }
  m = match(RE_ROWS, src, i)
  if (m && boundary(src, i + m[0].length)) {
    const r1 = Number(m[2]) - 1
    const r2 = Number(m[4]) - 1
    if (r1 >= 0 && r2 >= 0 && r1 < MAX_ROWS && r2 < MAX_ROWS) {
      return {
        e: i + m[0].length,
        ref: { sheet, prefix, area: 'rows', c1: 0, c2: MAX_COLS - 1, r1: Math.min(r1, r2), r2: Math.max(r1, r2), ar1: !!m[1], ar2: !!m[3], ac1: false, ac2: false }
      }
    }
  }
  return null
}

/** The reference (or `#REF!`) after a `Sheet!` prefix. */
function readAfterSheet(src: string, start: number, i: number, sheet: string, out: Tok[]): number {
  const prefix = src.slice(start, i)
  const area = readArea(src, i, sheet, prefix)
  if (area) {
    out.push({ k: 'ref', ref: area.ref, s: start, e: area.e })
    return area.e
  }
  const err = match(RE_ERR, src, i)
  if (err && err[0].toUpperCase() === '#REF!') {
    out.push({ k: 'err', v: '#REF!', s: start, e: i + err[0].length })
    return i + err[0].length
  }
  throw new FormulaSyntaxError(`Expected a reference after ${prefix}`)
}

export function tokenize(src: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]!
    const code = src.charCodeAt(i)
    let m: RegExpExecArray | null
    if (isSpace(code)) {
      i++
      continue
    }
    if (ch === '"') {
      let j = i + 1
      let v = ''
      for (;;) {
        if (j >= src.length) throw new FormulaSyntaxError('Unterminated text')
        if (src[j] === '"') {
          if (src[j + 1] === '"') {
            v += '"'
            j += 2
            continue
          }
          break
        }
        v += src[j++]
      }
      out.push({ k: 'str', v, s: i, e: j + 1 })
      i = j + 1
      continue
    }
    if (ch === "'") {
      let j = i + 1
      let name = ''
      for (;;) {
        if (j >= src.length) throw new FormulaSyntaxError('Unterminated sheet name')
        if (src[j] === "'") {
          if (src[j + 1] === "'") {
            name += "'"
            j += 2
            continue
          }
          break
        }
        name += src[j++]
      }
      if (src[j + 1] !== '!') throw new FormulaSyntaxError('Expected ! after a sheet name')
      i = readAfterSheet(src, i, j + 2, name, out)
      continue
    }
    if (ch === '#') {
      m = match(RE_ERR, src, i)
      if (!m) throw new FormulaSyntaxError('Unknown error value')
      out.push({ k: 'err', v: m[0].toUpperCase() as ErrorCode, s: i, e: i + m[0].length })
      i += m[0].length
      continue
    }
    if (isDigit(code) || code === 46 || (code === 36 && isDigit(src.charCodeAt(i + 1)))) {
      const area = readArea(src, i, null, '')
      if (area && area.ref.area === 'rows') {
        out.push({ k: 'ref', ref: area.ref, s: i, e: area.e })
        i = area.e
        continue
      }
      m = match(RE_NUM, src, i)
      if (!m) throw new FormulaSyntaxError(`Unexpected ${ch}`)
      out.push({ k: 'num', v: Number(m[0]), s: i, e: i + m[0].length })
      i += m[0].length
      continue
    }
    if (isNameStart(code) || code === 36) {
      // References first: they're most of what formulas hold. `A1!` isn't one (a sheet
      // named like a cell must be quoted), so the boundary check leaves it to the name.
      const area = readArea(src, i, null, '')
      if (area) {
        out.push({ k: 'ref', ref: area.ref, s: i, e: area.e })
        i = area.e
        continue
      }
      const id = match(RE_IDENT, src, i)
      if (id && src[i + id[0].length] === '!') {
        i = readAfterSheet(src, i, i + id[0].length + 1, id[0], out)
        continue
      }
      if (!id) throw new FormulaSyntaxError(`Unexpected ${ch}`)
      const name = id[0]
      const end = i + name.length
      if (src[end] === '(') {
        out.push({ k: 'func', name, s: i, e: end + 1 })
        i = end + 1
      } else if (/^(?:TRUE|FALSE)$/i.test(name)) {
        out.push({ k: 'bool', v: name.toUpperCase() === 'TRUE', s: i, e: end })
        i = end
      } else {
        out.push({ k: 'name', name, s: i, e: end })
        i = end
      }
      continue
    }
    const two = src.slice(i, i + 2)
    if (OPS2.includes(two)) {
      out.push({ k: 'op', v: two, s: i, e: i + 2 })
      i += 2
      continue
    }
    if (OPS1.includes(ch)) {
      out.push({ k: 'op', v: ch, s: i, e: i + 1 })
      i += 1
      continue
    }
    if (ch === '(' || ch === ')' || ch === ',') {
      out.push({ k: ch, s: i, e: i + 1 })
      i += 1
      continue
    }
    throw new FormulaSyntaxError(`Unexpected ${ch}`)
  }
  return out
}

const COMPARE = new Set(['=', '<>', '<', '>', '<=', '>='])

class Parser {
  private i = 0
  constructor(private toks: Tok[]) {}

  parse(): FormulaNode {
    if (!this.toks.length) throw new FormulaSyntaxError('Empty formula')
    const node = this.comparison()
    if (this.i < this.toks.length) throw new FormulaSyntaxError('Unexpected token')
    return node
  }

  private peekOp(set: Set<string> | string[]): string | null {
    const t = this.toks[this.i]
    if (t?.k === 'op' && (Array.isArray(set) ? set.includes(t.v) : set.has(t.v))) return t.v
    return null
  }

  private binary(ops: string[] | Set<string>, next: () => FormulaNode): FormulaNode {
    let a = next()
    for (let op = this.peekOp(ops); op; op = this.peekOp(ops)) {
      this.i++
      a = { t: 'bin', op, a, b: next() }
    }
    return a
  }

  private comparison = (): FormulaNode => this.binary(COMPARE, this.concat)
  private concat = (): FormulaNode => this.binary(['&'], this.additive)
  private additive = (): FormulaNode => this.binary(['+', '-'], this.multiplicative)
  private multiplicative = (): FormulaNode => this.binary(['*', '/'], this.power)
  private power = (): FormulaNode => this.binary(['^'], this.unary)

  private unary = (): FormulaNode => {
    const op = this.peekOp(['-', '+'])
    if (op) {
      this.i++
      return { t: op === '-' ? 'neg' : 'pos', a: this.unary() }
    }
    let a = this.primary()
    while (this.peekOp(['%'])) {
      this.i++
      a = { t: 'pct', a }
    }
    return a
  }

  private primary(): FormulaNode {
    const t = this.toks[this.i++]
    if (!t) throw new FormulaSyntaxError('Unexpected end of formula')
    switch (t.k) {
      case 'num': return { t: 'num', v: t.v }
      case 'str': return { t: 'str', v: t.v }
      case 'bool': return { t: 'bool', v: t.v }
      case 'err': return { t: 'err', v: t.v }
      case 'ref': return { t: 'ref', ref: t.ref }
      case 'name': return { t: 'name', name: t.name }
      case '(': {
        const inner = this.comparison()
        if (this.toks[this.i++]?.k !== ')') throw new FormulaSyntaxError('Missing )')
        return inner
      }
      case 'func': {
        const args: FormulaNode[] = []
        if (this.toks[this.i]?.k === ')') {
          this.i++
          return { t: 'call', name: t.name, args }
        }
        for (;;) {
          const k = this.toks[this.i]?.k
          args.push(k === ',' || k === ')' ? { t: 'missing' } : this.comparison())
          const sep = this.toks[this.i++]
          if (sep?.k === ')') break
          if (sep?.k !== ',') throw new FormulaSyntaxError('Missing )')
        }
        return { t: 'call', name: t.name, args }
      }
      default:
        throw new FormulaSyntaxError('Unexpected token')
    }
  }
}

/** Parse a formula's text (without the leading `=`). Throws FormulaSyntaxError. */
export function parseFormula(text: string): FormulaNode {
  return new Parser(tokenize(text)).parse()
}

const astCache = new Map<string, FormulaNode | null>()

/** parseFormula, cached by text; null when the text doesn't parse. */
export function cachedParse(text: string): FormulaNode | null {
  let node = astCache.get(text)
  if (node === undefined) {
    try {
      node = parseFormula(text)
    } catch {
      node = null
    }
    if (astCache.size > 50_000) astCache.clear()
    astCache.set(text, node)
  }
  return node
}

/** A typed formula spelled the way Excel stores it: `sum(a1:b2)` → `SUM(A1:B2)`.
 *  Throws FormulaSyntaxError when it doesn't parse. */
export function normalizeFormula(text: string): string {
  const toks = tokenize(text)
  new Parser(toks).parse()
  let out = text
  for (let i = toks.length - 1; i >= 0; i--) {
    const t = toks[i]!
    let next: string | undefined
    if (t.k === 'func') next = `${t.name.toUpperCase()}(`
    else if (t.k === 'ref') next = formatRef(t.ref)
    else if (t.k === 'bool') next = t.v ? 'TRUE' : 'FALSE'
    else if (t.k === 'err') next = t.v
    if (next !== undefined) out = out.slice(0, t.s) + next + out.slice(t.e)
  }
  return out
}

const refsCache = new Map<string, RefSpec[]>()

/** The references in a formula's text, from its tokens alone (cheaper than a parse; the
 *  dependency graph reads every formula of the workbook). Cached by text. */
export function refsOf(text: string): RefSpec[] {
  let refs = refsCache.get(text)
  if (!refs) {
    refs = []
    try {
      for (const t of tokenize(text)) if (t.k === 'ref') refs.push(t.ref)
    } catch {
      // Unreadable: it reads nothing.
    }
    if (refsCache.size > 50_000) refsCache.clear()
    refsCache.set(text, refs)
  }
  return refs
}

/** Every reference a formula reads, from its parse tree. */
export function formulaRefs(node: FormulaNode, out: RefSpec[] = []): RefSpec[] {
  switch (node.t) {
    case 'ref': out.push(node.ref); break
    case 'neg': case 'pos': case 'pct': formulaRefs(node.a, out); break
    case 'bin': formulaRefs(node.a, out); formulaRefs(node.b, out); break
    case 'call': for (const a of node.args) formulaRefs(a, out); break
  }
  return out
}

/** Function names a formula calls that the library lacks (upper case, prefix-free). */
export function unknownFunctions(node: FormulaNode, out = new Set<string>()): Set<string> {
  if (node.t === 'call') {
    const name = functionName(node.name)
    if (!FUNCTIONS[name]) out.add(name)
    for (const a of node.args) unknownFunctions(a, out)
  } else if (node.t === 'bin') {
    unknownFunctions(node.a, out)
    unknownFunctions(node.b, out)
  } else if (node.t === 'neg' || node.t === 'pos' || node.t === 'pct') {
    unknownFunctions(node.a, out)
  }
  return out
}

/** `_xlfn.CONCAT` → `CONCAT`: newer functions carry a prefix in the file. */
export function functionName(name: string): string {
  return name.toUpperCase().replace(/^(?:_XLFN\.|_XLWS\.|_XLL\.)+/, '')
}

/** Lazily evaluated function arguments. */
export class Args {
  constructor(private nodes: FormulaNode[], readonly frame: EvalFrame) {}
  get length(): number { return this.nodes.length }
  /** Present and not left empty (`IF(A1,,2)`). */
  has(i: number): boolean { return i < this.nodes.length && this.nodes[i]!.t !== 'missing' }
  value(i: number): Value { return i < this.nodes.length ? evaluate(this.nodes[i]!, this.frame) : null }
  scalar(i: number): Scalar { return deref(this.frame, this.value(i)) }
  number(i: number, fallback?: number): number | SheetError {
    if (!this.has(i) && fallback !== undefined) return fallback
    return toNumber(this.scalar(i))
  }

  text(i: number): string | SheetError { return toText(this.scalar(i)) }
}

function sheetOf(frame: EvalFrame, ref: RefSpec): number {
  return ref.sheet === null ? frame.sheet : frame.ctx.sheetIndex(ref.sheet)
}

function arithmetic(op: string, x: number, y: number): number | SheetError {
  let r: number
  switch (op) {
    case '+': r = x + y; break
    case '-': r = x - y; break
    case '*': r = x * y; break
    case '/':
      if (y === 0) return ERR.DIV0
      r = x / y
      break
    default:
      if (x === 0 && y === 0) return ERR.NUM
      if (x === 0 && y < 0) return ERR.DIV0
      r = x ** y
  }
  return Number.isFinite(r) ? r : ERR.NUM
}

export function evaluate(node: FormulaNode, frame: EvalFrame): Value {
  switch (node.t) {
    case 'num': return node.v
    case 'str': return node.v
    case 'bool': return node.v
    case 'err': return SheetError.of(node.v)
    case 'missing': return null
    case 'ref': {
      const sheet = sheetOf(frame, node.ref)
      if (sheet < 0) return ERR.REF
      const { r1, c1, r2, c2 } = node.ref
      return { kind: 'range', sheet, r1, c1, r2, c2 } satisfies RangeValue
    }
    case 'name':
      if (frame.typed) return ERR.NAME
      throw new UnsupportedFormulaError(node.name)
    case 'neg':
    case 'pos':
    case 'pct': {
      const n = toNumber(deref(frame, evaluate(node.a, frame)))
      if (isError(n)) return n
      return node.t === 'neg' ? -n : node.t === 'pct' ? n / 100 : n
    }
    case 'bin': {
      const a = deref(frame, evaluate(node.a, frame))
      const b = deref(frame, evaluate(node.b, frame))
      if (isError(a)) return a
      if (isError(b)) return b
      if (node.op === '&') {
        return (toText(a) as string) + (toText(b) as string)
      }
      if (COMPARE.has(node.op)) {
        const d = compareValues(a, b)
        switch (node.op) {
          case '=': return d === 0
          case '<>': return d !== 0
          case '<': return d < 0
          case '>': return d > 0
          case '<=': return d <= 0
          default: return d >= 0
        }
      }
      const x = toNumber(a)
      if (isError(x)) return x
      const y = toNumber(b)
      if (isError(y)) return y
      return arithmetic(node.op, x, y)
    }
    case 'call': {
      const name = functionName(node.name)
      const fn = FUNCTIONS[name]
      if (!fn) {
        if (frame.typed) return ERR.NAME
        throw new UnsupportedFormulaError(name)
      }
      if (node.args.length < fn.min || node.args.length > fn.max) return ERR.VALUE
      return fn.fn(new Args(node.args, frame))
    }
  }
}

/** A formula's result as a cell value: a range collapses to one cell; a blank reads 0. */
export function evaluateFormula(node: FormulaNode, frame: EvalFrame): Scalar {
  const v = evaluate(node, frame)
  const s = isRange(v) ? deref(frame, v) : v
  return s === null ? 0 : s
}

// ---- Rewriting references --------------------------------------------------------

function formatRef(ref: RefSpec): string {
  const col = (c: number, abs: boolean) => `${abs ? '$' : ''}${colName(c)}`
  const row = (r: number, abs: boolean) => `${abs ? '$' : ''}${r + 1}`
  switch (ref.area) {
    case 'cell': return `${ref.prefix}${col(ref.c1, ref.ac1)}${row(ref.r1, ref.ar1)}`
    case 'range': return `${ref.prefix}${col(ref.c1, ref.ac1)}${row(ref.r1, ref.ar1)}:${col(ref.c2, ref.ac2)}${row(ref.r2, ref.ar2)}`
    case 'cols': return `${ref.prefix}${col(ref.c1, ref.ac1)}:${col(ref.c2, ref.ac2)}`
    case 'rows': return `${ref.prefix}${row(ref.r1, ref.ar1)}:${row(ref.r2, ref.ar2)}`
  }
}

/** Rewrite a formula's references. `fn` returns the new text for one, or undefined to
 *  keep it. Returns the formula unchanged when it doesn't tokenize. */
function rewriteRefs(formula: string, fn: (ref: RefSpec) => string | undefined): string {
  let toks: Tok[]
  try {
    toks = tokenize(formula)
  } catch {
    return formula
  }
  let out = formula
  for (let i = toks.length - 1; i >= 0; i--) {
    const t = toks[i]!
    if (t.k !== 'ref') continue
    const next = fn(t.ref)
    if (next !== undefined) out = out.slice(0, t.s) + next + out.slice(t.e)
  }
  return out
}

function sameSheet(ref: RefSpec, ownSheet: string, target: string): boolean {
  return (ref.sheet ?? ownSheet).toLowerCase() === target.toLowerCase()
}

/** A row/column insert (`count` > 0) or delete (`count` < 0) on one sheet. */
export interface RowColEdit {
  sheet: string
  axis: 'row' | 'col'
  at: number
  count: number
}

/** Where a span of rows (or columns) lands after an edit; null when it is deleted or
 *  pushed off the grid. */
export function shiftSpan(lo: number, hi: number, at: number, count: number, max: number): [number, number] | null {
  if (count > 0) {
    const a = lo >= at ? lo + count : lo
    const b = hi >= at ? hi + count : hi
    return b >= max ? null : [a, b]
  }
  const end = at - count
  if (lo >= at && hi < end) return null
  return [lo < at ? lo : lo >= end ? lo + count : at, hi < at ? hi : hi >= end ? hi + count : at - 1]
}

/** Rewrite a formula for a row/column insert or delete. `touched`: its value may change
 *  — a range grew or shrank, a reference was cut (#REF!), or it spans whole rows/columns
 *  of the edited sheet. A reference that only moved with its cells reads the same value,
 *  so the 100k formulas below an inserted row don't all need recomputing. */
export function shiftFormula(formula: string, ownSheet: string, edit: RowColEdit): { text: string, touched: boolean } {
  let touched = false
  const text = rewriteRefs(formula, (ref) => {
    if (!sameSheet(ref, ownSheet, edit.sheet)) return undefined
    const byRow = edit.axis === 'row'
    if ((byRow && ref.area === 'cols') || (!byRow && ref.area === 'rows')) {
      touched = true
      return undefined
    }
    const span = byRow
      ? shiftSpan(ref.r1, ref.r2, edit.at, edit.count, MAX_ROWS)
      : shiftSpan(ref.c1, ref.c2, edit.at, edit.count, MAX_COLS)
    if (!span) {
      touched = true
      return '#REF!'
    }
    const [lo, hi] = byRow ? [ref.r1, ref.r2] : [ref.c1, ref.c2]
    if (span[0] === lo && span[1] === hi) return undefined
    if (span[1] - span[0] !== hi - lo) touched = true
    return formatRef(byRow ? { ...ref, r1: span[0], r2: span[1] } : { ...ref, c1: span[0], c2: span[1] })
  })
  return { text, touched }
}

/** References to sheet `from` now name `to`. */
export function renameSheetInFormula(formula: string, from: string, to: string): string {
  const lower = from.toLowerCase()
  return rewriteRefs(formula, (ref) => {
    if (ref.sheet === null || ref.sheet.toLowerCase() !== lower) return undefined
    return formatRef({ ...ref, prefix: `${quoteSheetName(to)}!` })
  })
}

/** References to a deleted sheet become `#REF!`. */
export function dropSheetFromFormula(formula: string, deleted: string): string {
  const lower = deleted.toLowerCase()
  return rewriteRefs(formula, (ref) => (ref.sheet !== null && ref.sheet.toLowerCase() === lower ? '#REF!' : undefined))
}
