// Recalculation for the spreadsheet editor: which formulas read which cells, and the
// order to recompute them in after an edit.
//
// The graph is built on the first edit, not on load: a file's cached values are right
// until something changes, and parsing every formula of a big workbook just to show it
// would cost the first paint. After an edit, everything downstream of the changed cells
// is recomputed in dependency order (Kahn); what can't be ordered is a cycle (Tarjan),
// and its cells read #CIRC! while anything behind them still computes against that.

import { MAX_COLS, MAX_ROWS } from './sheetAddress'
import { UnsupportedFormulaError, cachedParse, evaluateFormula, refsOf } from './sheetFormula'
import { ERR, type EvalContext, type Scalar } from './sheetValues'

export function cellKey(s: number, r: number, c: number): number {
  return (s * MAX_ROWS + r) * MAX_COLS + c
}

export function keyParts(k: number): [number, number, number] {
  const c = k % MAX_COLS
  const rest = (k - c) / MAX_COLS
  const r = rest % MAX_ROWS
  return [(rest - r) / MAX_ROWS, r, c]
}

export interface FormulaInfo {
  f: string
  /** Typed in this editor: an unknown function is #NAME? rather than "keep the file's value". */
  typed: boolean
  /** An array formula — this evaluator computes single values only. */
  array: boolean
}

/** What the engine needs from the workbook. */
export interface CalcHost extends EvalContext {
  formula: (s: number, r: number, c: number) => FormulaInfo | undefined
  forEachFormula: (fn: (s: number, r: number, c: number) => void) => void
  /** A formula's new result; undefined: it couldn't be computed, keep the cached value. */
  setResult: (s: number, r: number, c: number, value: Scalar | undefined) => void
}

/** Ranges wider than this are checked one by one instead of indexed per column. */
const WIDE = 64

interface Precedents { cells: number[], cols: number[], wide: number[] }

export class Calc {
  // Arrays, not Sets: most cells have one reader, and a workbook can have 100k formulas.
  private cellDeps = new Map<number, number[]>()
  /** (sheet, column) → formula → row spans it reads in that column. */
  private colDeps = new Map<number, Map<number, Array<[number, number]>>>()
  /** sheet → formula → wide boxes it reads. */
  private wideDeps = new Map<number, Map<number, Array<[number, number, number, number]>>>()
  private precedents = new Map<number, Precedents>()
  private built = false

  constructor(private host: CalcHost) {}

  /** Forget the graph (cells moved, sheets came or went); rebuilt on the next recalc. */
  invalidate(): void {
    this.cellDeps.clear()
    this.colDeps.clear()
    this.wideDeps.clear()
    this.precedents.clear()
    this.built = false
  }

  /** A cell's formula was written, changed or removed. */
  update(s: number, r: number, c: number): void {
    if (!this.built) return
    const k = cellKey(s, r, c)
    this.unlink(k)
    this.link(s, r, c)
  }

  recalcAll(): void {
    const all: number[] = []
    this.host.forEachFormula((s, r, c) => all.push(cellKey(s, r, c)))
    this.recalc(all)
  }

  /** Recompute changed formulas and everything downstream of the changed cells. */
  recalc(changed: Iterable<number>): void {
    if (!this.built) this.build()
    const dirty = new Set<number>()
    const seen = new Set<number>()
    const queue: number[] = []
    for (const k of changed) {
      if (seen.has(k)) continue
      seen.add(k)
      queue.push(k)
      const [s, r, c] = keyParts(k)
      if (this.host.formula(s, r, c)) dirty.add(k)
    }
    const succ = new Map<number, number[]>()
    const indeg = new Map<number, number>()
    const found = new Set<number>()
    for (let i = 0; i < queue.length; i++) {
      const k = queue[i]!
      found.clear()
      this.dependents(k, found)
      const fromFormula = dirty.has(k)
      for (const d of found) {
        dirty.add(d)
        if (!seen.has(d)) {
          seen.add(d)
          queue.push(d)
        }
        if (fromFormula) {
          let list = succ.get(k)
          if (!list) succ.set(k, list = [])
          list.push(d)
          indeg.set(d, (indeg.get(d) ?? 0) + 1)
        }
      }
    }

    const finished = new Set<number>()
    const ready: number[] = []
    for (const k of dirty) if (!indeg.get(k)) ready.push(k)
    const release = (k: number) => {
      for (const d of succ.get(k) ?? []) {
        const n = indeg.get(d)! - 1
        indeg.set(d, n)
        if (n === 0 && !finished.has(d)) ready.push(d)
      }
    }
    for (;;) {
      while (ready.length) {
        const k = ready.pop()!
        if (finished.has(k)) continue
        this.evaluate(k)
        finished.add(k)
        release(k)
      }
      if (finished.size >= dirty.size) break
      const cyclic = this.cycles([...dirty].filter((k) => !finished.has(k)), succ)
      if (!cyclic.length) break
      for (const k of cyclic) {
        finished.add(k)
        const [s, r, c] = keyParts(k)
        this.host.setResult(s, r, c, ERR.CIRC)
      }
      for (const k of cyclic) release(k)
    }
  }

  private build(): void {
    this.host.forEachFormula((s, r, c) => this.link(s, r, c))
    this.built = true
  }

