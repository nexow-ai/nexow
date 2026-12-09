// useWidgetBuildJobs: the auth-hydration guard (an empty userId must never reach
// PostgREST — `user_id=eq.undefined` 400s) and the active-builds mirror.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import {
  markWidgetTurnSettled,
  useWidgetBuildFailures,
  useWidgetBuildJobs
} from '~/composables/widgets/useWidgetBuildJobs'

const state = {
  rows: [] as unknown[],
  /** Rows for the second query refresh() runs: recently-failed jobs, whose `error`
   *  text is what lets the chat card say why a build stopped. */
  failed: [] as unknown[],
  error: null as { message: string } | null,
  queries: [] as Array<{ table: string, filters: Record<string, unknown> }>
}

function reset() {
  state.rows = []
  state.failed = []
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
      gte: (col: string, val: unknown) => {
        q.filters[`${col}.gte`] = val
        return chain
      },
      // The two queries refresh() runs are told apart by how they END: the active
      // set by `.in(status)` (awaited right there), the recent failures by
      // `.order(updated_at)` — which also filters on `.in(status)` on the way, so `in`
      // is both awaitable and chainable.
      in: (col: string, val: unknown) => {
        q.filters[col] = val
        return Object.assign(Promise.resolve({ data: state.rows, error: state.error }), { gte: chain.gte, order: chain.order })
      },
      order: () => Promise.resolve({ data: state.failed, error: null })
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

/** A job row the server touched just now. Fixtures MUST be fresh: the mirror drops
 *  rows nothing has touched for STALE_BUILD_MS, because a job stuck 'running' locks
 *  the widget's composer and would otherwise do so forever. */
const fresh = () => new Date().toISOString()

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
      { id: 'job-1', widget_id: 'w-1', status: 'running', phase: 'writing', updated_at: fresh() }
    ]
    const { start, builds } = useWidgetBuildJobs()
    start('user-1')
    await flush()
    expect(client.from).toHaveBeenCalledWith('widget_build_jobs')
    expect(state.queries[0]?.filters).toMatchObject({ user_id: 'user-1' })
    expect(client.channel).toHaveBeenCalledWith(expect.stringMatching(/^widget-builds:user-1:/))
    expect(builds.value['w-1']).toMatchObject({ jobId: 'job-1', status: 'running', phase: 'writing' })
  })

  // A build running after the tab closed (or on another device) must still SHOW its
  // work: the runner checkpoints the timeline into `progress`, and the mirror carries it.
  it('mirrors the job’s checkpointed progress and creation time, dropping malformed rows', async () => {
    const events = [{ id: 'e1', type: 'tool', name: 'probe_url', status: 'done' }, { nope: true }, 'junk']
    state.rows = [
      { id: 'job-1', widget_id: 'w-1', status: 'running', phase: 'writing', updated_at: fresh(), created_at: '2026-10-19T10:00:00.000Z', progress: { events, at: 1234 } },
      { id: 'job-2', widget_id: 'w-2', status: 'queued', phase: null, updated_at: fresh(), progress: 'not an object' }
    ]
    const { start, builds } = useWidgetBuildJobs()
    start('user-1')
    await flush()
    expect(builds.value['w-1']).toMatchObject({ createdAt: Date.parse('2026-10-19T10:00:00.000Z'), progressAt: 1234 })
    expect(builds.value['w-1']?.events).toEqual([{ id: 'e1', type: 'tool', name: 'probe_url', status: 'done' }])
    expect(builds.value['w-2']?.events).toBeUndefined()
  })

  it('holds realtime refetches to one per second while a build is active', async () => {
    vi.useFakeTimers()
    try {
      state.rows = [{ id: 'job-1', widget_id: 'w-1', status: 'running', phase: null, updated_at: fresh() }]
      const { start } = useWidgetBuildJobs()
      start('user-1')
      await vi.advanceTimersByTimeAsync(0)
      const initial = client.from.mock.calls.length
      // The channel handler is what every postgres_changes event calls.
      const handler = channelMock.on.mock.calls[0]?.[2] as () => void
      handler(); handler(); handler()
      await vi.advanceTimersByTimeAsync(300)
      expect(client.from.mock.calls.length).toBe(initial)
      await vi.advanceTimersByTimeAsync(800)
      // One refresh = the two queries (active set + recent failures).
      expect(client.from.mock.calls.length).toBe(initial + 2)
    } finally {
      vi.useRealTimers()
    }
  })

  // The row knows WHY a build stopped; nothing read it, so every terminal outcome
  // reached the user as "the page probably closed mid-run" — wrong, and wrong in the
  // direction that sends them to check their connection instead of asking for less.
  it('mirrors a recent build failure reason so the chat card can explain itself', async () => {
    state.failed = [
      { widget_id: 'w-1', error: 'did not finish inside the time limit', turn_id: 't-1', updated_at: fresh() }
    ]
    const { start, failures } = useWidgetBuildJobs()
    start('user-1')
    await flush()
    expect(failures.value['w-1']).toMatchObject({
      reason: 'did not finish inside the time limit'
    })
    expect(useWidgetBuildFailures().value['w-1']).toBeDefined()
  })

  // Seen in production: a build stopped after a quarter of an hour of 402s from the AI
  // account told the user "the page probably closed" — the row was 'cancelled', with its
  // reason only on the checkpoint, and the failure read only looked at 'error' rows.
  it('explains a cancelled build from its checkpoint, and a provider failure as one', async () => {
    state.failed = [
      { widget_id: 'w-1', error: null, failure: '402 {"type":"error","error":{"type":"billing_error","message":"This request\'s maximum cost exceeds your available credits."}}', turn_id: 't-1', updated_at: fresh() },
      { widget_id: 'w-2', error: null, failure: 'build failed: boom', turn_id: 't-2', updated_at: fresh() },
      { widget_id: 'w-3', error: null, failure: null, turn_id: 't-3', updated_at: fresh() }
    ]
    const { start, failures } = useWidgetBuildJobs()
    start('user-1')
    await flush()
    expect(state.queries[1]?.filters.status).toEqual(['error', 'cancelled'])
    expect(failures.value['w-1']).toMatchObject({ aiUnavailable: true, reason: '' })
    expect(failures.value['w-2']).toMatchObject({ reason: 'build failed: boom' })
    expect(failures.value['w-3']).toBeUndefined()
  })

  it('does not mirror a failure for a turn this device already settled', async () => {
    markWidgetTurnSettled('t-done')
    state.failed = [
      { widget_id: 'w-1', error: 'stale rescue of a turn we already committed', turn_id: 't-done', updated_at: fresh() }
    ]
    const { start, failures } = useWidgetBuildJobs()
    start('user-1')
    await flush()
    expect(failures.value['w-1']).toBeUndefined()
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
      { id: 'job-1', widget_id: 'w-1', status: 'queued', phase: null, updated_at: fresh() }
    ]
    const { start, stop, builds } = useWidgetBuildJobs()
    start('user-1')
    await flush()
    expect(Object.keys(builds.value)).toHaveLength(1)
    stop()
    expect(client.removeChannel).toHaveBeenCalled()
    expect(builds.value).toEqual({})
  })

  // A mirrored job LOCKS the widget: send() no-ops while one is present. Nothing but a
  // server-side write ever clears the row, so a sweep that stops claiming (the
  // PostgREST `.or()`-on-UPDATE incident did exactly that) used to strand the build
  // 'running' forever — the panel showed "building in the background" and the user
  // could never type into their own widget again.
  it('ignores a job nothing has touched in a very long time, so the widget unlocks', async () => {
    state.rows = [
      { id: 'job-1', widget_id: 'w-1', status: 'running', phase: 'writing', updated_at: '2026-07-01T00:00:00Z' }
    ]
    const { start, builds } = useWidgetBuildJobs()
    start('user-1')
    await flush()
    expect(builds.value['w-1']).toBeUndefined()
  })

  it('still trusts a job touched recently — the cutoff must not cancel live builds', async () => {
    state.rows = [
      { id: 'job-1', widget_id: 'w-1', status: 'running', phase: 'writing', updated_at: new Date(Date.now() - 60_000).toISOString() },
      { id: 'job-2', widget_id: 'w-2', status: 'queued', phase: null, updated_at: fresh() }
    ]
    const { start, builds } = useWidgetBuildJobs()
    start('user-1')
    await flush()
    expect(Object.keys(builds.value).sort()).toEqual(['w-1', 'w-2'])
  })

  // …and the cutoff has to be enforced by the CLOCK, not by the next realtime event.
  // It lived only inside refresh(), which runs on a postgres_changes event, a
  // (re)subscribe or a device wake — and a job stranded 'running' stops producing events
  // by definition, so the one guard against a permanent lockout could only fire if the
  // thing it guards against had not happened.
  it('releases a stranded job on time, with nothing arriving to prompt it', async () => {
    vi.useFakeTimers()
    try {
      state.rows = [
        { id: 'job-1', widget_id: 'w-1', status: 'running', phase: 'writing', updated_at: new Date().toISOString() }
      ]
      const { start, builds } = useWidgetBuildJobs()
      start('user-1')
      await vi.advanceTimersByTimeAsync(0)
      expect(builds.value['w-1']).toMatchObject({ jobId: 'job-1' })

      // No event, no resubscribe, no wake — the row is never touched again.
      await vi.advanceTimersByTimeAsync(15 * 60_000 + 2_000)
      expect(builds.value['w-1']).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  // The window every successful build passed through: the route leaves the row 'running'
  // until the client acks (so 'done' means "someone durably has this"), and "a job is
  // mirrored while nothing is streaming" is exactly the background-build state that
  // disables the composer. The client knows which turn it finished, so that turn's row
  // stops counting — including when it is being re-run, which is idempotent server-side.
  it('ignores a job whose turn this device already finished', async () => {
    markWidgetTurnSettled('turn-abc')
    state.rows = [
      { id: 'job-1', widget_id: 'w-1', status: 'running', phase: 'writing', turn_id: 'turn-abc', updated_at: fresh() }
    ]
    const { start, builds } = useWidgetBuildJobs()
    start('user-1')
    await flush()
    expect(builds.value['w-1']).toBeUndefined()
  })

  it('still mirrors an unrelated turn on the same widget', async () => {
    markWidgetTurnSettled('turn-abc')
    state.rows = [
      { id: 'job-2', widget_id: 'w-1', status: 'running', phase: 'thinking', turn_id: 'turn-xyz', updated_at: fresh() }
    ]
    const { start, builds } = useWidgetBuildJobs()
    start('user-1')
    await flush()
    expect(builds.value['w-1']).toMatchObject({ jobId: 'job-2' })
  })

  it('keeps a row whose timestamp is unparseable rather than silently dropping the build', async () => {
    // Erring the other way would cancel the lock on a build that IS running, letting
    // the user start (and pay for) a second turn beside it.
    state.rows = [
      { id: 'job-1', widget_id: 'w-1', status: 'running', phase: null, updated_at: 'not a date' }
    ]
    const { start, builds } = useWidgetBuildJobs()
    start('user-1')
    await flush()
    expect(builds.value['w-1']).toMatchObject({ jobId: 'job-1' })
  })
})

// A long build hands over between slices; the tab looking at it claims the next slice and
// streams it LIVE (/api/widgets/jobs/:id/continue) instead of waiting for the sweep — which
// in dev never runs at all.
describe('useWidgetBuildJobs — driving a continued build', () => {
  const ACT = '\x1e'
  const rec = (ev: object) => ACT + JSON.stringify(ev) + '\n'
  const body = (chunks: string[]) => {
    let i = 0
    const enc = new TextEncoder()
    return { getReader: () => ({ read: async () => (i < chunks.length ? { value: enc.encode(chunks[i++]!), done: false } : { value: undefined, done: true }) }) }
  }

  beforeEach(() => {
    useWidgetBuildJobs().stop()
    reset()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  })

  it('claims a queued build, paints its slice live, and keeps going while it continues', async () => {
    const posts: string[] = []
    const replies = [
      // Slice 2: the server's starting rows, an agent at work, then a hand-over.
      [
        rec({ t: 'snapshot', events: [{ id: 'old', type: 'text', text: 'Splitting the work.', done: true }] }),
        rec({ t: 'agent', id: 'tuA', state: 'working', role: 'build', files: ['lib/a.js'] }),
        rec({ t: 'agent-log', id: 'tuA', kind: 'text', d: 'writing a.js' }),
        rec({ t: 'continue', jobId: 'job-1', slice: 3 })
      ],
      // Slice 3: finishes and persists server-side.
      ['Wired.', rec({ t: 'persisted', versionId: 'v1' }), rec({ t: 'done' })]
    ]
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      posts.push(url)
      return { ok: true, status: 200, body: body(replies.shift() ?? []) }
    }))
    state.rows = [{ id: 'job-1', widget_id: 'w-1', status: 'queued', phase: 'continuing', updated_at: fresh() }]
    const { start, live } = useWidgetBuildJobs()
    start('user-1')
    for (let i = 0; i < 20 && posts.length < 2; i++) await flush()
    for (let i = 0; i < 5; i++) await flush()

    expect(posts).toEqual(['/api/widgets/jobs/job-1/continue', '/api/widgets/jobs/job-1/continue'])
    const rows = live.value['w-1'] ?? []
    expect(rows.map((r) => r.type)).toEqual(['text', 'agent', 'text', 'text'])
    expect(rows[1]).toMatchObject({ role: 'build', files: ['lib/a.js'] })
    expect(rows[2]).toMatchObject({ agent: 'tuA', text: 'writing a.js' })
    expect(rows[3]).toMatchObject({ text: 'Wired.' })
  })

  it('backs off when another worker holds the slice, and never claims a running build', async () => {
    const fetchMock = vi.fn(async (_url: string) => ({ ok: false, status: 409, body: null }))
    vi.stubGlobal('fetch', fetchMock)
    state.rows = [
      { id: 'job-1', widget_id: 'w-1', status: 'queued', phase: 'continuing', updated_at: fresh() },
      { id: 'job-2', widget_id: 'w-2', status: 'running', phase: 'writing', updated_at: fresh() }
    ]
    const { start, live } = useWidgetBuildJobs()
    start('user-1')
    for (let i = 0; i < 10; i++) await flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/widgets/jobs/job-1/continue')
    expect(live.value['w-1']).toBeUndefined()
  })
})

