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
  /** Old performance samples the "database" holds. */
  samples: 0,
  /** Old error reports the "database" holds. */
  errorEvents: 0,
  /** Old widget activity rows (detail + rollups) the "database" holds. */
  activity: 0,
  activityCalls: [] as { p_older_than: string; p_limit: number }[],
  activityRpcError: null as string | null,
  calls: [] as { p_older_than: string; p_limit: number }[],
  sampleCalls: [] as { p_older_than: string; p_limit: number }[],
  errorCalls: [] as { p_older_than: string; p_limit: number }[],
  rpcError: null as string | null,
  sampleRpcError: null as string | null,
  errorRpcError: null as string | null,
  clientError: null as string | null
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => {
    if (state.clientError) throw new Error(state.clientError)
    return {
      rpc: async (fn: string, args: { p_older_than: string; p_limit: number }) => {
        if (fn === 'purge_old_error_events') {
          state.errorCalls.push(args)
          if (state.errorRpcError) return { data: null, error: { message: state.errorRpcError } }
          const n = Math.min(state.errorEvents, args.p_limit)
          state.errorEvents -= n
          return { data: n, error: null }
        }
        if (fn === 'purge_old_widget_activity') {
          state.activityCalls.push(args)
          if (state.activityRpcError) return { data: null, error: { message: state.activityRpcError } }
          const n = Math.min(state.activity, args.p_limit)
          state.activity -= n
          return { data: n, error: null }
        }
        if (fn === 'purge_old_perf_samples') {
          state.sampleCalls.push(args)
          if (state.sampleRpcError) return { data: null, error: { message: state.sampleRpcError } }
          const n = Math.min(state.samples, args.p_limit)
          state.samples -= n
          return { data: n, error: null }
        }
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

interface JobResult { purged: number; batches?: number; more?: boolean; error?: string }
interface BrowserSweep { checked: number; forgotten: number; contextsDeleted: number; retried: number; error?: string }
interface PurgeResult extends JobResult { perfSamples: JobResult; errorEvents: JobResult; widgetActivity: JobResult; webBrowsers: BrowserSweep }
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
  state.samples = 0
  state.errorEvents = 0
  state.activity = 0
  state.activityCalls = []
  state.activityRpcError = null
  state.calls = []
  state.sampleCalls = []
  state.errorCalls = []
  state.rpcError = null
  state.sampleRpcError = null
  state.errorRpcError = null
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
    expect(result).toMatchObject({ purged: 120, batches: 1, more: false })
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
    expect(result).toMatchObject({ purged: 0, error: 'NUXT_SUPABASE_SECRET_KEY is not set' })
    expect(result.perfSamples).toMatchObject({ purged: 0, error: 'NUXT_SUPABASE_SECRET_KEY is not set' })
    expect(result.errorEvents).toMatchObject({ purged: 0, error: 'NUXT_SUPABASE_SECRET_KEY is not set' })
    expect(result.widgetActivity).toMatchObject({ purged: 0, error: 'NUXT_SUPABASE_SECRET_KEY is not set' })
    expect(state.calls).toHaveLength(0)
    expect(state.sampleCalls).toHaveLength(0)
    expect(state.errorCalls).toHaveLength(0)
  })
})

describe('docs:purge — performance samples', () => {
  it('asks for the 90-day retention, in larger batches than the tombstone job', async () => {
    await purge.run()
    expect(state.sampleCalls[0]).toEqual({ p_older_than: '90 days', p_limit: 10_000 })
  })

  it('drains a backlog batch by batch and stops on the first short one', async () => {
    state.samples = 25_000
    const { result } = await purge.run()
    expect(result.perfSamples).toEqual({ purged: 25_000, batches: 3, more: false }) // 10k + 10k + 5k
    expect(state.samples).toBe(0)
  })

  it('caps one invocation and reports that more is left', async () => {
    state.samples = 10_000 * 25
    const { result } = await purge.run()
    expect(result.perfSamples.batches).toBe(20)
    expect(result.perfSamples.more).toBe(true)
    expect(state.samples).toBe(50_000)
  })

  it('is isolated from the tombstone job: a failing one never costs the other', async () => {
    state.tombstones = 300
    state.samples = 200
    state.rpcError = 'tombstone job down'
    let { result } = await purge.run()
    expect(result.error).toBe('tombstone job down')
    expect(result.perfSamples).toEqual({ purged: 200, batches: 1, more: false })

    state.rpcError = null
    state.sampleRpcError = 'perf job down'
    state.samples = 50
    ;({ result } = await purge.run())
    expect(result.purged).toBe(300)
    expect(result.error).toBeUndefined()
    expect(result.perfSamples.error).toBe('perf job down')
  })
})

