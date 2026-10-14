// @vitest-environment node
//
// `docs:purge`, the daily tombstone sweep. It runs unattended on a Cloudflare scheduled
// invocation and DELETES rows, so the failure modes worth pinning are the quiet ones: asking
// for a retention shorter than the SQL floor allows, looping forever on a backlog, or
// throwing out of the scheduled invocation.
//
// Same harness as tasksBillingSweep.test.ts: Nitro's `defineTask` auto-import on globalThis
// and `serviceRoleClient` replaced. The stand-in implements purge_user_doc_tombstones the way
// 0162 does (oldest first, bounded by p_limit, 7-day floor) over a plain array.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'

const state = vi.hoisted(() => ({
  /** Tombstone count the "database" holds. */
  tombstones: 0,
  calls: [] as { p_older_than: string; p_limit: number }[],
  rpcError: null as string | null,
  clientError: null as string | null
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => {
    if (state.clientError) throw new Error(state.clientError)
    return {
      rpc: async (fn: string, args: { p_older_than: string; p_limit: number }) => {
        if (fn !== 'purge_user_doc_tombstones') return { data: null, error: { message: `unexpected rpc ${fn}` } }
        state.calls.push(args)
        if (state.rpcError) return { data: null, error: { message: state.rpcError } }
        const n = Math.min(state.tombstones, args.p_limit)
        state.tombstones -= n
        return { data: n, error: null }
      }
    }
  }
}))

interface PurgeResult { purged: number; batches?: number; more?: boolean; error?: string }
let purge: { run: () => Promise<{ result: PurgeResult }> }
let retention: string

beforeAll(async () => {
  ;(globalThis as Record<string, unknown>).defineTask = (def: unknown) => def
  const mod = await import('~~/server/tasks/docs/purge')
  purge = mod.default as unknown as typeof purge
  retention = mod.TOMBSTONE_RETENTION
})

beforeEach(() => {
  state.tombstones = 0
  state.calls = []
  state.rpcError = null
  state.clientError = null
})

describe('docs:purge', () => {
  it('asks for the 30-day retention, which is well above the 7-day SQL floor', async () => {
    await purge.run()
    expect(retention).toBe('30 days')
    expect(state.calls[0]).toEqual({ p_older_than: '30 days', p_limit: 5000 })
  })

  it('stops after one call when there is nothing (or less than a batch) to delete', async () => {
    state.tombstones = 120
    const { result } = await purge.run()
    expect(result).toEqual({ purged: 120, batches: 1, more: false })
    expect(state.calls).toHaveLength(1)
  })

  it('keeps going while batches come back full, then stops on the first short one', async () => {
    state.tombstones = 12_000
    const { result } = await purge.run()
    expect(result.purged).toBe(12_000)
    expect(result.batches).toBe(3) // 5000 + 5000 + 2000
    expect(result.more).toBe(false)
  })

  it('caps one invocation and reports that more is left, so a huge backlog is worked off over several nights', async () => {
    state.tombstones = 5_000 * 25
    const { result } = await purge.run()
    expect(result.batches).toBe(20)
    expect(result.purged).toBe(100_000)
    expect(result.more).toBe(true)
    expect(state.tombstones).toBe(25_000)
  })

  it('reports an RPC failure with what it had purged so far, and never throws', async () => {
    state.tombstones = 100
    state.rpcError = 'permission denied'
    const { result } = await purge.run()
    expect(result.error).toBe('permission denied')
    expect(result.purged).toBe(0)
    expect(result.batches).toBe(0)
  })

  it('reports a missing service-role client instead of throwing out of the scheduled invocation', async () => {
    state.clientError = 'NUXT_SUPABASE_SECRET_KEY is not set'
    const { result } = await purge.run()
    expect(result).toEqual({ purged: 0, error: 'NUXT_SUPABASE_SECRET_KEY is not set' })
    expect(state.calls).toHaveLength(0)
  })
})