describe('useWidgetBuildJobs — parked builds', () => {
  beforeEach(() => {
    useWidgetBuildJobs().stop()
    reset()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  })

  // A hand-over is PARKED: 'running' on a far-future lease (old sweep code never takes it),
  // untouched until someone claims it. Quiet by design — never "stale" — and it is due.
  it('drives a parked row and keeps it mirrored however long it has been quiet', async () => {
    const fetchMock = vi.fn(async (_url: string) => ({ ok: false, status: 409, body: null }))
    vi.stubGlobal('fetch', fetchMock)
    const longAgo = new Date(Date.now() - 6 * 60 * 60_000).toISOString()
    state.rows = [
      { id: 'job-p', widget_id: 'w-p', status: 'running', phase: 'continuing', updated_at: longAgo },
      { id: 'job-s', widget_id: 'w-s', status: 'running', phase: 'writing', updated_at: longAgo }
    ]
    const { start, builds } = useWidgetBuildJobs()
    start('user-1')
    for (let i = 0; i < 10; i++) await flush()
    expect(builds.value['w-p']).toMatchObject({ jobId: 'job-p', phase: 'continuing' })
    // A really running row nothing touched for hours IS stale — it would lock the composer forever.
    expect(builds.value['w-s']).toBeUndefined()
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/widgets/jobs/job-p/continue'])
  })
})

