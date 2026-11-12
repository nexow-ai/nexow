// The spreadsheet editor's function library. Each function follows Excel's rules for the
// cases people meet: what a range ignores (SUM skips text in cells but not in
// arguments), how blanks read, where errors propagate, and which error each misuse
// gives. Arguments arrive lazily (Args), so IF and IFERROR only evaluate the branch
// they return.

import type { Args } from './sheetFormula'
import {
  ERR, ERROR_CODES, SheetError, clampRange, compareValues, isError, isRange, parseNumberText,
  toBool, toNumber, toText, type EvalFrame, type RangeValue, type Scalar, type Value
} from './sheetValues'

export interface FunctionDef {
  min: number
  max: number
  fn: (a: Args) => Value
}

function* cells(frame: EvalFrame, rg: RangeValue): Generator<Scalar> {
  const b = clampRange(frame, rg)
  for (let r = b.r1; r <= b.r2; r++) {
    for (let c = b.c1; c <= b.c2; c++) yield frame.ctx.cell(rg.sheet, r, c)
  }
}

/** Numbers for SUM, AVERAGE, MIN and MAX: a range gives its numbers (text, logicals and
 *  blanks skipped); a direct argument is coerced (TRUE is 1, "3" is 3, "x" is #VALUE!). */
function numbers(a: Args): number[] | SheetError {
  const out: number[] = []
  for (let i = 0; i < a.length; i++) {
    const v = a.value(i)
    if (isRange(v)) {
      for (const x of cells(a.frame, v)) {
        if (typeof x === 'number') out.push(x)
        else if (isError(x)) return x
      }
      continue
    }
    const n = toNumber(v)
    if (isError(n)) return n
    out.push(n)
  }
  return out
}

function aggregate(fn: (ns: number[]) => number | SheetError): FunctionDef {
  return {
    min: 1,
    max: 255,
    fn: (a) => {
      const ns = numbers(a)
      return isError(ns) ? ns : fn(ns)
    }
  }
}

/** Logical values for AND and OR: a range gives its logicals and numbers; text in a
 *  direct argument must spell TRUE or FALSE. */
function logicals(a: Args): boolean[] | SheetError {
  const out: boolean[] = []
  for (let i = 0; i < a.length; i++) {
    if (!a.has(i)) continue
    const v = a.value(i)
    if (isRange(v)) {
      for (const x of cells(a.frame, v)) {
        if (typeof x === 'boolean') out.push(x)
        else if (typeof x === 'number') out.push(x !== 0)
        else if (isError(x)) return x
      }
      continue
    }
    const b = toBool(v)
    if (isError(b)) return b
    out.push(b)
  }
  return out.length ? out : ERR.VALUE
}

function roundTo(n: number, digits: number, mode: 'half' | 'up' | 'down'): number {
  const d = Math.trunc(digits)
  const f = 10 ** Math.abs(d)
  // toPrecision(15) drops binary noise first: 1.005 * 100 is 100.49999999999999.
  const x = Number((d >= 0 ? Math.abs(n) * f : Math.abs(n) / f).toPrecision(15))
  const y = mode === 'half' ? Math.round(x) : mode === 'up' ? Math.ceil(x) : Math.floor(x)
  const out = Math.sign(n) * (d >= 0 ? y / f : y * f)
  return out === 0 ? 0 : out
}

function rounding(mode: 'half' | 'up' | 'down'): FunctionDef {
  return {
    min: 1,
    max: 2,
    fn: (a) => {
      const n = a.number(0)
      if (isError(n)) return n
      const d = a.number(1, 0)
      if (isError(d)) return d
      return roundTo(n, d, mode)
    }
  }
}

function unaryNumber(fn: (n: number) => number | SheetError): FunctionDef {
  return {
    min: 1,
    max: 1,
    fn: (a) => {
      const n = a.number(0)
      return isError(n) ? n : fn(n)
    }
  }
}

