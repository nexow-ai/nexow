// @vitest-environment node
//
// The phones sweep: server/tasks/phones/tick.ts. It is the only driver of the
// phones nobody is watching — it meters them, idle-saves them, renews their rent
// and tears them down — and every step it runs may buy a number or start a
// billed device. So the claim matters more here than in any other sweep.
//
// What these tests protect:
//
//   * only DUE work is picked — not errored, next_run_at reached, lease absent or
//     expired — oldest first;
//   * the claim is real mutual exclusion: a phone another driver took between the
//     read and the claim is skipped, not stepped twice — and the claim uses PLAIN
//     filters (PostgREST answers `or=` on UPDATE with 42703 and would claim
//     nothing, forever);
//   * the lease is handed back after every step, including a failed one;
//   * one phone blowing up does not abort the sweep, and a lease lost mid-step
//     counts as a race, not a failure;
//   * the wall-clock budget refuses to CLAIM work it cannot finish;
//   * an unconfigured deployment and a schema behind the code are reported, not
//     thrown; old inbox rows age out.
//
// claimPhone and runPhoneStep are NOT mocked — they are what is under test. Only
// advancePhone (whose transitions test/server/phonesAdvance.test.ts owns) is
// stubbed at the seam.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'

type Row = Record<string, any>

interface RecordedCall {
  table: string
  op: 'select' | 'insert' | 'update' | 'delete'
  payload?: Row
  filters: { kind: string; col: string; value: unknown }[]
}

// ---- in-memory database ---------------------------------------------------------

const db = vi.hoisted(() => ({
  tables: { phones: [] as Row[], phone_messages: [] as Row[] } as Record<string, Row[]>,
  calls: [] as RecordedCall[],
  selectError: null as { code?: string; message: string } | null,
  /** Fires once, right before the first phones UPDATE that takes a lease: a racing driver. */
  raceOnClaim: null as ((rows: Row[]) => void) | null
}))

