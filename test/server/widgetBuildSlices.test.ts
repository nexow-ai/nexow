// @vitest-environment node
//
// A build that runs long is CONTINUED, never failed: executeBuildJob runs one SLICE,
// checkpoints every round onto the job payload, hands over when its clock runs out, and the
// next slice resumes from that checkpoint — same conversation, same files, same timeline —
// and persists the finished turn. End to end against an in-memory job table + user_docs,
// with a scripted model.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

interface DocRow {
  user_id: string
  collection: string
  doc_id: string
  data: unknown
  deleted: boolean
  origin: string | null
}

interface JobRow {
  id: string
  user_id: string
  widget_id: string
  status: string
  payload: Record<string, unknown>
  turn_id: string | null
  cancelled_at: string | null
  byok: boolean
  attempts: number
  lease_until: string | null
  version_id: string | null
  error: string | null
  phase: string | null
}

const store = vi.hoisted(() => ({
  docs: [] as DocRow[],
  jobs: [] as JobRow[]
}))


/**
 * A deliberately small PostgREST stand-in: only the query shapes this module actually uses.
 * Building a general fake would hide which shapes are relied on.
 */
function makeDb() {
  return {
    from(table: string) {
      if (table === 'user_docs') {
        return {
          select: () => ({
            eq: (_c1: string, uid: string) => ({
              eq: (_c2: string, collection: string) => ({
                eq: (_c3: string, docId: string) => ({
                  maybeSingle: async () => ({
                    data: store.docs.find(
                      (d) => d.user_id === uid && d.collection === collection && d.doc_id === docId
                    ) ?? null,
                    error: null
                  })
                })
              }),
              in: (_c: string, collections: string[]) => ({
                like: async (_col: string, pattern: string) => {
                  const prefix = pattern.replace(/%$/, '')
                  return {
                    data: store.docs.filter(
                      (d) => d.user_id === uid && collections.includes(d.collection) && d.doc_id.startsWith(prefix)
                    ),
                    error: null
                  }
                }
              })
            })
          }),
          upsert: async (rows: DocRow[]) => {
            for (const row of Array.isArray(rows) ? rows : [rows]) {
              const i = store.docs.findIndex(
                (d) => d.user_id === row.user_id && d.collection === row.collection && d.doc_id === row.doc_id
              )
              if (i >= 0) store.docs[i] = { ...row }
              else store.docs.push({ ...row })
            }
            return { error: null }
          }
        }
      }
      if (table === 'widget_build_jobs') {
        // Chainable filter builder; the terminal await resolves the matched set.
        const filters: ((j: JobRow) => boolean)[] = []
        let patch: Partial<JobRow> | null = null
        const api = {
          update(p: Partial<JobRow>) { patch = p; return api },
          select() { return api },
          eq(col: keyof JobRow, val: unknown) { filters.push((j) => j[col] === val); return api },
          in(col: keyof JobRow, vals: unknown[]) { filters.push((j) => vals.includes(j[col])); return api },
          is(col: keyof JobRow, val: unknown) { filters.push((j) => j[col] === val); return api },
          // SQL semantics: NULL <> 'x' is not true, so a null column never matches neq.
          neq(col: keyof JobRow, val: unknown) { filters.push((j) => j[col] != null && j[col] !== val); return api },
          lt(col: keyof JobRow, val: unknown) { filters.push((j) => j[col] != null && String(j[col]) < String(val)); return api },
          async maybeSingle() {
            const hit = store.jobs.find((j) => filters.every((f) => f(j)))
            return { data: hit ?? null, error: null }
          },
          then(resolve: (v: { data: JobRow[]; error: null }) => unknown) {
            const matched = store.jobs.filter((j) => filters.every((f) => f(j)))
            if (patch) for (const j of matched) Object.assign(j, patch)
            return Promise.resolve({ data: matched, error: null }).then(resolve)
          }
        }
        return api
      }
      throw new Error(`unexpected table ${table}`)
    }
  } as never
}