  private link(s: number, r: number, c: number): void {
    const fm = this.host.formula(s, r, c)
    if (!fm) return
    const k = cellKey(s, r, c)
    const p: Precedents = { cells: [], cols: [], wide: [] }
    for (const ref of refsOf(fm.f)) {
      const rs = ref.sheet === null ? s : this.host.sheetIndex(ref.sheet)
      if (rs < 0) continue
      if (ref.area === 'cell') {
        const pk = cellKey(rs, ref.r1, ref.c1)
        const readers = this.cellDeps.get(pk)
        if (readers) readers.push(k)
        else this.cellDeps.set(pk, [k])
        p.cells.push(pk)
      } else if (ref.c2 - ref.c1 < WIDE) {
        for (let col = ref.c1; col <= ref.c2; col++) {
          const ck = rs * MAX_COLS + col
          let byF = this.colDeps.get(ck)
          if (!byF) this.colDeps.set(ck, byF = new Map())
          let spans = byF.get(k)
          if (!spans) byF.set(k, spans = [])
          spans.push([ref.r1, ref.r2])
          p.cols.push(ck)
        }
      } else {
        let byF = this.wideDeps.get(rs)
        if (!byF) this.wideDeps.set(rs, byF = new Map())
        let boxes = byF.get(k)
        if (!boxes) byF.set(k, boxes = [])
        boxes.push([ref.r1, ref.c1, ref.r2, ref.c2])
        p.wide.push(rs)
      }
    }
    this.precedents.set(k, p)
  }

  private unlink(k: number): void {
    const p = this.precedents.get(k)
    if (!p) return
    for (const pk of p.cells) {
      const readers = this.cellDeps.get(pk)
      if (readers?.includes(k)) this.cellDeps.set(pk, readers.filter((f) => f !== k))
    }
    for (const ck of p.cols) this.colDeps.get(ck)?.delete(k)
    for (const s of p.wide) this.wideDeps.get(s)?.delete(k)
    this.precedents.delete(k)
  }

  private dependents(k: number, out: Set<number>): void {
    const [s, r, c] = keyParts(k)
    const direct = this.cellDeps.get(k)
    if (direct) for (const f of direct) out.add(f)
    const byCol = this.colDeps.get(s * MAX_COLS + c)
    if (byCol) {
      for (const [f, spans] of byCol) {
        if (spans.some(([a, b]) => r >= a && r <= b)) out.add(f)
      }
    }
    const wide = this.wideDeps.get(s)
    if (wide) {
      for (const [f, boxes] of wide) {
        if (boxes.some(([r1, c1, r2, c2]) => r >= r1 && r <= r2 && c >= c1 && c <= c2)) out.add(f)
      }
    }
  }

  private evaluate(k: number): void {
    const [s, r, c] = keyParts(k)
    const fm = this.host.formula(s, r, c)
    if (!fm) return
    const node = fm.array ? null : cachedParse(fm.f)
    if (!node) {
      this.host.setResult(s, r, c, fm.typed && !fm.array ? ERR.NAME : undefined)
      return
    }
    try {
      this.host.setResult(s, r, c, evaluateFormula(node, { ctx: this.host, sheet: s, r, c, typed: fm.typed }))
    } catch (err) {
      // An unknown function in a file's formula, or nesting deep enough to exhaust the
      // stack: keep the value the file was saved with.
      if (err instanceof UnsupportedFormulaError || err instanceof RangeError) this.host.setResult(s, r, c, undefined)
      else throw err
    }
  }

  /** Cells on a cycle among `nodes` (Tarjan's strongly connected components, iterative
   *  so a long chain can't overflow the stack). */
  private cycles(nodes: number[], succ: Map<number, number[]>): number[] {
    const inSet = new Set(nodes)
    const index = new Map<number, number>()
    const low = new Map<number, number>()
    const onStack = new Set<number>()
    const stack: number[] = []
    const out: number[] = []
    let next = 0
    const open = (v: number) => {
      index.set(v, next)
      low.set(v, next)
      next++
      stack.push(v)
      onStack.add(v)
    }
    for (const root of nodes) {
      if (index.has(root)) continue
      open(root)
      const work: Array<[number, number]> = [[root, 0]]
      while (work.length) {
        const top = work[work.length - 1]!
        const v = top[0]
        const edges = succ.get(v) ?? []
        if (top[1] < edges.length) {
          const w = edges[top[1]++]!
          if (!inSet.has(w)) continue
          if (!index.has(w)) {
            open(w)
            work.push([w, 0])
          } else if (onStack.has(w)) {
            low.set(v, Math.min(low.get(v)!, index.get(w)!))
          }
          continue
        }
        work.pop()
        if (work.length) {
          const u = work[work.length - 1]![0]
          low.set(u, Math.min(low.get(u)!, low.get(v)!))
        }
        if (low.get(v) === index.get(v)) {
          const comp: number[] = []
          let w: number
          do {
            w = stack.pop()!
            onStack.delete(w)
            comp.push(w)
          } while (w !== v)
          if (comp.length > 1 || edges.includes(v)) out.push(...comp)
        }
      }
    }
    return out
  }
}