vi.mock('~~/server/utils/supabaseService', () => {
  type Filter = { kind: 'eq' | 'neq' | 'lt' | 'lte' | 'is' | 'or' | 'notnull'; col: string; value: unknown }

  // Every timestamp in play is an ISO string, so lexicographic order IS time order.
  const isBefore = (a: unknown, b: unknown) => typeof a === 'string' && a < String(b)

  /** PostgREST's `or=` grammar — only the two term shapes the sweep builds. */
  const orMatches = (row: Row, expr: string) =>
    expr.split(',').some((term) => {
      const [col, op, ...rest] = term.split('.')
      const raw = rest.join('.').replace(/^"|"$/g, '')
      if (op === 'is') return (row[col!] ?? null) === (raw === 'null' ? null : raw)
      if (op === 'lt') return isBefore(row[col!], raw)
      throw new Error(`unsupported or= term: ${term}`)
    })

  class Query {
    private filters: Filter[] = []
    private selected = false
    private limitN: number | null = null
    private sortBy: { col: string; asc: boolean } | null = null
    private writeOrRejected = false

    constructor(
      private table: string,
      private op: 'select' | 'insert' | 'update' | 'delete',
      private payload?: Row
    ) {
      db.calls.push({ table, op, payload, filters: this.filters })
    }

    eq(col: string, value: unknown) { this.filters.push({ kind: 'eq', col, value }); return this }
    neq(col: string, value: unknown) { this.filters.push({ kind: 'neq', col, value }); return this }
    lt(col: string, value: unknown) { this.filters.push({ kind: 'lt', col, value }); return this }
    lte(col: string, value: unknown) { this.filters.push({ kind: 'lte', col, value }); return this }
    is(col: string, value: unknown) { this.filters.push({ kind: 'is', col, value }); return this }
    not(col: string, op: string, value: unknown) {
      if (op !== 'is' || value !== null) throw new Error(`unsupported not(): ${col} ${op}`)
      this.filters.push({ kind: 'notnull', col, value: null })
      return this
    }
    or(expr: string) {
      // Verified live: PostgREST answers a logic-tree filter on a write with 42703.
      if (this.op !== 'select') this.writeOrRejected = true
      this.filters.push({ kind: 'or', col: '', value: expr })
      return this
    }
    select(_cols?: string) { this.selected = true; return this }
    limit(n: number) { this.limitN = n; return this }
    order(col: string, opts?: { ascending?: boolean }) {
      this.sortBy = { col, asc: opts?.ascending !== false }
      return this
    }

    private rows(): Row[] { return db.tables[this.table] ?? (db.tables[this.table] = []) }

    private matches(row: Row): boolean {
      return this.filters.every((f) => {
        if (f.kind === 'eq') return row[f.col] === f.value
        if (f.kind === 'neq') return row[f.col] !== f.value
        if (f.kind === 'is') return (row[f.col] ?? null) === f.value
        if (f.kind === 'notnull') return (row[f.col] ?? null) !== null
        if (f.kind === 'lt') return isBefore(row[f.col], f.value)
        if (f.kind === 'lte') return row[f.col] === f.value || isBefore(row[f.col], f.value)
        return orMatches(row, String(f.value))
      })
    }

    private run() {
      if (this.writeOrRejected) {
        return { data: null, error: { code: '42703', message: 'column phones.lease_until does not exist' } }
      }
      const rows = this.rows()
      switch (this.op) {
        case 'select': {
          if (db.selectError) return { data: null, error: db.selectError }
          let out = rows.filter((r) => this.matches(r))
          if (this.sortBy) {
            const { col, asc } = this.sortBy
            out = [...out].sort((a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? '')) * (asc ? 1 : -1))
          }
          if (this.limitN != null) out = out.slice(0, this.limitN)
          return { data: out, error: null }
        }
        case 'insert':
          throw new Error('the sweep never inserts')
        case 'update': {
          if (this.table === 'phones' && this.payload?.lease_until && db.raceOnClaim) {
            const race = db.raceOnClaim
            db.raceOnClaim = null
            race(rows)
          }
          const hit = rows.filter((r) => this.matches(r))
          for (const r of hit) Object.assign(r, this.payload)
          return { data: this.selected ? hit.map((r) => ({ id: r.id })) : null, error: null }
        }
        case 'delete': {
          const hit = rows.filter((r) => this.matches(r))
          db.tables[this.table] = rows.filter((r) => !hit.includes(r))
          return { data: null, error: null }
        }
      }
    }

    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      try {
        return Promise.resolve(this.run()).then(resolve, reject)
      } catch (e) {
        return Promise.reject(e).then(resolve, reject)
      }
    }
  }

  return {
    serviceRoleClient: () => ({
      from: (table: string) => ({
        select: (cols?: string) => new Query(table, 'select').select(cols),
        update: (payload: Row) => new Query(table, 'update', payload),
        delete: () => new Query(table, 'delete')
      })
    })
  }
})

vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({ requestUserId: vi.fn() }))

const cfg = vi.hoisted(() => ({ configured: true }))

vi.mock('~~/server/utils/phones/config', async (importOriginal) => {
  const original = await importOriginal<typeof import('~~/server/utils/phones/config')>()
  return {
    ...original,
    phonesConfig: () =>
      cfg.configured
        ? {
            twilio: { accountSid: 'AC1', apiKeySid: 'SK1', apiKeySecret: 's', authToken: 't', webhookBaseUrl: 'https://nexow.test' },
            genymotion: {
              apiToken: 'g',
              goldenImageUuid: 'img',
              hardwareProfileUuid: 'hw',
              timeoutGlobal: 270,
              timeoutInactivity: 30,
              maxOnline: 2,
              minuteCents: 6,
              googlePlay: false
            },
            phones: { countries: [{ cc: 'US', type: 'local' }], idleMinutes: 10, maxSessionMinutes: 240, rentGraceDays: 7 }
          }
        : null
  }
})

// ---- the step function, stubbed at the seam phonesAdvance.test.ts owns ----------

const step = vi.hoisted(() => ({
  calls: [] as { id: string; lease: string; route: string }[],
  impl: null as ((client: any, row: Row, lease: string) => Promise<unknown>) | null
}))

