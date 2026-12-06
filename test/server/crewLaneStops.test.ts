// @vitest-environment node
//
// Per-lane Stop for crews (migration 0190): the owner's Stop lands as a crew_lane_stops
// row from any device, and the runner holding the run polls its own rows.
//
//   * the routes refuse a caller with no session, a run that is not theirs, and malformed
//     ids; a run that already ended answers ok without writing;
//   * requestLaneStop is idempotent and answers 503 when the table is not there yet
//     (deploys ship before migrations);
//   * pollLaneStops reports each stopped lane ONCE, and stops polling quietly when the
//     table is missing instead of breaking the run.

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'

const state = vi.hoisted(() => ({
  userId: null as string | null,
  rows: {
    copilot_runs: [] as Record<string, unknown>[],
    widget_build_jobs: [] as Record<string, unknown>[],
    crew_lane_stops: [] as Record<string, unknown>[]
  },
  missingTable: false,
  upserts: [] as Record<string, unknown>[]
}))

function fakeDb() {
  return {
    from(table: keyof typeof state.rows) {
      const filters: Array<(r: Record<string, unknown>) => boolean> = []
      const api = {
        select() { return api },
        eq(col: string, val: unknown) { filters.push((r) => r[col] === val); return api },
        async maybeSingle() {
          return { data: state.rows[table].find((r) => filters.every((f) => f(r))) ?? null, error: null }
        },
        async upsert(row: Record<string, unknown>) {
          if (state.missingTable && table === 'crew_lane_stops') return { error: { code: 'PGRST205', message: 'Could not find the table public.crew_lane_stops in the schema cache' } }
          state.upserts.push(row)
          const key = (r: Record<string, unknown>) => `${r.run_kind}|${r.run_id}|${r.lane_id}`
          if (!state.rows.crew_lane_stops.some((r) => key(r) === key(row))) state.rows.crew_lane_stops.push(row)
          return { error: null }
        },
        then(resolve: (v: unknown) => unknown) {
          if (state.missingTable && table === 'crew_lane_stops') return Promise.resolve({ data: null, error: { code: 'PGRST205', message: 'missing' } }).then(resolve)
          return Promise.resolve({ data: state.rows[table].filter((r) => filters.every((f) => f(r))), error: null }).then(resolve)
        }
      }
      return api
    }
  }
}

vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({ requestUserId: vi.fn(async () => state.userId) }))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: vi.fn(() => fakeDb()) }))

beforeAll(() => {
  Object.assign(globalThis, {
    defineEventHandler: (handler: unknown) => handler,
    createError,
    getRouterParam: (event: { context: { params: Record<string, string> } }, name: string) => event.context.params[name]
  })
})

beforeEach(() => {
  state.userId = null
  state.rows.copilot_runs = []
  state.rows.widget_build_jobs = []
  state.rows.crew_lane_stops = []
  state.missingTable = false
  state.upserts = []
})

const RUN = '11111111-2222-3333-4444-555555555555'
const ev = (id: string, lane: string) => ({ context: { params: { id, lane } } })

const routes = [
  { kind: 'copilot', table: 'copilot_runs' as const, load: () => import('~~/server/api/copilot/runs/[id]/lanes/[lane]/stop.post'), lane: 'toolu_01AbC~3' },
  { kind: 'build', table: 'widget_build_jobs' as const, load: () => import('~~/server/api/widgets/jobs/[id]/lanes/[lane]/stop.post'), lane: 'plan~2' }
]

describe.each(routes)('POST …/lanes/:lane/stop ($kind)', ({ kind, table, load, lane }) => {
  it('refuses a caller with no session', async () => {
    const { default: handler } = await load()
    await expect((handler as Function)(ev(RUN, lane))).rejects.toMatchObject({ statusCode: 401 })
  })

  it('refuses malformed ids', async () => {
    state.userId = 'u1'
    const { default: handler } = await load()
    await expect((handler as Function)(ev('nope', lane))).rejects.toMatchObject({ statusCode: 400 })
    await expect((handler as Function)(ev(RUN, 'a b; drop'))).rejects.toMatchObject({ statusCode: 400 })
  })

  it('refuses a run that is not the caller\'s', async () => {
    state.userId = 'u1'
    state.rows[table].push({ id: RUN, user_id: 'someone-else', status: 'running' })
    const { default: handler } = await load()
    await expect((handler as Function)(ev(RUN, lane))).rejects.toMatchObject({ statusCode: 404 })
    expect(state.upserts).toHaveLength(0)
  })

  it('records the stop for a running run, idempotently', async () => {
    state.userId = 'u1'
    state.rows[table].push({ id: RUN, user_id: 'u1', status: 'running' })
    const { default: handler } = await load()
    expect(await (handler as Function)(ev(RUN, lane))).toEqual({ ok: true, status: 'stopping' })
    expect(await (handler as Function)(ev(RUN, lane))).toEqual({ ok: true, status: 'stopping' })
    expect(state.rows.crew_lane_stops).toEqual([{ user_id: 'u1', run_kind: kind, run_id: RUN, lane_id: lane }])
  })

  it('answers ok without writing when the run already ended', async () => {
    state.userId = 'u1'
    state.rows[table].push({ id: RUN, user_id: 'u1', status: 'done' })
    const { default: handler } = await load()
    expect(await (handler as Function)(ev(RUN, lane))).toEqual({ ok: true, status: 'done' })
    expect(state.upserts).toHaveLength(0)
  })

  it('answers 503 while the table does not exist yet', async () => {
    state.userId = 'u1'
    state.missingTable = true
    state.rows[table].push({ id: RUN, user_id: 'u1', status: 'running' })
    const { default: handler } = await load()
    await expect((handler as Function)(ev(RUN, lane))).rejects.toMatchObject({ statusCode: 503 })
  })
})

describe('pollLaneStops', () => {
  it('reports each stopped lane once, for its own run only', async () => {
    vi.useFakeTimers()
    try {
      const { pollLaneStops } = await import('~~/server/utils/crewLaneStops')
      const seen: string[] = []
      const dispose = pollLaneStops(fakeDb() as never, { runKind: 'copilot', runId: RUN }, (l) => seen.push(l), 100)
      state.rows.crew_lane_stops.push({ run_kind: 'copilot', run_id: RUN, lane_id: 't~1' })
      state.rows.crew_lane_stops.push({ run_kind: 'build', run_id: RUN, lane_id: 'plan~1' })
      await vi.advanceTimersByTimeAsync(120)
      state.rows.crew_lane_stops.push({ run_kind: 'copilot', run_id: RUN, lane_id: 't~2' })
      await vi.advanceTimersByTimeAsync(120)
      await vi.advanceTimersByTimeAsync(120)
      dispose()
      expect(seen).toEqual(['t~1', 't~2'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops polling quietly when the table is missing', async () => {
    vi.useFakeTimers()
    try {
      const { pollLaneStops } = await import('~~/server/utils/crewLaneStops')
      state.missingTable = true
      const db = fakeDb()
      const from = vi.spyOn(db, 'from')
      pollLaneStops(db as never, { runKind: 'build', runId: RUN }, () => {}, 100)
      await vi.advanceTimersByTimeAsync(120)
      await vi.advanceTimersByTimeAsync(500)
      expect(from).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
