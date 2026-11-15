// An in-memory PostgREST stand-in for the widget-apps server tests.
//
// The house pattern (test/server/tasksBotsTick.test.ts) inlined per file; this one
// is shared because five suites need the same tables. Faithful on what the code
// under test leans on: filter chains actually filter, `.select()` after a write
// returns the affected rows, `upsert` honours `onConflict`, `.or()` works on a
// SELECT and answers 42703 on a write (the PostgREST v14 behaviour that killed the
// widgets:build claim in production), and every call is recorded so a test can
// assert what was written where.

import { vi } from 'vitest'

export type Row = Record<string, any>

export interface RecordedCall {
  table: string
  op: 'select' | 'insert' | 'update' | 'upsert' | 'delete'
  payload?: Row | Row[]
  filters: { kind: string; col: string; value: unknown }[]
}

export interface FakeDb {
  tables: Record<string, Row[]>
  calls: RecordedCall[]
  rpcCalls: { fn: string; args: Record<string, unknown> }[]
  rpc: Record<string, (args: Record<string, unknown>) => unknown | Promise<unknown>>
  /** Fires right before the next UPDATE on `table` (a racing writer). */
  beforeUpdate: Record<string, ((rows: Row[]) => void) | undefined>
  seq: number
  client: any
  reset(): void
}

type Filter = { kind: 'eq' | 'neq' | 'lt' | 'lte' | 'gt' | 'gte' | 'is' | 'in' | 'or'; col: string; value: unknown }

const isBefore = (a: unknown, b: unknown) => typeof a === 'string' && a < String(b)

/** A column, or a PostgREST JSON path into one (`data->lineage->>id`: `->>` reads text). */
function valueAt(row: Row, col: string): any {
  if (!col.includes('->')) return row[col]
  const [head, ...path] = col.split(/->>?/)
  let v: any = row[head!]
  for (const key of path) v = v && typeof v === 'object' ? v[key] : undefined
  if (/->>[^>]*$/.test(col) && v != null && typeof v === 'object') return JSON.stringify(v)
  return v
}

function orMatches(row: Row, expr: string): boolean {
  return expr.split(',').some((term) => {
    const [col, op, ...rest] = term.split('.')
    const raw = rest.join('.').replace(/^"|"$/g, '')
    if (op === 'is') return (row[col!] ?? null) === (raw === 'null' ? null : raw)
    if (op === 'lt') return isBefore(row[col!], raw)
    if (op === 'eq') return String(row[col!]) === raw
    throw new Error(`unsupported or= term: ${term}`)
  })
}