vi.mock('~~/server/utils/phones/advance', async (importOriginal) => {
  const original = await importOriginal<typeof import('~~/server/utils/phones/advance')>()
  return {
    ...original,
    advancePhone: vi.fn(async (client: any, row: Row, lease: string, _deps: unknown, route: string) => {
      step.calls.push({ id: row.id, lease, route })
      if (step.impl) await step.impl(client, row, lease)
      // A healthy step: one write, conditioned on the lease, scheduling the next.
      const next = new Date(Date.now() + 60_000).toISOString()
      await client.from('phones').update({ next_run_at: next, attempts: 0 }).eq('id', row.id).eq('lease_until', lease).select('id')
      return { row: { ...row, next_run_at: next } }
    })
  }
})

// ---- Nitro auto-import shims ----------------------------------------------------

interface SweepSummary {
  due: number
  ok: number
  failed: number
  raced: number
  deferred: number
  error?: string
}

let sweep: () => Promise<SweepSummary>
let warn: ReturnType<typeof vi.spyOn>

beforeAll(async () => {
  ;(globalThis as Record<string, unknown>).defineTask = (def: unknown) => def
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const task = (await import('~~/server/tasks/phones/tick')).default as unknown as {
    run: () => Promise<{ result: SweepSummary }>
  }
  sweep = async () => (await task.run()).result
})

// ---- fixtures -------------------------------------------------------------------

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const iso = (deltaMs: number) => new Date(Date.now() + deltaMs).toISOString()

let seq = 0

/** A phone row; defaults to "online, due right now, never claimed". */
function phone(patch: Row = {}): Row {
  const row: Row = {
    id: `phone-${++seq}`,
    user_id: 'u1',
    status: 'online',
    power: 'on',
    next_run_at: iso(-MINUTE),
    lease_until: null,
    attempts: 0,
    ...patch
  }
  db.tables.phones!.push(row)
  return row
}

const phoneUpdates = () => db.calls.filter((c) => c.table === 'phones' && c.op === 'update')

