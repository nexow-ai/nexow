// @vitest-environment node
//
// calls:tick — one service-role RPC (close_stale_calls): reports what it closed, does nothing
// before the migration exists, never throws.
import { beforeAll, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => ({ rpc: db.rpc }) }))

type Task = { run: () => Promise<{ result: unknown }> }
let task: Task
beforeAll(async () => {
  ;(globalThis as Record<string, unknown>).defineTask = (t: Task) => t
  task = (await import('~~/server/tasks/calls/tick')).default as unknown as Task
})

describe('calls:tick', () => {
  it('reports how many calls it closed', async () => {
    db.rpc.mockResolvedValueOnce({ data: 2, error: null })
    expect(await task.run()).toEqual({ result: { closed: 2 } })
    expect(db.rpc).toHaveBeenCalledWith('close_stale_calls')
  })
  it('skips quietly before the migration', async () => {
    db.rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'missing' } })
    expect(await task.run()).toEqual({ result: { skipped: 'close_stale_calls missing' } })
  })
  it('never throws', async () => {
    db.rpc.mockRejectedValueOnce(new Error('network'))
    expect(await task.run()).toEqual({ result: { error: 'failed' } })
  })
})