export function makeFakeDb(tables: string[] = []): FakeDb {
  const db: FakeDb = {
    tables: {},
    calls: [],
    rpcCalls: [],
    rpc: {},
    beforeUpdate: {},
    seq: 0,
    client: null,
    reset() {
      for (const t of Object.keys(db.tables)) db.tables[t] = []
      for (const t of tables) db.tables[t] = []
      db.calls = []
      db.rpcCalls = []
      db.beforeUpdate = {}
      db.seq = 0
    }
  }
  for (const t of tables) db.tables[t] = []

  class Query {
    private filters: Filter[] = []
    private selected = false
    /** `alias:column->path` entries of the select list, computed onto each returned row. */
    private aliases: [string, string][] = []
    private mode: 'single' | 'maybe' | null = null
    private limitN: number | null = null
    private sortBy: { col: string; asc: boolean } | null = null
    private writeOrRejected = false
    private onConflict: string[] | null = null

    constructor(private table: string, private op: RecordedCall['op'], private payload?: Row | Row[], opts?: { onConflict?: string }) {
      db.calls.push({ table, op, payload, filters: this.filters })
      if (opts?.onConflict) this.onConflict = opts.onConflict.split(',').map((s) => s.trim())
    }

    eq(col: string, value: unknown) { this.filters.push({ kind: 'eq', col, value }); return this }
    neq(col: string, value: unknown) { this.filters.push({ kind: 'neq', col, value }); return this }
    lt(col: string, value: unknown) { this.filters.push({ kind: 'lt', col, value }); return this }
    lte(col: string, value: unknown) { this.filters.push({ kind: 'lte', col, value }); return this }
    gt(col: string, value: unknown) { this.filters.push({ kind: 'gt', col, value }); return this }
    gte(col: string, value: unknown) { this.filters.push({ kind: 'gte', col, value }); return this }
    is(col: string, value: unknown) { this.filters.push({ kind: 'is', col, value }); return this }
    in(col: string, value: unknown[]) { this.filters.push({ kind: 'in', col, value }); return this }
    or(expr: string) {
      if (this.op !== 'select') this.writeOrRejected = true
      this.filters.push({ kind: 'or', col: '', value: expr })
      return this
    }
    select(cols?: string) {
      this.selected = true
      for (const part of (cols ?? '').split(',')) {
        const m = /^\s*(\w+):([\w>-]+)\s*$/.exec(part)
        if (m) this.aliases.push([m[1]!, m[2]!])
      }
      return this
    }
    limit(n: number) { this.limitN = n; return this }
    order(col: string, opts?: { ascending?: boolean }) { this.sortBy = { col, asc: opts?.ascending !== false }; return this }
    maybeSingle() { this.mode = 'maybe'; return this }
    single() { this.mode = 'single'; return this }

    private rows(): Row[] { return db.tables[this.table] ?? (db.tables[this.table] = []) }

    private matches(row: Row): boolean {
      return this.filters.every((f) => {
        const v = valueAt(row, f.col)
        switch (f.kind) {
          case 'eq': return v === f.value
          case 'neq': return v !== f.value
          case 'is': return (v ?? null) === f.value
          case 'lt': return isBefore(v, f.value) || (typeof v === 'number' && v < (f.value as number))
          case 'lte': return v === f.value || isBefore(v, f.value) || (typeof v === 'number' && v <= (f.value as number))
          case 'gt': return typeof v === 'number' ? v > (f.value as number) : isBefore(f.value, v)
          case 'gte': return v === f.value || (typeof v === 'number' ? v >= (f.value as number) : isBefore(f.value, v))
          case 'in': return (f.value as unknown[]).includes(v)
          case 'or': return orMatches(row, String(f.value))
        }
      })
    }

    private run(): { data: unknown; error: { code?: string; message: string } | null } {
      if (this.writeOrRejected) {
        return { data: null, error: { code: '42703', message: `column ${this.table}.or does not exist` } }
      }
      const rows = this.rows()
      let out: Row[]
      switch (this.op) {
        case 'select': {
          out = rows.filter((r) => this.matches(r))
          if (this.aliases.length) out = out.map((r) => ({ ...r, ...Object.fromEntries(this.aliases.map(([a, path]) => [a, valueAt(r, path) ?? null])) }))
          if (this.sortBy) {
            const { col, asc } = this.sortBy
            out = [...out].sort((a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * (asc ? 1 : -1))
          }
          if (this.limitN != null) out = out.slice(0, this.limitN)
          break
        }
        case 'insert': {
          const list = Array.isArray(this.payload) ? this.payload : [this.payload ?? {}]
          out = []
          for (const p of list) {
            const added = { id: `row-${++db.seq}`, ...p }
            rows.push(added)
            out.push(added)
          }
          break
        }
        case 'upsert': {
          const list = Array.isArray(this.payload) ? this.payload : [this.payload ?? {}]
          out = []
          for (const p of list) {
            const keys = this.onConflict ?? ['id']
            const hit = rows.find((r) => keys.every((k) => r[k] === p[k]))
            if (hit) {
              Object.assign(hit, p)
              out.push(hit)
            } else {
              const added = { id: `row-${++db.seq}`, ...p }
              rows.push(added)
              out.push(added)
            }
          }
          break
        }
        case 'update': {
          const race = db.beforeUpdate[this.table]
          if (race) {
            db.beforeUpdate[this.table] = undefined
            race(rows)
          }
          out = rows.filter((r) => this.matches(r))
          for (const r of out) Object.assign(r, this.payload)
          break
        }
        case 'delete': {
          out = rows.filter((r) => this.matches(r))
          db.tables[this.table] = rows.filter((r) => !out.includes(r))
          break
        }
      }
      if (this.mode === 'maybe') return { data: out[0] ?? null, error: null }
      if (this.mode === 'single') return out[0] ? { data: out[0], error: null } : { data: null, error: { message: 'no rows returned' } }
      if (this.op !== 'select' && !this.selected) return { data: null, error: null }
      return { data: out.map((r) => ({ ...r })), error: null }
    }

    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      try {
        return Promise.resolve(this.run()).then(resolve, reject)
      } catch (e) {
        return Promise.reject(e).then(resolve, reject)
      }
    }
  }

  db.client = {
    from: (table: string) => ({
      select: (cols?: string) => new Query(table, 'select').select(cols),
      insert: (payload: Row | Row[]) => new Query(table, 'insert', payload),
      update: (payload: Row) => new Query(table, 'update', payload),
      upsert: (payload: Row | Row[], opts?: { onConflict?: string }) => new Query(table, 'upsert', payload, opts),
      delete: () => new Query(table, 'delete')
    }),
    rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
      db.rpcCalls.push({ fn, args })
      const handler = db.rpc[fn]
      if (!handler) return { data: null, error: { message: `function ${fn} does not exist`, code: '42883' } }
      try {
        return { data: await handler(args), error: null }
      } catch (err) {
        return { data: null, error: { message: err instanceof Error ? err.message : String(err) } }
      }
    })
  }
  return db
}

export const rowsIn = (db: FakeDb, table: string): Row[] => (db.tables[table] ??= [])
