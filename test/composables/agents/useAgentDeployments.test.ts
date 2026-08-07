// Cross-device awareness of DEPLOYED agents. Two things here are load-bearing and
// invisible from the UI: every realtime event is advisory (the row can exceed the
// realtime record cap, so an event only schedules a refetch), and every write is
// guarded by the module-level `channelUserId` so a response that lands after an
// account switch — or after stop() — is discarded instead of repopulating the
// panel with the previous account's fleet.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useAgentDeployments, AgentQuotaError } from '~/composables/agents/useAgentDeployments'
import { makeAgent } from '~/agents/contract'

interface DeploymentRow {
  id: string
  enabled: boolean
  pause_reason: string | null
  snapshot: { cadence?: string } | null
  next_run_at: string | null
  last_run_at: string | null
  last_status: string | null
  last_error: string | null
  deployed_at: string
}

const state = {
  rows: [] as DeploymentRow[],
  error: null as { message: string } | null,
  /** user_id each query filtered on, in order. */
  filters: [] as string[],
  channels: [] as string[],
  removed: 0
}

const channelMock = {
  on: vi.fn((_event: string, _opts: Record<string, unknown>, _cb?: (p: unknown) => void) => channelMock),
  subscribe: vi.fn((cb?: (status: string) => void) => {
    cb?.('SUBSCRIBED')
    return channelMock
  })
}

