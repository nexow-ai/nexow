// Mission Control's run history. It deliberately keeps TWO shapes of the same
// data: a bounded slice for the timeline, and exact 24h totals fetched as HEAD
// counts — because a 200-row slice undercounts a fleet that runs every 15
// minutes, and a stat bar that quietly under-reports failures is worse than none.
// Live inserts have to keep both in step.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useBotRuns, type RunRow } from '~/composables/bots/useBotRuns'

interface Query {
  table: string
  head: boolean
  limit?: number
  /** `.eq()` / `.gte()` filters, in order. */
  filters: Array<[string, string]>
}

const state = {
  slice: [] as RunRow[],
  sliceData: true,
  counts: { runs: 0, errors: 0, signals: 0 },
  queries: [] as Query[],
  channels: [] as string[],
  removed: 0
}

const channelMock = {
  on: vi.fn((_e: string, _o: Record<string, unknown>, _cb?: (p: unknown) => void) => channelMock),
  subscribe: vi.fn((cb?: (s: string) => void) => {
    cb?.('SUBSCRIBED')
    return channelMock
  })
}
const inertChannel: { on: () => typeof inertChannel, subscribe: () => typeof inertChannel } = {
  on: () => inertChannel,
  subscribe: () => inertChannel
}

/** Which counter a HEAD query is asking for, from the filters it carries. */
function countFor(q: Query): number {
  if (q.table === 'bot_signals') return state.counts.signals
  return q.filters.some(([col]) => col === 'status') ? state.counts.errors : state.counts.runs
}

const client = {
  from: vi.fn((table: string) => {
    const q: Query = { table, head: false, filters: [] }
    const settle = () => Promise.resolve(
      q.head
        ? { data: null, count: countFor(q), error: null }
        : { data: state.sliceData ? state.slice : null, error: state.sliceData ? null : { message: 'nope' } }
    )
    const chain = {
      select: (_cols: string, opts?: { head?: boolean }) => {
        q.head = !!opts?.head
        if (table === 'bot_runs' || table === 'bot_signals') state.queries.push(q)
        return chain
      },
      order: () => chain,
      limit: (n: number) => {
        q.limit = n
        return settle()
      },
      eq: (col: string, v: string) => {
        q.filters.push([col, v])
        return chain
      },
      gte: (col: string, v: string) => {
        q.filters.push([col, v])
        return settle()
      }
    }
    return chain
  }),
  channel: vi.fn((topic: string) => {
    if (!topic.startsWith('bot-runs:')) return inertChannel
    state.channels.push(topic)
    return channelMock
  }),
  removeChannel: vi.fn((ch: unknown) => { if (ch === channelMock) state.removed++ })
}

const user = ref<{ sub: string } | null>({ sub: 'u1' })

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useSupabaseUser', () => () => user)
// Signed OUT for the auth-lifecycle plugins, so nothing but these cases drives
// start()/stop() against the mock above.
mockNuxtImport('useAuth', () => () => ({ userId: ref(''), isAuthenticated: ref(false) }))

const flush = (ms = 0) => new Promise(r => setTimeout(r, ms))
const topics = () => state.channels.map(t => t.replace(/:\d+$/, ''))

function run(over: Partial<RunRow> = {}): RunRow {
  return {
    id: 'r1',
    bot_id: 'bot-1',
    user_id: 'u1',
    status: 'ok',
    started_at: '2026-08-01T10:00:00.000Z',
    finished_at: '2026-08-01T10:00:01.000Z',
    duration_ms: 1000,
    logs: [],
    error: null,
    ...over
  } as RunRow
}