function unaryText(fn: (s: string) => Value): FunctionDef {
  return {
    min: 1,
    max: 1,
    fn: (a) => {
      const s = a.text(0)
      return isError(s) ? s : fn(s)
    }
  }
}

function concat(a: Args): Value {
  let out = ''
  for (let i = 0; i < a.length; i++) {
    const v = a.value(i)
    if (isRange(v)) {
      for (const x of cells(a.frame, v)) {
        const s = toText(x)
        if (isError(s)) return s
        out += s
      }
      continue
    }
    const s = toText(v)
    if (isError(s)) return s
    out += s
  }
  return out
}

function power(x: number, y: number): number | SheetError {
  if (x === 0 && y === 0) return ERR.NUM
  if (x === 0 && y < 0) return ERR.DIV0
  const r = x ** y
  return Number.isFinite(r) ? r : ERR.NUM
}

function localSerial(d: Date, withTime: boolean): number {
  const ms = withTime
    ? Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds())
    : Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
  return ms / 86_400_000 + 25_569
}

// ---- Criteria (SUMIF, COUNTIF, AVERAGEIF) and lookups ---------------------------

const wildcardCache = new Map<string, RegExp>()

/** Excel wildcards: `*` any run, `?` one character, `~` escapes the next. */
export function wildcardRegex(pattern: string): RegExp {
  let re = wildcardCache.get(pattern)
  if (!re) {
    let src = ''
    for (let i = 0; i < pattern.length; i++) {
      const ch = pattern[i]!
      if (ch === '~' && i + 1 < pattern.length) src += pattern[++i]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      else if (ch === '*') src += '[\\s\\S]*'
      else if (ch === '?') src += '[\\s\\S]'
      else src += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }
    re = new RegExp(`^${src}$`, 'i')
    if (wildcardCache.size > 500) wildcardCache.clear()
    wildcardCache.set(pattern, re)
  }
  return re
}

function cmp(op: string, d: number): boolean {
  switch (op) {
    case '<': return d < 0
    case '>': return d > 0
    case '<=': return d <= 0
    case '>=': return d >= 0
    case '<>': return d !== 0
    default: return d === 0
  }
}

/** A criteria value (`">5"`, `"ap*"`, `"<>"`, `3`, TRUE) as a test on cell values. */
export function makeCriteria(crit: Scalar): (v: Scalar) => boolean {
  if (typeof crit === 'number') return (v) => typeof v === 'number' ? v === crit : typeof v === 'string' && parseNumberText(v) === crit
  if (typeof crit === 'boolean') return (v) => v === crit
  if (isError(crit)) return (v) => v === crit
  const m = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(crit ?? '')!
  const op = m[1] ?? '='
  const rest = m[2]!
  if (rest === '') {
    if (op === '=') return (v) => v === null || v === ''
    if (op === '<>') return (v) => v !== null && v !== ''
    return () => false
  }
  const num = parseNumberText(rest)
  if (num !== null) {
    if (op === '=' || op === '<>') {
      const eq = (v: Scalar) => typeof v === 'number' ? v === num : typeof v === 'string' && parseNumberText(v) === num
      return op === '=' ? eq : (v) => !eq(v)
    }
    return (v) => typeof v === 'number' && cmp(op, v - num)
  }
  const upper = rest.toUpperCase()
  if (upper === 'TRUE' || upper === 'FALSE') {
    const b = upper === 'TRUE'
    if (op === '=') return (v) => v === b
    if (op === '<>') return (v) => v !== b
    return (v) => typeof v === 'boolean' && cmp(op, compareValues(v, b))
  }
  if ((ERROR_CODES as readonly string[]).includes(upper)) {
    const e = SheetError.of(upper as SheetError['code'])
    return op === '<>' ? (v) => v !== e : (v) => v === e
  }
  if (op === '=' || op === '<>') {
    const re = wildcardRegex(rest)
    const eq = (v: Scalar) => typeof v === 'string' && re.test(v)
    return op === '=' ? eq : (v) => !eq(v)
  }
  return (v) => typeof v === 'string' && cmp(op, compareValues(v, rest))
}