// Only `agent_deployments` traffic is recorded: this one client is shared with
// whatever else the booted app queries, and the assertions below count queries.
const client = {
  from: vi.fn((table: string) => ({
    select: () => ({
      eq: (_col: string, value: string) => {
        if (table === 'agent_deployments') state.filters.push(value)
        return Promise.resolve({ data: state.error ? null : state.rows, error: state.error })
      }
    })
  })),
  channel: vi.fn((topic: string) => {
    if (topic.startsWith('agent-deployments:')) state.channels.push(topic)
    return channelMock
  }),
  removeChannel: vi.fn(() => { state.removed++ })
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useSupabaseUser', () => () => ref({ sub: 'u1' }))
// Signed OUT for the auth-lifecycle plugins so agent-deployments.client.ts does
// not open its own channel against this file's mock; the cases drive start()
// and stop() directly.
mockNuxtImport('useAuth', () => () => ({ userId: ref(''), isAuthenticated: ref(false) }))

const fetchMock = vi.fn(async (_url: string, _opts?: unknown): Promise<unknown> => ({}))
vi.stubGlobal('$fetch', fetchMock)

function row(over: Partial<DeploymentRow> = {}): DeploymentRow {
  return {
    id: 'a1',
    enabled: true,
    pause_reason: null,
    snapshot: { cadence: '1h' },
    next_run_at: '2026-08-01T10:00:00.000Z',
    last_run_at: '2026-08-01T09:00:00.000Z',
    last_status: 'ok',
    last_error: null,
    deployed_at: '2026-07-31T08:00:00.000Z',
    ...over
  }
}

const flush = (ms = 0) => new Promise(r => setTimeout(r, ms))

/** Channel topics without startLiveChannel's per-join `:<n>` uniqueness suffix. */
const topics = () => state.channels.map(t => t.replace(/:\d+$/, ''))

describe('useAgentDeployments', () => {
  beforeEach(() => {
    useAgentDeployments().stop()
    state.rows = []
    state.error = null
    state.filters = []
    state.channels = []
    state.removed = 0
    vi.clearAllMocks()
    fetchMock.mockResolvedValue({})
  })

  describe('loading', () => {
    it('opens one channel for the user and maps the rows', async () => {
      state.rows = [row()]
      const d = useAgentDeployments()

      d.start('u1')
      await flush()

      expect(topics()).toEqual(['agent-deployments:u1'])
      // Two reads, and both are wanted: start() loads immediately, and the
      // channel's first SUBSCRIBED runs the gap-recovery resync on top.
      expect(state.filters).toEqual(['u1', 'u1'])
      expect(d.loaded.value).toBe(true)
      expect(d.infoFor('a1')).toEqual({
        enabled: true,
        pauseReason: null,
        cadence: '1h',
        nextRunAt: Date.parse('2026-08-01T10:00:00.000Z'),
        lastRunAt: Date.parse('2026-08-01T09:00:00.000Z'),
        lastStatus: 'ok',
        lastError: null,
        deployedAt: Date.parse('2026-07-31T08:00:00.000Z')
      })
    })

    it('falls back to a manual cadence when the snapshot carries none', async () => {
      state.rows = [row({ snapshot: null }), row({ id: 'a2', snapshot: {} })]
      const d = useAgentDeployments()

      d.start('u1')
      await flush()

      expect(d.infoFor('a1')?.cadence).toBe('manual')
      expect(d.infoFor('a2')?.cadence).toBe('manual')
    })

    it('keeps a paused deployment’s reason and error', async () => {
      state.rows = [row({ enabled: false, pause_reason: 'credits', last_status: 'error', last_error: 'boom' })]
      const d = useAgentDeployments()

      d.start('u1')
      await flush()

      expect(d.infoFor('a1')).toMatchObject({ enabled: false, pauseReason: 'credits', lastStatus: 'error', lastError: 'boom' })
    })

    it('leaves never-run deployments with null timestamps', async () => {
      state.rows = [row({ next_run_at: null, last_run_at: null, last_status: null })]
      const d = useAgentDeployments()

      d.start('u1')
      await flush()

      expect(d.infoFor('a1')).toMatchObject({ nextRunAt: null, lastRunAt: null, lastStatus: null })
    })

    it('reports an unknown agent as not deployed', async () => {
      expect(useAgentDeployments().infoFor('nope')).toBeNull()
    })

    // `user_id=eq.undefined` is a 400 from PostgREST, so an unhydrated identity
    // must never reach the wire.
    it('never queries without a user id', async () => {
      const d = useAgentDeployments()
      await d.refresh('')
      d.start('')

      expect(state.filters).toEqual([])
      expect(state.channels).toEqual([])
    })

    it('leaves the state alone when the query fails', async () => {
      state.rows = [row()]
      const d = useAgentDeployments()
      d.start('u1')
      await flush()

      state.error = { message: 'nope' }
      await d.refresh('u1')

      expect(d.infoFor('a1')).not.toBeNull()
      expect(d.loaded.value).toBe(true)
    })
  })

  describe('scoping', () => {
    it('reuses the channel for the same user', async () => {
      const d = useAgentDeployments()
      d.start('u1')
      await flush()
      d.start('u1')
      await flush()

      expect(topics()).toEqual(['agent-deployments:u1'])
    })

    it('rebinds when the account switches', async () => {
      const d = useAgentDeployments()
      d.start('u1')
      await flush()
      d.start('u2')
      await flush()

      expect(topics()).toEqual(['agent-deployments:u1', 'agent-deployments:u2'])
      expect(state.filters.at(-1)).toBe('u2')
    })

    // The response of an in-flight refresh for the PREVIOUS account must not
    // repopulate the panel after the switch.
    it('discards a refresh whose user is no longer the bound one', async () => {
      const d = useAgentDeployments()
      d.start('u1')
      await flush()

      state.rows = [row({ id: 'stale' })]
      await d.refresh('u-other')

      expect(d.infoFor('stale')).toBeNull()
    })

    it('stop clears the fleet and drops the channel', async () => {
      state.rows = [row()]
      const d = useAgentDeployments()
      d.start('u1')
      await flush()
      expect(d.loaded.value).toBe(true)

      d.stop()

      expect(d.deployments.value).toEqual({})
      expect(d.loaded.value).toBe(false)
      expect(state.removed).toBe(1)
    })
  })

  describe('realtime', () => {
    // The row carries the whole deploy snapshot, which can exceed the realtime
    // record cap — so an event is a hint to refetch, never the data itself.
    it('coalesces a burst of events into one refetch', async () => {
      const d = useAgentDeployments()
      d.start('u1')
      await flush()
      const before = state.filters.length

      const handler = channelMock.on.mock.calls[0]?.[2] as ((p: unknown) => void) | undefined
      handler?.({ new: { id: 'a1' } })
      handler?.({ new: { id: 'a1' } })
      handler?.({ new: { id: 'a2' } })

      expect(state.filters).toHaveLength(before)
      await flush(250)
      expect(state.filters).toHaveLength(before + 1)
    })

    it('subscribes to every change on the user’s own rows', async () => {
      useAgentDeployments().start('u1')
      await flush()

      expect(channelMock.on.mock.calls[0]?.[1]).toMatchObject({
        event: '*',
        schema: 'public',
        table: 'agent_deployments',
        filter: 'user_id=eq.u1'
      })
    })
  })

  describe('deploy', () => {
    it('posts the built spec and refreshes', async () => {
      const d = useAgentDeployments()
      d.start('u1')
      await flush()
      const before = state.filters.length

      await d.deploy(makeAgent('a1', 'Aurora', 0, 0))

      expect(fetchMock).toHaveBeenCalledWith('/api/agents/deploy', expect.objectContaining({ method: 'POST' }))
      const body = fetchMock.mock.calls[0]?.[1] as { body: { spec: { agentId: string, name: string } } }
      expect(body.body.spec).toMatchObject({ agentId: 'a1', name: 'Aurora' })
      expect(state.filters.length).toBe(before + 1)
    })

    // The plan limit is the one failure the panel can act on, so it arrives as a
    // typed error carrying the limit rather than a generic 403.
    it('turns a quota 403 into an AgentQuotaError carrying the limit', async () => {
      fetchMock.mockRejectedValueOnce({
        statusCode: 403,
        data: { data: { error: 'agent_quota', limit: 3 } }
      })

      const err = await useAgentDeployments()
        .deploy(makeAgent('a1', 'Aurora', 0, 0))
        .catch((e: unknown) => e)

      expect(err).toBeInstanceOf(AgentQuotaError)
      expect((err as AgentQuotaError).limit).toBe(3)
    })

    it('rethrows any other failure unchanged', async () => {
      const boom = { statusCode: 500, data: { data: { error: 'server' } } }
      fetchMock.mockRejectedValueOnce(boom)

      const err = await useAgentDeployments()
        .deploy(makeAgent('a1', 'Aurora', 0, 0))
        .catch((e: unknown) => e)

      expect(err).toBe(boom)
      expect(err).not.toBeInstanceOf(AgentQuotaError)
    })

    // A 403 that is NOT the quota (e.g. an auth failure) must not be dressed up
    // as an upsell.
    it('leaves a non-quota 403 alone', async () => {
      fetchMock.mockRejectedValueOnce({ statusCode: 403, data: { data: { error: 'forbidden' } } })

      const err = await useAgentDeployments()
        .deploy(makeAgent('a1', 'Aurora', 0, 0))
        .catch((e: unknown) => e)

      expect(err).not.toBeInstanceOf(AgentQuotaError)
    })
  })

  describe('lifecycle operations', () => {
    it.each([
      ['pause', 'pause'],
      ['resume', 'resume'],
      ['undeploy', 'undeploy'],
      ['runNow', 'run-now']
    ] as const)('%s posts its op', async (method, op) => {
      const d = useAgentDeployments()
      await d[method]('a1')

      expect(fetchMock).toHaveBeenCalledWith('/api/agents/deployment', {
        method: 'POST',
        body: { agentId: 'a1', op }
      })
    })

    it('refreshes after an operation so the panel reflects it immediately', async () => {
      const d = useAgentDeployments()
      d.start('u1')
      await flush()
      const before = state.filters.length

      await d.pause('a1')
      expect(state.filters.length).toBe(before + 1)
    })
  })
})