function seedJob(over: Partial<JobRow> = {}): JobRow {
  const job: JobRow = {
    id: 'job-1',
    user_id: 'u1',
    widget_id: 'w1',
    status: 'running',
    payload: {},
    turn_id: 'turn-1',
    cancelled_at: null,
    byok: false,
    attempts: 0,
    lease_until: null,
    version_id: null,
    error: null,
    phase: null,
    ...over
  }
  store.jobs.push(job)
  return job
}


// The front door has its own suite (widgetPlannedTeam); these script the builder's requests.
process.env.NEXOW_BUILD_PLANNER = 'off'

vi.mock('#imports', () => ({ useRuntimeConfig: () => ({ anthropicApiKey: 'test-key' }) }))
vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => ({ anthropicApiKey: 'test-key' }) }))
vi.mock('~~/server/utils/widgetAutoTitle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/widgetAutoTitle')>()),
  nameUnnamedWidget: vi.fn(async () => null)
}))
const gate = vi.hoisted(() => ({ finish: vi.fn(async () => {}) }))
vi.mock('~~/server/utils/billing/credits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/billing/credits')>()),
  openCreditGateForUser: vi.fn(async (userId: string) => ({ userId, holdId: 'h', granted: 0, cappedMaxTokens: 64_000, finish: gate.finish }))
}))

// The scripted model: each request takes the next turn; `onFinal` runs as it resolves.
type Turn = { text?: string[]; content?: unknown[]; usage?: unknown; stopReason?: string; onFinal?: () => void }
const model = vi.hoisted(() => ({ turns: [] as Turn[], requests: [] as Record<string, unknown>[] }))
vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    // The default model's request carries betas (the refusal fallback), so it goes to the
    // beta endpoint, as on the real SDK. Both surfaces replay the same script.
    get beta() { return { messages: this.messages } }
    messages = {
      stream: (args: Record<string, unknown>) => {
        model.requests.push(args)
        const turn = model.turns.shift() ?? { text: [] }
        return {
          on(event: string, cb: (d: string) => void) {
            if (event === 'text') for (const d of turn.text ?? []) cb(d)
            return this
          },
          finalMessage: async () => {
            turn.onFinal?.()
            return { content: turn.content ?? [], usage: turn.usage ?? { input_tokens: 100, output_tokens: 50 }, stop_reason: turn.stopReason ?? 'end_turn' }
          }
        }
      }
    }
  }
  return { default: FakeAnthropic }
})

const docsOf = (collection: string) => store.docs.filter((d) => d.collection === collection && !d.deleted)

const stable = { role: 'user', content: [{ type: 'text', text: 'CARDS', cache_control: { type: 'ephemeral' } }] }
const ENTRY = 'export async function render(ctx) {\n  ctx.el.textContent = "hi"\n}\n'