describe('useWidgetBuildJobs — a hidden tab keeps the build going', () => {
  beforeEach(() => {
    useWidgetBuildJobs().stop()
    reset()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  })
  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  })

  // The "it hangs" build: the user was on another tab when a slice handed over, and only a
  // visible tab used to claim the next one — so it sat waiting for the sweep (in dev, forever).
  it('claims the next slice of a parked build while the tab is hidden', async () => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    const fetchMock = vi.fn(async (_url: string) => ({ ok: false, status: 409, body: null }))
    vi.stubGlobal('fetch', fetchMock)
    state.rows = [{ id: 'job-h', widget_id: 'w-h', status: 'running', phase: 'continuing', updated_at: fresh() }]
    const { start } = useWidgetBuildJobs()
    start('user-1')
    for (let i = 0; i < 10; i++) await flush()
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/widgets/jobs/job-h/continue'])
  })

  it('re-checks waiting builds the moment the tab is shown again', async () => {
    const fetchMock = vi.fn(async (_url: string) => ({ ok: false, status: 409, body: null }))
    vi.stubGlobal('fetch', fetchMock)
    const { builds, start } = useWidgetBuildJobs()
    start('user-1')
    for (let i = 0; i < 5; i++) await flush()
    expect(fetchMock).not.toHaveBeenCalled()
    builds.value = { 'w-v': { jobId: 'job-v', status: 'running', phase: 'continuing', updatedAt: Date.now() } }
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    for (let i = 0; i < 5; i++) await flush()
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/widgets/jobs/job-v/continue'])
  })
})

