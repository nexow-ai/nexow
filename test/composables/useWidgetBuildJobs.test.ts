// useWidgetBuildJobs: the auth-hydration guard (an empty userId must never reach
// PostgREST — `user_id=eq.undefined` 400s) and the active-builds mirror.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useWidgetBuildJobs } from '~/composables/widgets/useWidgetBuildJobs'

const state = {
  rows: [] as unknown[],
  error: null as { message: string } | null,
  queries: [] as Array<{ table: string, filters: Record<string, unknown> }>
}

function reset() {
  state.rows = []
  state.error = null
  state.queries = []
}

const channelMock = {
  on: vi.fn().mockReturnThis(),
  subscribe: vi.fn().mockReturnThis()
}

const client = {
  from: vi.fn((table: string) => {
    const q = { table, filters: {} as Record<string, unknown> }
    state.queries.push(q)
    const chain = {
      select: () => chain,
      eq: (col: string, val: unknown) => {
        q.filters[col] = val
        return chain
      },
      in: () => Promise.resolve({ data: state.rows, error: state.error })
    }
    return chain
  }),
  channel: vi.fn((..._args: any[]) => channelMock),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)

function flush() {
  return new Promise((r) => setTimeout(r))
}

describe('useWidgetBuildJobs', () => {
  beforeEach(() => {
    // Tear down the module-level channel binding a previous test left behind.
    useWidgetBuildJobs().stop()
    reset()
    vi.clearAllMocks()
  })

  it('start with an empty userId neither queries nor opens a channel', async () => {
    const { start } = useWidgetBuildJobs()
    start('')
    await flush()
    expect(client.from).not.toHaveBeenCalled()
    expect(client.channel).not.toHaveBeenCalled()
  })

  it('refresh with an empty userId does not hit Supabase', async () => {
    const { refresh } = useWidgetBuildJobs()
    await refresh('')
    expect(client.from).not.toHaveBeenCalled()
  })

  it('start queries active jobs filtered on the user and mirrors them by widget id', async () => {
    state.rows = [
      { id: 'job-1', widget_id: 'w-1', status: 'running', phase: 'writing', updated_at: '2026-07-01T00:00:00Z' }
    ]
    const { start, builds } = useWidgetBuildJobs()
    start('user-1')
    await flush()
    expect(client.from).toHaveBeenCalledWith('widget_build_jobs')
    expect(state.queries[0]?.filters).toMatchObject({ user_id: 'user-1' })
    expect(client.channel).toHaveBeenCalledWith(expect.stringMatching(/^widget-builds:user-1:/))
    expect(builds.value['w-1']).toMatchObject({ jobId: 'job-1', status: 'running', phase: 'writing' })
  })

  it('gives every subscribe its own channel topic', async () => {
    // removeChannel is fire-and-forget, so re-subscribing under a FIXED topic
    // collided with the channel still tearing down — which is why this feed could
    // never recover from a dropped socket. The suffix is what prevents that, so
    // assert the property (each topic is new) rather than the counter's current
    // value: that is a module-level sequence no test resets, and pinning it makes
    // this assertion depend on how many subscribes happened to run before it.
    const { start, stop } = useWidgetBuildJobs()
    start('user-1')
    await flush()
    stop()
    start('user-1')
    await flush()

    const topics = client.channel.mock.calls.map(([topic]) => topic)
    expect(topics).toHaveLength(2)
    expect(new Set(topics).size).toBe(2)
    for (const topic of topics) expect(topic).toMatch(/^widget-builds:user-1:/)
  })

  it('stop tears the channel down and clears the mirror', async () => {
    state.rows = [
      { id: 'job-1', widget_id: 'w-1', status: 'queued', phase: null, updated_at: '2026-07-01T00:00:00Z' }
    ]
    const { start, stop, builds } = useWidgetBuildJobs()
    start('user-1')
    await flush()
    expect(Object.keys(builds.value)).toHaveLength(1)
    stop()
    expect(client.removeChannel).toHaveBeenCalled()
    expect(builds.value).toEqual({})
  })
})