beforeEach(() => {
  store.docs = []
  store.jobs = []
  model.turns = []
  model.requests = []
  gate.finish.mockClear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-01T10:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('executeBuildJob — durable slices', () => {
  it('hands a long build over at a round boundary, then the next slice resumes and persists it', async () => {
    const { executeBuildJob, isContinuation } = await import('~~/server/utils/widgetBuildJobs')
    const { WIDGET_BUILD_SLICE_MS } = await import('~~/server/utils/requestGuards')
    const job = seedJob({
      payload: { messages: [stable, { role: 'user', content: 'a big dashboard' }], turnId: 'turn-1', userText: 'a big dashboard', label: 'big' }
    })

    // Slice 1: one round that writes the entry — and takes longer than a slice's clock.
    model.turns.push({
      content: [{ type: 'tool_use', id: 'w1', name: 'write_file', input: { path: 'index.js', content: ENTRY } }],
      onFinal: () => vi.setSystemTime(Date.now() + WIDGET_BUILD_SLICE_MS + 1)
    })
    const first = await executeBuildJob(makeDb(), job as never)

    expect(first).toEqual({ status: 'continued', slice: 2 })
    expect(model.requests).toHaveLength(1)
    // Handed over — not failed, not done — with everything the next slice needs.
    expect(job).toMatchObject({ status: 'running', phase: 'continuing', error: null })
    expect(isContinuation(job)).toBe(true)
    const resume = (job.payload as { resume: { slices: number; loop: { rounds: number; tail: unknown[] }; files: { path: string }[]; events: { type: string }[] } }).resume
    expect(resume.slices).toBe(1)
    expect(resume.loop.rounds).toBe(1)
    expect(resume.loop.tail).toHaveLength(2)
    expect(resume.files.map((f) => f.path)).toEqual(['index.js'])
    expect(resume.events.some((e) => e.type === 'tool')).toBe(true)
    // Nothing persisted yet: the turn is still under way.
    expect(docsOf('widget-version')).toHaveLength(0)
    // The slice settled its OWN spend.
    expect(gate.finish).toHaveBeenCalledWith(expect.objectContaining({ usage: expect.objectContaining({ outputTokens: 50 }) }))
    // …on a hold that outlives the slice's 12-minute backstop: the default 5-minute hold
    // was released by the reconcile sweep mid-slice, and an expired hold settles nothing.
    const { openCreditGateForUser } = await import('~~/server/utils/billing/credits')
    expect((vi.mocked(openCreditGateForUser).mock.calls.at(-1)![1] as { ttlSeconds?: number }).ttlSeconds).toBe(12 * 60 + 180)

    // Slice 2 (the sweep's or the tab's claim): the conversation continues where it stopped.
    job.status = 'running'
    model.turns.push({ text: ['Built the dashboard.'] })
    const second = await executeBuildJob(makeDb(), job as never)

    expect(second.status).toBe('done')
    const sent = model.requests[1]!.messages as { role: string; content: unknown }[]
    expect(sent).toHaveLength(4) // history (2) + the round slice 1 completed (2)
    expect(JSON.stringify(sent[3])).toContain('"tool_use_id":"w1"')
    // Persisted server-side: the version carries the tree slice 1 wrote, the reply its
    // timeline — slice marker included — and the WHOLE turn's usage.
    const version = docsOf('widget-version')[0]!.data as { version: { code: string } }
    expect(version.version.code).toContain('render(ctx)')
    const reply = docsOf('widget-chat').map((d) => (d.data as { message: Record<string, unknown> }).message).find((m) => m.role === 'assistant')!
    expect(reply.content).toBe('Built the dashboard.')
    expect((reply.events as { type: string; n?: number }[]).find((e) => e.type === 'slice')).toMatchObject({ n: 2 })
    expect((reply.usage as { outputTokens: number }).outputTokens).toBeGreaterThanOrEqual(100)
    expect(job.status).toBe('done')
  })

  it('a slice the user stopped meanwhile persists nothing and hands nothing over', async () => {
    const { executeBuildJob } = await import('~~/server/utils/widgetBuildJobs')
    const job = seedJob({ payload: { messages: [stable, { role: 'user', content: 'x' }], turnId: 'turn-1', userText: 'x' } })
    model.turns.push({ text: ['Done.'], onFinal: () => { job.status = 'cancelled'; job.cancelled_at = new Date().toISOString() } })
    const out = await executeBuildJob(makeDb(), job as never)
    expect(out).toEqual({ status: 'stopped', reason: 'cancelled' })
    expect(docsOf('widget-chat')).toHaveLength(0)
    expect(job.status).toBe('cancelled')
  })

  // The one way a build could ever stall is the SAME step failing again and again. It must
  // never be failed for it: every cut-off hands over, and from the second one in a row the
  // step runs with reasoning off and is told — more firmly each time — to write smaller.
  it('never fails a step that keeps getting cut off: it hands over and escalates', async () => {
    const { executeBuildJob, ESCALATE_AFTER_IDLE_SLICES } = await import('~~/server/utils/widgetBuildJobs')
    const job = seedJob({ payload: { messages: [stable, { role: 'user', content: 'a giant module' }], turnId: 'turn-1', userText: 'x' } })
    const oversized = { content: [{ type: 'tool_use', id: 'w', name: 'write_file', input: { path: 'index.js', content: 'cut mid-' } }], stopReason: 'max_tokens' }

    for (let n = 1; n <= ESCALATE_AFTER_IDLE_SLICES + 2; n++) {
      job.status = 'running'
      model.turns.push({ ...oversized })
      const out = await executeBuildJob(makeDb(), job as never)
      expect(out.status).toBe('continued')
      expect(job).toMatchObject({ status: 'running', phase: 'continuing' })
      expect(job.error).toBeNull()
      expect((job.payload as { resume: { idle: number } }).resume.idle).toBe(n)
    }

    const sent = model.requests.map((r) => ({ thinking: r.thinking, effort: (r.output_config as { effort?: string } | undefined)?.effort, last: JSON.stringify((r.messages as unknown[]).at(-1)) }))
    // Slices 1-2 run as asked; once the step has been cut off ESCALATE_AFTER_IDLE_SLICES times
    // it runs light: effort low, and thinking off where the model can switch it off
    // (buildJobReasoning's own tests cover which models can).
    expect(sent[0]!.thinking).toBeTruthy()
    expect(sent[0]!.effort).not.toBe('low')
    expect(sent[ESCALATE_AFTER_IDLE_SLICES]!.effort).toBe('low')
    // …and is told why, with the files as they stand and the new approach.
    expect(sent[1]!.last).toContain("model's output limit")
    expect(sent[ESCALATE_AFTER_IDLE_SLICES]!.last).toContain(`cut off ${ESCALATE_AFTER_IDLE_SLICES} times`)
    expect(sent[ESCALATE_AFTER_IDLE_SLICES]!.last).toContain('never drop features')

    // The next slice that completes a round clears the escalation.
    job.status = 'running'
    model.turns.push({ text: ['Done — split into modules.'] })
    expect((await executeBuildJob(makeDb(), job as never)).status).toBe('done')
  })
})

describe('executeBuildJob — cut-offs escalate even when a short round completes first', () => {
  // Seen live: each slice completed a short round, then the same big step was cut. `idle`
  // stayed 0 (a round had completed), so escalation never kicked in — a loop. `cuts` counts
  // consecutive slices ending in a cut-off regardless, and escalates on it.
  it('escalates on consecutive cut-off slices', async () => {
    const { executeBuildJob, ESCALATE_AFTER_IDLE_SLICES } = await import('~~/server/utils/widgetBuildJobs')
    const job = seedJob({ payload: { messages: [stable, { role: 'user', content: 'big' }], turnId: 'turn-1', userText: 'big' } })
    const shortRound = { content: [{ type: 'tool_use', id: 'l', name: 'list_files', input: {} }] }
    const bigCut = { content: [{ type: 'tool_use', id: 'w', name: 'write_file', input: { path: 'index.js', content: 'x' } }], stopReason: 'max_tokens' }
    for (let n = 1; n <= ESCALATE_AFTER_IDLE_SLICES; n++) {
      job.status = 'running'
      model.turns.push({ ...shortRound }, { ...bigCut })
      expect((await executeBuildJob(makeDb(), job as never)).status).toBe('continued')
      const resume = (job.payload as { resume: { idle: number; cuts: number } }).resume
      expect(resume.idle).toBe(0) // a round completed every time…
      expect(resume.cuts).toBe(n) // …but the step keeps getting cut
    }
    job.status = 'running'
    const before = model.requests.length
    model.turns.push({ text: ['Done in smaller pieces.'] })
    expect((await executeBuildJob(makeDb(), job as never)).status).toBe('done')
    // The escalated slice ran light (see the test above).
    expect((model.requests[before]!.output_config as { effort?: string }).effort).toBe('low')
    expect((model.requests[0]!.output_config as { effort?: string }).effort).not.toBe('low')
  })
})

describe('buildHoldTtlSeconds', () => {
  it('outlives the slice it pays for, within the one-hour hold ceiling', async () => {
    const { buildHoldTtlSeconds } = await import('~~/server/utils/widgetBuildJobs')
    const { WIDGET_BUILD_TIMEOUT_MS, WIDGET_BUILD_ATTACHED_MAX_MS } = await import('~~/server/utils/requestGuards')
    expect(buildHoldTtlSeconds(WIDGET_BUILD_TIMEOUT_MS)).toBe(WIDGET_BUILD_TIMEOUT_MS / 1000 + 180)
    const attached = buildHoldTtlSeconds(WIDGET_BUILD_ATTACHED_MAX_MS)
    expect(attached).toBeGreaterThan(buildHoldTtlSeconds(WIDGET_BUILD_TIMEOUT_MS))
    expect(attached).toBeLessThanOrEqual(3600)
  })
})