// Retry on a failed / stopped build CONTINUES it: the server parks the job from its saved
// checkpoint, and this tab mirrors it at once — painted with the saved rows — and drives it.
describe('useWidgetBuildJobs — resume (Retry continues the saved work)', () => {
  beforeEach(() => {
    useWidgetBuildJobs().stop()
    reset()
    vi.clearAllMocks()
    vi.unstubAllGlobals()
  })

  it('mirrors the resumed job with its saved timeline and claims its next slice', async () => {
    const saved = [{ id: 'e1', type: 'error', message: 'Overloaded' }]
    const posts: { url: string; body?: string }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body })
      if (url === '/api/widgets/jobs/resume') {
        return { ok: true, status: 200, json: async () => ({ status: 'resumed', jobId: 'job-r', events: saved, createdAt: 123 }) }
      }
      return { ok: false, status: 409, body: null }
    }))
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    const { resume, builds } = useWidgetBuildJobs()

    expect(await resume('w-r', 'turn-r')).toBe(true)
    expect(builds.value['w-r']).toMatchObject({ jobId: 'job-r', status: 'running', phase: 'retrying', createdAt: 123, events: saved })
    for (let i = 0; i < 5; i++) await flush()
    expect(posts[0]).toEqual({ url: '/api/widgets/jobs/resume', body: JSON.stringify({ turnId: 'turn-r' }) })
    expect(posts[1]!.url).toBe('/api/widgets/jobs/job-r/continue')
  })

  // Stop settles its turn so the row cannot lock the widget again. Retry continuing that
  // same turn has to undo it, or the next refresh drops the resumed build from the mirror.
  it('un-settles a stopped turn it continues, so refreshes keep mirroring it', async () => {
    markWidgetTurnSettled('turn-s')
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/api/widgets/jobs/resume'
      ? { ok: true, status: 200, json: async () => ({ status: 'resumed', jobId: 'job-s' }) }
      : { ok: false, status: 409, body: null })))
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    const { resume, start, builds } = useWidgetBuildJobs()
    expect(await resume('w-s', 'turn-s')).toBe(true)

    state.rows = [{ id: 'job-s', widget_id: 'w-s', status: 'running', phase: 'retrying', turn_id: 'turn-s', updated_at: fresh() }]
    start('user-1')
    for (let i = 0; i < 5; i++) await flush()
    expect(builds.value['w-s']).toMatchObject({ jobId: 'job-s' })
  })

  it('says so when there is nothing to continue, mirroring nothing', async () => {
    for (const reply of [
      { ok: true, status: 200, json: async () => ({ status: 'missing' }) },
      { ok: true, status: 200, json: async () => ({ status: 'byok' }) },
      { ok: false, status: 401, json: async () => ({}) }
    ]) {
      vi.stubGlobal('fetch', vi.fn(async () => reply))
      const { resume, builds } = useWidgetBuildJobs()
      expect(await resume('w-n', 'turn-n')).toBe(false)
      expect(builds.value['w-n']).toBeUndefined()
    }
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    expect(await useWidgetBuildJobs().resume('w-n', 'turn-n')).toBe(false)
  })
})
