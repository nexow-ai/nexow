// @vitest-environment node
//
// rooms:tick — the minute sweep is one service-role RPC (0211's rooms_tick): it reports what
// it did, does nothing (quietly) before the function exists, and never throws.
import { beforeAll, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => ({ rpc: db.rpc }) }))

type Task = { run: () => Promise<{ result: unknown }> }
let task: Task
beforeAll(async () => {
  ;(globalThis as Record<string, unknown>).defineTask = (t: Task) => t
  task = (await import('~~/server/tasks/rooms/tick')).default as unknown as Task
})

describe('rooms:tick', () => {
  it('runs rooms_tick and reports its counts', async () => {
    db.rpc.mockResolvedValueOnce({ data: { closed: 1, reminded: 2, lapsed: 0 }, error: null })
    expect(await task.run()).toEqual({ result: { closed: 1, reminded: 2, lapsed: 0 } })
    expect(db.rpc).toHaveBeenCalledWith('rooms_tick')
  })

  it('skips quietly before 0211 reaches the database', async () => {
    db.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } })
    expect(await task.run()).toEqual({ result: { skipped: 'rooms_tick missing' } })
  })

  it('never throws', async () => {
    db.rpc.mockRejectedValueOnce(new Error('network'))
    expect(await task.run()).toEqual({ result: { error: 'failed' } })
  })
})