beforeEach(() => {
  db.tables = { phones: [], phone_messages: [] }
  db.calls = []
  db.selectError = null
  db.raceOnClaim = null
  step.calls = []
  step.impl = null
  cfg.configured = true
  warn.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

// ---- tests ----------------------------------------------------------------------

describe('phones:tick', () => {
  it('steps only due, unclaimed, non-errored phones, oldest first', async () => {
    const older = phone({ next_run_at: iso(-10 * MINUTE) })
    const expired = phone({ next_run_at: iso(-MINUTE), lease_until: iso(-5_000) })
    phone({ next_run_at: iso(5 * MINUTE) }) // not due
    phone({ lease_until: iso(30_000) }) // another driver holds it
    phone({ status: 'error', next_run_at: null }) // waits for the user's Retry

    const summary = await sweep()

    expect(summary).toMatchObject({ due: 2, ok: 2, failed: 0, raced: 0, deferred: 0 })
    expect(step.calls.map((c) => c.id)).toEqual([older.id, expired.id])
    expect(step.calls.every((c) => c.route === 'task:phones:tick')).toBe(true)
  })

  it('also steps a FAILED phone that still holds a number (its rent), never one without', async () => {
    const held = phone({ status: 'error', country_code: 'US', twilio_number_sid: 'PN1', next_run_at: iso(-MINUTE) })
    phone({ status: 'error', country_code: null, twilio_number_sid: null, next_run_at: iso(-MINUTE) })
    phone({ status: 'error', country_code: 'US', twilio_number_sid: 'PN2', next_run_at: iso(5 * DAY) }) // rent not due
    const summary = await sweep()
    expect(summary.due).toBe(1)
    expect(step.calls.map((c) => c.id)).toEqual([held.id])
  })

  it('claims with plain filters, conditioned on the slot being due, and hands the lease back', async () => {
    const p = phone()
    await sweep()

    const claim = phoneUpdates().find((c) => c.payload?.lease_until)!
    expect(claim.filters.some((f) => f.kind === 'or')).toBe(false)
    expect(claim.filters).toContainEqual(expect.objectContaining({ kind: 'eq', col: 'id', value: p.id }))
    expect(claim.filters).toContainEqual(expect.objectContaining({ kind: 'is', col: 'lease_until', value: null }))
    expect(claim.filters).toContainEqual(expect.objectContaining({ kind: 'lte', col: 'next_run_at' }))
    // The step wrote under the lease it was handed, then the lease was released.
    expect(step.calls[0]!.lease).toBe(claim.payload!.lease_until)
    expect(p.lease_until).toBeNull()
    expect(p.next_run_at > new Date().toISOString()).toBe(true)
  })

  it('re-asserts an expired lease as a plain lt filter', async () => {
    const p = phone({ lease_until: iso(-5_000) })
    await sweep()
    const claim = phoneUpdates().find((c) => c.payload?.lease_until)!
    expect(claim.filters).toContainEqual(expect.objectContaining({ kind: 'lt', col: 'lease_until' }))
    expect(step.calls.map((c) => c.id)).toEqual([p.id])
  })

  it('skips a phone another driver claimed between the read and the claim', async () => {
    const taken = phone({ next_run_at: iso(-2 * MINUTE) })
    const free = phone()
    db.raceOnClaim = (rows) => {
      rows.find((r) => r.id === taken.id)!.lease_until = iso(60_000)
    }

    const summary = await sweep()

    expect(summary).toMatchObject({ due: 2, ok: 1, raced: 1, failed: 0 })
    expect(step.calls.map((c) => c.id)).toEqual([free.id])
    // The other driver's lease is untouched.
    expect(taken.lease_until > new Date().toISOString()).toBe(true)
  })

  it('keeps going after a step throws, and still releases that phone', async () => {
    const bad = phone({ next_run_at: iso(-2 * MINUTE) })
    const good = phone()
    step.impl = async (_client, row) => {
      if (row.id === bad.id) throw new Error('genymotion 500')
    }

    const summary = await sweep()

    expect(summary).toMatchObject({ due: 2, ok: 1, failed: 1, raced: 0 })
    expect(step.calls.map((c) => c.id)).toEqual([bad.id, good.id])
    expect(bad.lease_until).toBeNull()
    expect(good.lease_until).toBeNull()
  })

  it('counts a lease lost mid-step as a race, not a failure', async () => {
    const { PhoneLeaseLost } = await import('~~/server/utils/phones/advance')
    phone()
    step.impl = async () => {
      throw new PhoneLeaseLost()
    }
    const summary = await sweep()
    expect(summary).toMatchObject({ due: 1, ok: 0, failed: 0, raced: 1 })
  })

  it('stops claiming once the wall-clock budget is spent', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const first = phone({ next_run_at: iso(-3 * MINUTE) })
    const second = phone({ next_run_at: iso(-2 * MINUTE) })
    phone({ next_run_at: iso(-MINUTE) })
    // The first step is slow enough to eat the whole budget.
    step.impl = async () => {
      vi.setSystemTime(Date.now() + 41_000)
    }

    const summary = await sweep()

    expect(summary).toMatchObject({ due: 3, ok: 1, deferred: 2 })
    expect(step.calls.map((c) => c.id)).toEqual([first.id])
    // A deferred phone was never claimed, so it costs no lease period.
    expect(second.lease_until).toBeNull()
    expect(phoneUpdates().filter((c) => c.payload?.lease_until)).toHaveLength(1)
  })

  it('does nothing on a deployment without phones configured', async () => {
    cfg.configured = false
    phone()
    const summary = await sweep()
    expect(summary.error).toBe('not configured')
    expect(db.calls).toEqual([])
  })

  it.each([
    ['PGRST205', "Could not find the table 'public.phones' in the schema cache"],
    ['42P01', 'relation "public.phones" does not exist']
  ])('reports a schema behind the code instead of throwing (%s)', async (code, message) => {
    db.selectError = { code, message }
    const summary = await sweep()
    expect(summary.error).toContain('phones')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('0170'))
    expect(step.calls).toEqual([])
  })

  it('ages inbox rows out after 90 days', async () => {
    db.tables.phone_messages = [
      { id: 'old', created_at: iso(-91 * DAY) },
      { id: 'recent', created_at: iso(-89 * DAY) }
    ]
    await sweep()
    expect(db.tables.phone_messages!.map((m) => m.id)).toEqual(['recent'])
  })
})