describe('useBotRuns', () => {
  beforeEach(() => {
    const r = useBotRuns()
    r.stop()
    r.runs.value = []
    r.counts.value = { runs24h: 0, errorRuns24h: 0, signals24h: 0 }
    r.loaded.value = false
    state.slice = []
    state.sliceData = true
    state.counts = { runs: 0, errors: 0, signals: 0 }
    state.queries = []
    state.channels = []
    state.removed = 0
    user.value = { sub: 'u1' }
    vi.clearAllMocks()
  })

  describe('load', () => {
    it('fetches a bounded slice plus exact 24h counts', async () => {
      state.slice = [run()]
      state.counts = { runs: 412, errors: 7, signals: 33 }
      const r = useBotRuns()

      await r.load()

      expect(r.runs.value).toHaveLength(1)
      expect(r.counts.value).toEqual({ runs24h: 412, errorRuns24h: 7, signals24h: 33 })
      expect(r.loaded.value).toBe(true)
    })

    // The slice would undercount a busy fleet, so the totals must come from HEAD
    // count queries, not from `runs.length`.
    it('counts with head queries rather than from the slice', async () => {
      state.slice = [run({ id: 'a' }), run({ id: 'b' })]
      state.counts = { runs: 999, errors: 5, signals: 1 }

      await useBotRuns().load()

      const heads = state.queries.filter(q => q.head)
      expect(heads).toHaveLength(3)
      expect(useBotRuns().counts.value.runs24h).toBe(999)
    })

    it('caps the hydrated slice at 200 rows', async () => {
      await useBotRuns().load()
      expect(state.queries.find(q => !q.head)?.limit).toBe(200)
    })

    // Every count is windowed on the last 24h — an all-time total in a "today"
    // stat bar is just a wrong number.
    it('windows every count on the last 24 hours', async () => {
      const DAY = 24 * 60 * 60 * 1000
      const before = Date.now()
      await useBotRuns().load()
      const after = Date.now()

      for (const q of state.queries.filter(q => q.head)) {
        const since = q.filters.find(([col]) => col === 'started_at' || col === 'created_at')
        expect(since).toBeTruthy()
        // The cutoff is a day before some instant DURING load(), so it has to
        // land in [before, after] shifted back a day — bracketing both ends
        // rather than one keeps it exact under a slow, loaded suite.
        const ms = Date.parse(since![1])
        expect(ms).toBeGreaterThanOrEqual(before - DAY)
        expect(ms).toBeLessThanOrEqual(after - DAY)
      }
    })

    it('scopes the error count to failed runs', async () => {
      await useBotRuns().load()
      const errQuery = state.queries.find(q => q.filters.some(([col]) => col === 'status'))
      expect(errQuery?.filters).toContainEqual(['status', 'error'])
    })

    // The realtime bridge can deliver a row the reload also returns.
    it('drops duplicate ids from the loaded slice', async () => {
      state.slice = [run({ id: 'dup' }), run({ id: 'dup', status: 'error' }), run({ id: 'other' })]

      await useBotRuns().load()

      expect(useBotRuns().runs.value.map(x => x.id)).toEqual(['dup', 'other'])
    })

    it('leaves the slice alone when the query fails, but still settles the counts', async () => {
      const r = useBotRuns()
      r.runs.value = [run({ id: 'kept' })]
      state.sliceData = false
      state.counts = { runs: 3, errors: 1, signals: 0 }

      await r.load()

      expect(r.runs.value.map(x => x.id)).toEqual(['kept'])
      expect(r.counts.value.runs24h).toBe(3)
      expect(r.loaded.value).toBe(true)
    })

    it('empties everything when signed out, without querying', async () => {
      const r = useBotRuns()
      r.runs.value = [run()]
      r.counts.value = { runs24h: 5, errorRuns24h: 2, signals24h: 1 }
      user.value = null

      await r.load()

      expect(r.runs.value).toEqual([])
      expect(r.counts.value).toEqual({ runs24h: 0, errorRuns24h: 0, signals24h: 0 })
      expect(state.queries).toEqual([])
      expect(r.loaded.value).toBe(true)
    })
  })

  describe('live runs', () => {
    // The timeline and the stat bar are the same data seen two ways; an arrival
    // that updates only one of them makes them disagree on screen.
    it('prepends the run and bumps the 24h totals', () => {
      const r = useBotRuns()
      r.counts.value = { runs24h: 10, errorRuns24h: 2, signals24h: 4 }

      r.add(run({ id: 'new' }))

      expect(r.runs.value[0]!.id).toBe('new')
      expect(r.counts.value).toEqual({ runs24h: 11, errorRuns24h: 2, signals24h: 4 })
    })

    it('bumps the failure count only for a failed run', () => {
      const r = useBotRuns()
      r.add(run({ id: 'bad', status: 'error' }))
      expect(r.counts.value).toMatchObject({ runs24h: 1, errorRuns24h: 1 })
    })

    // An optimistic runNow and the realtime INSERT are the same execution — it
    // must not be counted twice.
    it('ignores a run it already has', () => {
      const r = useBotRuns()
      r.add(run({ id: 'r1' }))
      r.add(run({ id: 'r1' }))

      expect(r.runs.value).toHaveLength(1)
      expect(r.counts.value.runs24h).toBe(1)
    })

    it('caps the in-memory buffer at 500', () => {
      const r = useBotRuns()
      r.runs.value = Array.from({ length: 500 }, (_, i) => run({ id: `r${i}` }))

      r.add(run({ id: 'newest' }))

      expect(r.runs.value).toHaveLength(500)
      expect(r.runs.value[0]!.id).toBe('newest')
      expect(r.runs.value.some(x => x.id === 'r499')).toBe(false)
    })
  })

  describe('realtime', () => {
    // Lazily started: someone who never opens the cockpit never opens a socket.
    it('subscribes to inserts on the user’s own runs', () => {
      useBotRuns().start('u1')

      expect(topics()).toEqual(['bot-runs:u1'])
      expect(channelMock.on.mock.calls[0]?.[1]).toMatchObject({
        event: 'INSERT',
        schema: 'public',
        table: 'bot_runs',
        filter: 'user_id=eq.u1'
      })
    })

    it('routes an inserted row straight into the list', () => {
      const r = useBotRuns()
      r.start('u1')

      const handler = channelMock.on.mock.calls[0]?.[2] as ((p: unknown) => void) | undefined
      handler?.({ new: run({ id: 'live' }) })

      expect(r.runs.value[0]!.id).toBe('live')
    })

    it('reuses the channel for the same user', () => {
      const r = useBotRuns()
      r.start('u1')
      r.start('u1')
      expect(topics()).toEqual(['bot-runs:u1'])
    })

    // An account switch goes A → B without passing through null; a channel left
    // filtered on A delivers nothing and the cockpit looks idle.
    it('rebinds when the account switches', () => {
      const r = useBotRuns()
      r.start('u1')
      r.start('u2')

      expect(topics()).toEqual(['bot-runs:u1', 'bot-runs:u2'])
      expect(state.removed).toBe(1)
    })

    // Runs only ever arrive as INSERTs, so a dropped socket loses them outright.
    it('re-reads the window when the channel rejoins', async () => {
      const r = useBotRuns()
      r.start('u1')
      await flush()
      expect(state.queries.length).toBeGreaterThan(0)
    })

    it('stop drops the channel but keeps what was already loaded', async () => {
      const r = useBotRuns()
      state.slice = [run()]
      await r.load()
      r.start('u1')

      r.stop()

      expect(state.removed).toBe(1)
      // Tearing down the socket is not the same as clearing the cockpit.
      expect(r.runs.value).toHaveLength(1)
    })
  })

  it('shares one store between the bridge and the cockpit', () => {
    useBotRuns().add(run({ id: 'shared' }))
    expect(useBotRuns().runs.value.some(x => x.id === 'shared')).toBe(true)
  })
})