describe('docs:purge — error reports', () => {
  it('asks for the 30-day retention, well above the 7-day SQL floor', async () => {
    const mod = await import('~~/server/tasks/docs/purge')
    expect(mod.ERROR_EVENT_RETENTION).toBe('30 days')
    await purge.run()
    expect(state.errorCalls[0]).toEqual({ p_older_than: '30 days', p_limit: 10_000 })
  })

  it('drains a backlog batch by batch, and caps one invocation', async () => {
    state.errorEvents = 15_000
    let { result } = await purge.run()
    expect(result.errorEvents).toEqual({ purged: 15_000, batches: 2, more: false })

    state.errorEvents = 10_000 * 21
    ;({ result } = await purge.run())
    expect(result.errorEvents.batches).toBe(20)
    expect(result.errorEvents.more).toBe(true)
    expect(state.errorEvents).toBe(10_000)
  })

  it('is isolated from the other jobs — including before 0200 is applied, when the function is missing', async () => {
    state.tombstones = 10
    state.samples = 20
    state.errorRpcError = 'Could not find the function public.purge_old_error_events(p_limit, p_older_than) in the schema cache'
    const { result } = await purge.run()
    expect(result.purged).toBe(10)
    expect(result.error).toBeUndefined()
    expect(result.perfSamples).toEqual({ purged: 20, batches: 1, more: false })
    expect(result.errorEvents.error).toMatch(/purge_old_error_events/)
    expect(result.errorEvents.purged).toBe(0)
  })

  it('still runs when an earlier job failed', async () => {
    state.rpcError = 'tombstone job down'
    state.sampleRpcError = 'perf job down'
    state.errorEvents = 5
    const { result } = await purge.run()
    expect(result.errorEvents).toEqual({ purged: 5, batches: 1, more: false })
  })
})

describe('docs:purge — widget activity (0206)', () => {
  it('asks for the 30-day detail retention, well above the 7-day SQL floor', async () => {
    const mod = await import('~~/server/tasks/docs/purge')
    expect(mod.WIDGET_ACTIVITY_RETENTION).toBe('30 days')
    await purge.run()
    expect(state.activityCalls[0]).toEqual({ p_older_than: '30 days', p_limit: 10_000 })
  })

  it('drains a backlog batch by batch', async () => {
    state.activity = 12_000
    const { result } = await purge.run()
    expect(result.widgetActivity).toEqual({ purged: 12_000, batches: 2, more: false })
  })

  it('is isolated from the other jobs before 0206 is applied, when the function is missing', async () => {
    state.tombstones = 10
    state.errorEvents = 3
    state.activityRpcError = 'Could not find the function public.purge_old_widget_activity(p_limit, p_older_than) in the schema cache'
    const { result } = await purge.run()
    expect(result.purged).toBe(10)
    expect(result.errorEvents).toEqual({ purged: 3, batches: 1, more: false })
    expect(result.widgetActivity.error).toMatch(/purge_old_widget_activity/)
    expect(result.widgetActivity.purged).toBe(0)
  })
})

// Job 5 — the cloud browsers of deleted widgets — is pinned in webBrowserMemorySweep.test.ts.
// What matters here is only that it can never cost the others: this stand-in client has no
// `.from` at all, the way an un-migrated or broken database looks to it.
describe('docs:purge — cloud browsers of deleted widgets', () => {
  it('is isolated from the other jobs when it cannot run', async () => {
    state.tombstones = 4
    state.samples = 2
    const { result } = await purge.run()
    expect(result.purged).toBe(4)
    expect(result.perfSamples.purged).toBe(2)
    expect(result.webBrowsers).toMatchObject({ forgotten: 0 })
    expect(result.webBrowsers.error).toBeTruthy()
  })
})