function conditional(kind: 'sum' | 'count' | 'average'): FunctionDef {
  return {
    min: 2,
    max: kind === 'count' ? 2 : 3,
    fn: (a) => {
      const rg = a.value(0)
      if (!isRange(rg)) return ERR.VALUE
      const test = makeCriteria(a.scalar(1))
      const target = kind !== 'count' && a.has(2) ? a.value(2) : rg
      if (!isRange(target)) return ERR.VALUE
      const b = clampRange(a.frame, rg)
      let total = 0
      let count = 0
      for (let r = b.r1; r <= b.r2; r++) {
        for (let c = b.c1; c <= b.c2; c++) {
          if (!test(a.frame.ctx.cell(rg.sheet, r, c))) continue
          if (kind === 'count') {
            count++
            continue
          }
          const v = a.frame.ctx.cell(target.sheet, target.r1 + (r - rg.r1), target.c1 + (c - rg.c1))
          if (isError(v)) return v
          if (typeof v === 'number') {
            total += v
            count++
          }
        }
      }
      if (kind === 'count') return count
      if (kind === 'sum') return total
      return count ? total / count : ERR.DIV0
    }
  }
}

function rank(v: Exclude<Scalar, SheetError | null>): number {
  return typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2
}

/** First exact match (text ignores case and honours wildcards), or -1. */
function exactIndex(get: (i: number) => Scalar, n: number, look: Exclude<Scalar, SheetError>): number {
  if (typeof look === 'string' && /[*?~]/.test(look)) {
    const re = wildcardRegex(look)
    for (let i = 0; i < n; i++) {
      const v = get(i)
      if (typeof v === 'string' && re.test(v)) return i
    }
    return -1
  }
  for (let i = 0; i < n; i++) {
    const v = get(i)
    if (v === null || isError(v) || look === null) continue
    if (rank(v) === rank(look) && compareValues(v, look) === 0) return i
  }
  return -1
}

/** Approximate match in sorted data: the last value ≤ `look` (ascending), or the last
 *  value ≥ `look` (descending); values of another type are skipped. -1 when none. */
function approxIndex(get: (i: number) => Scalar, n: number, look: Exclude<Scalar, SheetError>, descending = false): number {
  if (look === null) return -1
  let best = -1
  for (let i = 0; i < n; i++) {
    const v = get(i)
    if (v === null || isError(v) || rank(v) !== rank(look)) continue
    const d = compareValues(v, look)
    if (descending ? d >= 0 : d <= 0) best = i
    else break
  }
  return best
}

const VLOOKUP: FunctionDef = {
  min: 3,
  max: 4,
  fn: (a) => {
    const look = a.scalar(0)
    if (isError(look)) return look
    const table = a.value(1)
    if (!isRange(table)) return ERR.VALUE
    const ci = a.number(2)
    if (isError(ci)) return ci
    const col = Math.trunc(ci)
    if (col < 1) return ERR.VALUE
    if (col > table.c2 - table.c1 + 1) return ERR.REF
    const approx = a.has(3) ? toBool(a.scalar(3)) : true
    if (isError(approx)) return approx
    const b = clampRange(a.frame, table)
    const get = (i: number) => a.frame.ctx.cell(table.sheet, b.r1 + i, table.c1)
    const n = b.r2 - b.r1 + 1
    const i = approx ? approxIndex(get, n, look) : exactIndex(get, n, look)
    return i < 0 ? ERR.NA : a.frame.ctx.cell(table.sheet, b.r1 + i, table.c1 + col - 1)
  }
}

