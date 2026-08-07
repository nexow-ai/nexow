// The Runs timeline. It is scoped to ONE agent at a time, which is where all the
// bugs live: the subscription is per-USER (one socket for the whole fleet) while
// the list is per-AGENT, so every arrival has to be re-checked against the agent
// the panel is actually showing — and a query that was in flight when the
// selection changed must be thrown away rather than painted over the new agent.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useAgentRuns } from '~/composables/agents/useAgentRuns'

interface RunRow {
  id: string
  agent_id: string
  kind: string | null
  status: string | null
  started_at: string
  duration_ms: number | null
  model: string | null
  summary: string | null
  events: unknown
  usage: unknown
  error: string | null
}

const state = {
  rows: [] as RunRow[],
  error: null as { message: string } | null,
  /** The agent_id each query filtered on, in order. */
  queries: [] as string[],
  limits: [] as number[],
  channels: [] as string[],
  removed: 0,
  /** Resolves the pending query — set when `deferred` is on. */
  release: null as (() => void) | null,
  deferred: false
}

const channelMock = {
  on: vi.fn((_event: string, _opts: Record<string, unknown>, _cb?: (p: unknown) => void) => channelMock),
  subscribe: vi.fn((cb?: (status: string) => void) => {
    cb?.('SUBSCRIBED')
    return channelMock
  })
}

/** What every OTHER subscriber in the booted app gets, so its bindings never
 *  land in `channelMock.on`'s call log. */
const inertChannel: { on: () => typeof inertChannel, subscribe: () => typeof inertChannel } = {
  on: () => inertChannel,
  subscribe: () => inertChannel
}

// Signed in, this file's app boots the auth-lifecycle plugins too, and they share
// this one client. Everything below therefore records only what touched
// `agent_runs` / `agent-runs:*` — otherwise the assertions would be counting a
// plugin's traffic.
const client = {
  from: vi.fn((table: string) => {
    const mine = table === 'agent_runs'
    const chain = {
      select: () => chain,
      eq: (_col: string, value: string) => {
        if (mine) state.queries.push(value)
        return chain
      },
      order: () => chain,
      limit: (n: number) => {
        if (mine) state.limits.push(n)
        const result = { data: state.error ? null : state.rows, error: state.error }
        if (!state.deferred || !mine) return Promise.resolve(result)
        return new Promise((resolve) => {
          state.release = () => resolve(result)
        })
      }
    }
    return chain
  }),
  channel: vi.fn((topic: string) => {
    if (!topic.startsWith('agent-runs:')) return inertChannel
    state.channels.push(topic)
    return channelMock
  }),
  removeChannel: vi.fn((ch: unknown) => { if (ch === channelMock) state.removed++ })
}

const auth = { userId: ref<string | null>('u1'), isAuthenticated: ref(true) }

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useSupabaseUser', () => () => ref({ sub: 'u1' }))
mockNuxtImport('useAuth', () => () => auth)

function row(over: Partial<RunRow> = {}): RunRow {
  return {
    id: 'r1',
    agent_id: 'a1',
    kind: 'scheduled',
    status: 'ok',
    started_at: '2026-08-01T10:00:00.000Z',
    duration_ms: 1200,
    model: 'claude-sonnet-5',
    summary: 'Checked the desk',
    events: [{ type: 'text', text: 'hi' }],
    usage: { inputTokens: 10, outputTokens: 20 },
    error: null,
    ...over
  }
}

const flush = (ms = 0) => new Promise(r => setTimeout(r, ms))

/** Channel topics without startLiveChannel's per-join `:<n>` uniqueness suffix. */
const topics = () => state.channels.map(t => t.replace(/:\d+$/, ''))

