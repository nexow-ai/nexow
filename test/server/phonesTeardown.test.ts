// @vitest-environment node
//
// teardownAccountPhones (server/utils/phones/teardown.ts): the step account
// deletion runs between cancelling billing and erasing data. A Twilio number and
// a Genymotion image are paid resources the row cascade cannot reach, so the
// helper must release them while the rows still name them — or say how many are
// left so the route refuses and the retry resumes.
//
// runPhoneSteps is stubbed at the seam (the step function is phonesAdvance's);
// the database is a few lines of in-memory PostgREST.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { PhonesConfig } from '~~/server/utils/phones/config'

type Row = Record<string, any>

const state = vi.hoisted(() => ({
  phones: [] as Row[],
  readError: null as { code?: string; message: string } | null,
  updates: [] as { payload: Row; filters: [string, string, unknown][] }[],
  stepped: [] as { id: string; status: string; power: string; route: string; budgetMs: number }[],
  /** Rows runPhoneSteps hands back (still there) instead of null (gone). */
  survivors: new Set<string>(),
  /** Simulated wall-clock cost of one runPhoneSteps call. */
  stepCostMs: 0
}))

vi.mock('~~/server/utils/phones/runner', () => ({
  phoneDeps: () => ({}),
  runPhoneSteps: vi.fn(async (_db: unknown, row: Row, _deps: unknown, route: string, opts: { budgetMs: number }) => {
    state.stepped.push({ id: row.id, status: row.status, power: row.power, route, budgetMs: opts.budgetMs })
    if (state.stepCostMs) vi.setSystemTime(Date.now() + state.stepCostMs)
    return state.survivors.has(row.id) ? row : null
  })
}))

import { teardownAccountPhones } from '~~/server/utils/phones/teardown'

function fakeDb() {
  return {
    from: (_table: string) => ({
      select: () => ({
        eq: async (col: string, value: unknown) =>
          state.readError
            ? { data: null, error: state.readError }
            : { data: state.phones.filter((r) => r[col] === value), error: null }
      }),
      update: (payload: Row) => {
        const filters: [string, string, unknown][] = []
        state.updates.push({ payload, filters })
        const q = {
          eq(col: string, value: unknown) { filters.push(['eq', col, value]); return q },
          neq(col: string, value: unknown) { filters.push(['neq', col, value]); return q },
          then(resolve: (v: unknown) => unknown) {
            for (const r of state.phones) {
              const hit = filters.every(([op, col, v]) => (op === 'eq' ? r[col] === v : r[col] !== v))
              if (hit) Object.assign(r, payload)
            }
            return Promise.resolve({ data: null, error: null }).then(resolve)
          }
        }
        return q
      }
    })
  } as never
}

const CONFIG = {} as PhonesConfig

beforeEach(() => {
  state.phones = []
  state.readError = null
  state.updates = []
  state.stepped = []
  state.survivors = new Set()
  state.stepCostMs = 0
  vi.useRealTimers()
})

describe('teardownAccountPhones', () => {
  it('answers 0 and writes nothing for an account without phones, configured or not', async () => {
    await expect(teardownAccountPhones(fakeDb(), 'u1', null)).resolves.toBe(0)
    expect(state.updates).toEqual([])
    expect(state.stepped).toEqual([])
  })

  it('refuses rather than orphan a number when phones exist but the deployment cannot reach the providers', async () => {
    state.phones = [{ id: 'p1', user_id: 'u1', status: 'ready', power: 'off' }]
    await expect(teardownAccountPhones(fakeDb(), 'u1', null)).rejects.toThrow(/not configured/)
    expect(state.phones[0]!.status).toBe('ready')
  })

  it('surfaces a failed read instead of treating it as "no phones"', async () => {
    state.readError = { message: 'db down' }
    await expect(teardownAccountPhones(fakeDb(), 'u1', CONFIG)).rejects.toThrow(/db down/)
  })

  it.each([
    ['PGRST205', "Could not find the table 'public.phones' in the schema cache"],
    ['42P01', 'relation "public.phones" does not exist']
  ])('answers 0 when the phones table is not there yet (%s)', async (code, message) => {
    state.readError = { code, message }
    await expect(teardownAccountPhones(fakeDb(), 'u1', null)).resolves.toBe(0)
    expect(state.updates).toEqual([])
    expect(state.stepped).toEqual([])
  })

  it("marks only the account's phones deleting, without a save, and tears each one down", async () => {
    state.phones = [
      { id: 'p1', user_id: 'u1', status: 'online', power: 'on', phase: null, error: null },
      { id: 'p2', user_id: 'u1', status: 'error', power: 'off', phase: 'number', error: 'no_numbers' },
      { id: 'other', user_id: 'u2', status: 'online', power: 'on' }
    ]
    await expect(teardownAccountPhones(fakeDb(), 'u1', CONFIG)).resolves.toBe(0)

    const mark = state.updates[0]!
    expect(mark.payload).toMatchObject({ status: 'deleting', power: 'off', phase: null, error: null, attempts: 0 })
    expect(mark.filters).toContainEqual(['eq', 'user_id', 'u1'])
    // A phone already deleting keeps its progress (attempts, next_run_at).
    expect(mark.filters).toContainEqual(['neq', 'status', 'deleting'])
    expect(state.phones.find((r) => r.id === 'other')!.status).toBe('online')

    expect(state.stepped.map((s) => s.id)).toEqual(['p1', 'p2'])
    // The step function sees the deleting state, not the stale row it was read as.
    expect(state.stepped.every((s) => s.status === 'deleting' && s.power === 'off')).toBe(true)
    expect(state.stepped[0]!.route).toBe('/api/account/delete')
  })

  it('counts the phones a provider has not released yet', async () => {
    state.phones = [
      { id: 'p1', user_id: 'u1', status: 'ready', power: 'off' },
      { id: 'p2', user_id: 'u1', status: 'deleting', power: 'off' }
    ]
    state.survivors.add('p2')
    await expect(teardownAccountPhones(fakeDb(), 'u1', CONFIG)).resolves.toBe(1)
  })

  it('stops stepping once the budget is spent and counts the rest as remaining', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    state.phones = [
      { id: 'p1', user_id: 'u1', status: 'ready', power: 'off' },
      { id: 'p2', user_id: 'u1', status: 'ready', power: 'off' },
      { id: 'p3', user_id: 'u1', status: 'ready', power: 'off' }
    ]
    state.stepCostMs = 15_000
    await expect(teardownAccountPhones(fakeDb(), 'u1', CONFIG, 25_000)).resolves.toBe(1)
    expect(state.stepped.map((s) => s.id)).toEqual(['p1', 'p2'])
    // Each phone gets only what is left of the budget.
    expect(state.stepped.map((s) => s.budgetMs)).toEqual([25_000, 10_000])
  })
})
