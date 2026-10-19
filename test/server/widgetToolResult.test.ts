// @vitest-environment node
//
// `server/api/widgets/jobs/[id]/tool-result.post.ts` — the tab's answer to a parked
// run_js. Ownership is the row's user_id (a stranger gets the same 404 as a missing
// job); the answer must match the parked tool_use id; the FIRST answer wins.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

const state = vi.hoisted(() => ({
  user: { sub: 'owner' } as { sub: string } | null,
  job: null as null | { id: string; user_id: string; pending_tool: unknown },
  updates: [] as unknown[],
  routerId: '11111111-2222-3333-4444-555555555555'
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => state.user)
}))
vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.job, error: null }) }) }),
      update: (values: Record<string, unknown>) => ({ eq: async () => { state.updates.push(values.pending_tool); return { error: null } } })
    })
  })
}))

let bodyToReturn: unknown
type Handler = (event: unknown) => Promise<any>
let handler: Handler

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.getRouterParam = vi.fn(() => state.routerId)
  handler = (await import('~~/server/api/widgets/jobs/[id]/tool-result.post')).default as unknown as Handler
})

const pending = { toolUseId: 'tu_1', name: 'run_js', input: { code: 'return 1' }, askedAt: 1 }

beforeEach(() => {
  state.user = { sub: 'owner' }
  state.job = { id: state.routerId, user_id: 'owner', pending_tool: pending }
  state.updates = []
  bodyToReturn = { toolUseId: 'tu_1', result: 'result (number): 1' }
})

describe('tool-result route', () => {
  it('records the first answer on the parked call', async () => {
    await expect(handler({})).resolves.toEqual({ ok: true, first: true })
    expect(state.updates[0]).toMatchObject({ ...pending, result: 'result (number): 1' })
    expect((state.updates[0] as { answeredAt: number }).answeredAt).toBeGreaterThan(0)
  })
  it('a second answer is acknowledged but not written', async () => {
    state.job!.pending_tool = { ...pending, result: 'first', answeredAt: 1 }
    await expect(handler({})).resolves.toEqual({ ok: true, first: false })
    expect(state.updates).toEqual([])
  })
  it('an answer to a call that is not parked is reported, not written', async () => {
    bodyToReturn = { toolUseId: 'tu_other', result: 'x' }
    await expect(handler({})).resolves.toEqual({ ok: false, reason: 'not-pending' })
    state.job!.pending_tool = null
    bodyToReturn = { toolUseId: 'tu_1', result: 'x' }
    await expect(handler({})).resolves.toEqual({ ok: false, reason: 'not-pending' })
    expect(state.updates).toEqual([])
  })
  it("someone else's job answers 404, like a missing one; no session is 401", async () => {
    state.job!.user_id = 'stranger'
    await expect(handler({})).rejects.toMatchObject({ statusCode: 404 })
    state.job = null
    await expect(handler({})).rejects.toMatchObject({ statusCode: 404 })
    state.user = null
    await expect(handler({})).rejects.toMatchObject({ statusCode: 401 })
  })
  it('caps the result and requires a toolUseId', async () => {
    bodyToReturn = { toolUseId: 'tu_1', result: 'x'.repeat(10_000) }
    await handler({})
    expect((state.updates[0] as { result: string }).result.length).toBe(6000)
    bodyToReturn = { result: 'x' }
    await expect(handler({})).rejects.toMatchObject({ statusCode: 400 })
  })
})