const INDEX: FunctionDef = {
  min: 2,
  max: 3,
  fn: (a) => {
    const arr = a.value(0)
    const rn = a.number(1)
    if (isError(rn)) return rn
    const cn = a.has(2) ? a.number(2) : null
    if (isError(cn)) return cn
    if (!isRange(arr)) {
      const r = Math.trunc(rn)
      const c = cn === null ? 1 : Math.trunc(cn)
      return (r === 1 || r === 0) && (c === 1 || c === 0) ? arr : ERR.REF
    }
    const h = arr.r2 - arr.r1 + 1
    const w = arr.c2 - arr.c1 + 1
    let row = Math.trunc(rn)
    let col: number
    if (cn !== null) col = Math.trunc(cn)
    else if (h === 1) {
      col = row
      row = 1
    } else col = w === 1 ? 1 : 0
    if (row < 0 || col < 0 || row > h || col > w) return ERR.REF
    const r1 = row === 0 ? arr.r1 : arr.r1 + row - 1
    const c1 = col === 0 ? arr.c1 : arr.c1 + col - 1
    return { kind: 'range', sheet: arr.sheet, r1, c1, r2: row === 0 ? arr.r2 : r1, c2: col === 0 ? arr.c2 : c1 }
  }
}

const MATCH: FunctionDef = {
  min: 2,
  max: 3,
  fn: (a) => {
    const look = a.scalar(0)
    if (isError(look)) return look
    const rg = a.value(1)
    if (!isRange(rg) || (rg.r1 !== rg.r2 && rg.c1 !== rg.c2)) return ERR.NA
    const t = a.number(2, 1)
    if (isError(t)) return t
    const b = clampRange(a.frame, rg)
    const vertical = rg.c1 === rg.c2
    const n = vertical ? b.r2 - b.r1 + 1 : b.c2 - b.c1 + 1
    const get = (i: number) => vertical ? a.frame.ctx.cell(rg.sheet, b.r1 + i, rg.c1) : a.frame.ctx.cell(rg.sheet, rg.r1, b.c1 + i)
    const i = t === 0 ? exactIndex(get, n, look) : approxIndex(get, n, look, t < 0)
    return i < 0 ? ERR.NA : i + 1
  }
}

function isTest(test: (v: Scalar) => boolean): FunctionDef {
  return { min: 1, max: 1, fn: (a) => test(a.scalar(0)) }
}