describe('useAgentRuns', () => {
  beforeEach(() => {
    useAgentRuns().stop()
    state.rows = []
    state.error = null
    state.queries = []
    state.limits = []
    state.channels = []
    state.removed = 0
    state.deferred = false
    state.release = null
    auth.userId.value = 'u1'
    vi.clearAllMocks()
  })

  describe('watching an agent', () => {
    it('loads that agent’s runs and maps every field', async () => {
      state.rows = [row()]
      const r = useAgentRuns()

      await r.watchAgent('a1')

      expect(state.queries).toEqual(['a1'])
      expect(r.runs.value).toEqual([{
        id: 'r1',
        agentId: 'a1',
        kind: 'scheduled',
        status: 'ok',
        startedAt: Date.parse('2026-08-01T10:00:00.000Z'),
        durationMs: 1200,
        model: 'claude-sonnet-5',
        summary: 'Checked the desk',
        events: [{ type: 'text', text: 'hi' }],
        usage: { inputTokens: 10, outputTokens: 20 },
        error: null
      }])
    })

    it('caps the page so a long-lived agent cannot flood the panel', async () => {
      await useAgentRuns().watchAgent('a1')
      expect(state.limits).toEqual([50])
    })

    // A half-written row (kind/status/summary null, events not an array) still has
    // to render — the timeline is the only place an operator sees a failed run.
    it('fills in defaults for a partial row', async () => {
      state.rows = [row({ kind: null, status: null, summary: null, events: null, usage: null, error: 'boom', duration_ms: null, model: null })]

      await useAgentRuns().watchAgent('a1')

      expect(useAgentRuns().runs.value[0]).toMatchObject({
        kind: 'scheduled',
        status: 'ok',
        summary: '',
        events: [],
        usage: null,
        error: 'boom',
        durationMs: null,
        model: null
      })
    })

    it('flips loading around the fetch', async () => {
      state.deferred = true
      const r = useAgentRuns()

      const pending = r.watchAgent('a1')
      await flush()
      expect(r.loading.value).toBe(true)

      state.release!()
      await pending
      expect(r.loading.value).toBe(false)
    })

    it('clears the list when the selection changes, before the new one lands', async () => {
      state.rows = [row()]
      const r = useAgentRuns()
      await r.watchAgent('a1')
      expect(r.runs.value).toHaveLength(1)

      state.deferred = true
      void r.watchAgent('a2')
      await flush()
      expect(r.runs.value).toEqual([])

      state.release!()
    })

    it('re-reads without clearing when the same agent is re-watched', async () => {
      state.rows = [row()]
      const r = useAgentRuns()
      await r.watchAgent('a1')
      await r.watchAgent('a1')

      expect(state.queries).toEqual(['a1', 'a1'])
      expect(r.runs.value).toHaveLength(1)
    })

    // Signed out there are no server runs at all — the Test tab keeps its
    // transcripts in memory — so the timeline must show empty, not the previous
    // account's history.
    it('shows nothing and never queries while signed out', async () => {
      state.rows = [row()]
      const r = useAgentRuns()
      await r.watchAgent('a1')
      expect(r.runs.value).toHaveLength(1)

      auth.userId.value = null
      await r.watchAgent('a2')

      expect(r.runs.value).toEqual([])
      expect(state.queries).toEqual(['a1'])
    })

    it('refresh alone does nothing until an agent is selected', async () => {
      await useAgentRuns().refresh()
      expect(state.queries).toEqual([])
    })

    it('leaves the list alone when the query fails', async () => {
      state.rows = [row()]
      const r = useAgentRuns()
      await r.watchAgent('a1')

      state.error = { message: 'nope' }
      await r.refresh()

      expect(r.runs.value).toHaveLength(1)
    })

    // The response for the PREVIOUS agent must not be painted over the new one.
    it('discards a response that lands after the selection moved on', async () => {
      const r = useAgentRuns()
      await r.watchAgent('a1')

      // A read for a1 that is still in flight when the panel switches to a2.
      state.deferred = true
      state.rows = [row({ id: 'stale', agent_id: 'a1' })]
      const inFlight = r.refresh()
      await flush()

      state.deferred = false
      state.rows = []
      await r.watchAgent('a2')

      state.release!()
      await inFlight
      expect(r.runs.value.some(x => x.id === 'stale')).toBe(false)
    })
  })

  describe('realtime', () => {
    it('subscribes once per user, to inserts on that user’s rows', async () => {
      const r = useAgentRuns()
      await r.watchAgent('a1')
      await r.watchAgent('a2')

      expect(topics()).toEqual(['agent-runs:u1'])
      expect(channelMock.on.mock.calls[0]?.[1]).toMatchObject({
        event: 'INSERT',
        schema: 'public',
        table: 'agent_runs',
        filter: 'user_id=eq.u1'
      })
    })

    // The socket carries the whole fleet's runs; only the agent on screen counts.
    it('refetches for the watched agent and ignores the rest of the fleet', async () => {
      const r = useAgentRuns()
      await r.watchAgent('a1')
      // Let the channel's join-time resync land before counting.
      await flush(250)
      const before = state.queries.length
      const handler = channelMock.on.mock.calls[0]?.[2] as ((p: unknown) => void) | undefined

      handler?.({ new: { agent_id: 'other' } })
      await flush(250)
      expect(state.queries).toHaveLength(before)

      handler?.({ new: { agent_id: 'a1' } })
      await flush(250)
      expect(state.queries).toHaveLength(before + 1)
    })

    // A run row carries a capped events payload that can still exceed the
    // realtime record cap, so an insert is a hint to refetch, never the data.
    it('coalesces a burst of inserts into one refetch', async () => {
      const r = useAgentRuns()
      await r.watchAgent('a1')
      await flush(250)
      const before = state.queries.length
      const handler = channelMock.on.mock.calls[0]?.[2] as ((p: unknown) => void) | undefined

      handler?.({ new: { agent_id: 'a1' } })
      handler?.({ new: { agent_id: 'a1' } })
      handler?.({ new: { agent_id: 'a1' } })

      expect(state.queries).toHaveLength(before)
      await flush(250)
      expect(state.queries).toHaveLength(before + 1)
    })

    it('rebinds the channel when the account switches', async () => {
      const r = useAgentRuns()
      await r.watchAgent('a1')

      auth.userId.value = 'u2'
      await r.watchAgent('a1')

      expect(topics()).toEqual(['agent-runs:u1', 'agent-runs:u2'])
      expect(state.removed).toBe(1)
    })

    it('stop drops the channel, the list and the selection', async () => {
      state.rows = [row()]
      const r = useAgentRuns()
      await r.watchAgent('a1')

      r.stop()

      expect(r.runs.value).toEqual([])
      expect(state.removed).toBe(1)

      // With no selection left, a stray refresh is inert.
      await r.refresh()
      expect(state.queries).toEqual(['a1'])
    })

    // A pending coalesce timer must not fire a query after teardown.
    it('cancels a scheduled refetch on stop', async () => {
      const r = useAgentRuns()
      await r.watchAgent('a1')
      const handler = channelMock.on.mock.calls[0]?.[2] as ((p: unknown) => void) | undefined
      const before = state.queries.length

      handler?.({ new: { agent_id: 'a1' } })
      r.stop()
      await flush(250)

      expect(state.queries).toHaveLength(before)
    })
  })
})