export const FUNCTIONS: Record<string, FunctionDef> = {
  SUM: aggregate((ns) => ns.reduce((s, n) => s + n, 0)),
  AVERAGE: aggregate((ns) => (ns.length ? ns.reduce((s, n) => s + n, 0) / ns.length : ERR.DIV0)),
  // reduce, not Math.min(...ns): spreading a long column overflows the call stack.
  MIN: aggregate((ns) => (ns.length ? ns.reduce((m, n) => (n < m ? n : m)) : 0)),
  MAX: aggregate((ns) => (ns.length ? ns.reduce((m, n) => (n > m ? n : m)) : 0)),
  COUNT: {
    min: 1,
    max: 255,
    fn: (a) => {
      let n = 0
      for (let i = 0; i < a.length; i++) {
        if (!a.has(i)) continue
        const v = a.value(i)
        if (isRange(v)) {
          for (const x of cells(a.frame, v)) if (typeof x === 'number') n++
        } else if (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && !isError(toNumber(v)))) {
          n++
        }
      }
      return n
    }
  },
  COUNTA: {
    min: 1,
    max: 255,
    fn: (a) => {
      let n = 0
      for (let i = 0; i < a.length; i++) {
        if (!a.has(i)) continue
        const v = a.value(i)
        if (isRange(v)) {
          for (const x of cells(a.frame, v)) if (x !== null) n++
        } else n++
      }
      return n
    }
  },
  IF: {
    min: 2,
    max: 3,
    fn: (a) => {
      const c = toBool(a.scalar(0))
      if (isError(c)) return c
      if (c) return a.has(1) ? a.value(1) : 0
      if (a.length < 3) return false
      return a.has(2) ? a.value(2) : 0
    }
  },
  IFERROR: {
    min: 2,
    max: 2,
    fn: (a) => {
      const v = a.scalar(0)
      if (!isError(v)) return v
      return a.has(1) ? a.value(1) : 0
    }
  },
  IFNA: {
    min: 2,
    max: 2,
    fn: (a) => {
      const v = a.scalar(0)
      if (v !== ERR.NA) return v
      return a.has(1) ? a.value(1) : 0
    }
  },
  AND: {
    min: 1,
    max: 255,
    fn: (a) => {
      const bs = logicals(a)
      return isError(bs) ? bs : bs.every(Boolean)
    }
  },
  OR: {
    min: 1,
    max: 255,
    fn: (a) => {
      const bs = logicals(a)
      return isError(bs) ? bs : bs.some(Boolean)
    }
  },
  NOT: {
    min: 1,
    max: 1,
    fn: (a) => {
      const b = toBool(a.scalar(0))
      return isError(b) ? b : !b
    }
  },
  ROUND: rounding('half'),
  ROUNDUP: rounding('up'),
  ROUNDDOWN: rounding('down'),
  ABS: unaryNumber(Math.abs),
  SQRT: unaryNumber((n) => (n < 0 ? ERR.NUM : Math.sqrt(n))),
  INT: unaryNumber(Math.floor),
  POWER: {
    min: 2,
    max: 2,
    fn: (a) => {
      const x = a.number(0)
      if (isError(x)) return x
      const y = a.number(1)
      return isError(y) ? y : power(x, y)
    }
  },
  MOD: {
    min: 2,
    max: 2,
    fn: (a) => {
      const n = a.number(0)
      if (isError(n)) return n
      const d = a.number(1)
      if (isError(d)) return d
      if (d === 0) return ERR.DIV0
      return n - d * Math.floor(n / d)
    }
  },
  CONCAT: { min: 1, max: 255, fn: concat },
  CONCATENATE: { min: 1, max: 255, fn: concat },
  LEN: unaryText((s) => s.length),
  UPPER: unaryText((s) => s.toUpperCase()),
  LOWER: unaryText((s) => s.toLowerCase()),
  TRIM: unaryText((s) => s.replace(/ {2,}/g, ' ').replace(/^ +| +$/g, '')),
  LEFT: {
    min: 1,
    max: 2,
    fn: (a) => {
      const s = a.text(0)
      if (isError(s)) return s
      const n = a.number(1, 1)
      if (isError(n)) return n
      return n < 0 ? ERR.VALUE : s.slice(0, Math.trunc(n))
    }
  },
  RIGHT: {
    min: 1,
    max: 2,
    fn: (a) => {
      const s = a.text(0)
      if (isError(s)) return s
      const n = a.number(1, 1)
      if (isError(n)) return n
      return n < 0 ? ERR.VALUE : s.slice(Math.max(0, s.length - Math.trunc(n)))
    }
  },
  MID: {
    min: 3,
    max: 3,
    fn: (a) => {
      const s = a.text(0)
      if (isError(s)) return s
      const start = a.number(1)
      if (isError(start)) return start
      const n = a.number(2)
      if (isError(n)) return n
      if (start < 1 || n < 0) return ERR.VALUE
      const from = Math.trunc(start) - 1
      return s.slice(from, from + Math.trunc(n))
    }
  },
  TODAY: { min: 0, max: 0, fn: (a) => localSerial(a.frame.ctx.now(), false) },
  NOW: { min: 0, max: 0, fn: (a) => localSerial(a.frame.ctx.now(), true) },
  SUMIF: conditional('sum'),
  COUNTIF: conditional('count'),
  AVERAGEIF: conditional('average'),
  VLOOKUP,
  INDEX,
  MATCH,
  ISBLANK: isTest((v) => v === null),
  ISNUMBER: isTest((v) => typeof v === 'number'),
  ISTEXT: isTest((v) => typeof v === 'string'),
  ISERROR: isTest(isError)
}
