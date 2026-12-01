// @vitest-environment node
//
// The durable Copilot run engine (server/utils/copilotRunner.ts) — the half that runs
// after the browser has gone. The guarantees under test:
//
//   * the settled turn is written INTO the replicated conversation doc: created when
//     the browser's send-time persist never landed, and REPLACING the 'running' stub
//     (by turn id) when it did — with the spend counted once even if a rescue
//     re-persists the same turn;
//   * a happy attempt streams the loop's events to the attached client, finishes the
//     credit gate with the real usage, and flips the row to 'done';
//   * an attempt whose client detaches mid-turn is REQUEUED with a checkpoint that
//     carries the loop transcript at the last round boundary, and the next attempt
//     RESUMES from it — the model is handed the transcript, not the original history;
//   * credit exhaustion settles into an error the user can read, never a throw.
//
// Harness follows test/server/agentRunner.test.ts: #imports mocked, the Anthropic
// SDK and the credit gate mocked, and a small chainable PostgREST fake.

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('#imports', () => ({ useRuntimeConfig: () => ({ openrouterApiKey: 'test-key' }) }))
vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => ({ openrouterApiKey: 'test-key' }) }))

// ---- credit gate mock -------------------------------------------------------
const gateState = vi.hoisted(() => ({
  behavior: 'ok' as 'ok' | '402',
  finished: [] as Record<string, unknown>[],
  opened: [] as Record<string, unknown>[]
}))
vi.mock('~~/server/utils/billing/credits', () => ({
  estimateTokens: (chars: number) => Math.ceil(Math.max(0, chars) / 3.5),
  openCreditGateForUser: vi.fn(async (_userId: string, opts: Record<string, unknown>) => {
    gateState.opened.push(opts)
    if (gateState.behavior === '402') {
      throw Object.assign(new Error('Insufficient credits'), { statusCode: 402, data: { balance: 12 } })
    }
    return {
      userId: 'u1',
      holdId: 'hold-1',
      granted: 1_000_000,
      cappedMaxTokens: opts.maxTokens as number,
      finish: vi.fn(async (args: Record<string, unknown>) => { gateState.finished.push(args) })
    }
  })
}))

// ---- Anthropic SDK mock: a queue of scripted turns ---------------------------
interface ScriptedTurn {
  events?: Record<string, unknown>[]
  final: { content: Record<string, unknown>[], stop_reason: string, usage?: Record<string, number> }
  /** Block the stream until this resolves (to abort mid-round). */
  hold?: Promise<void>
}
const sdkState = vi.hoisted(() => ({
  turns: [] as ScriptedTurn[],
  calls: [] as Record<string, unknown>[]
}))
vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    messages = {
      stream: (args: Record<string, unknown>, opts?: { signal?: AbortSignal }) => {
        sdkState.calls.push(args)
        const turn = sdkState.turns.shift() ?? { events: [], final: { content: [], stop_reason: 'end_turn' } }
        return {
          async *[Symbol.asyncIterator]() {
            for (const ev of turn.events ?? []) yield ev
            if (turn.hold) {
              await Promise.race([
                turn.hold,
                new Promise<void>((_, reject) => opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
              ])
            }
          },
          finalMessage: async () => turn.final
        }
      }
    }
  }
  return { default: FakeAnthropic }
})

// The server tool executor reads the account's docs; a stub keeps the loop honest
// without a dozen PostgREST shapes.
vi.mock('~~/server/utils/copilotServerTools', () => ({
  makeCopilotServerExecutor: () => async (name: string) => ({ content: `${name} ok`, meta: { ok: true } })
}))
vi.mock('~~/server/utils/pushSender', () => ({ pushToUser: vi.fn(async () => ({ sent: 0, failed: 0, removed: 0, skipped: true })) }))

import { boundCrewCheckpoint, createCopilotRun, executeCopilotRun, persistCopilotTurn, type CopilotRunRow } from '~~/server/utils/copilotRunner'
import type { CopilotRunPayload } from '~/copilot/copilotRun'
import type { CopilotConversation } from '~/copilot/copilotTypes'

// ---- chainable PostgREST fake ------------------------------------------------
interface DocRow { user_id: string, collection: string, doc_id: string, data: unknown, deleted: boolean, origin: string | null }
const store = vi.hoisted(() => ({
  docs: [] as DocRow[],
  runs: [] as Record<string, unknown>[]
}))

function makeDb() {
  return {
    from(table: string) {
      const filters: ((r: Record<string, unknown>) => boolean)[] = []
      let op: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select'
      let values: unknown = null
      const rows = (): Record<string, unknown>[] => {
        if (table === 'user_docs') return store.docs as unknown as Record<string, unknown>[]
        if (table === 'copilot_runs') return store.runs
        return []
      }
      const exec = (): { data: unknown, error: null } => {
        const all = rows()
        if (op === 'insert') {
          const row = { id: crypto.randomUUID(), attempts: 0, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), progress: null, pending_confirm: null, error: null, cancelled_at: null, lease_until: null, ...(values as Record<string, unknown>) }
          all.push(row)
          return { data: [row], error: null }
        }
        if (op === 'upsert') {
          const list = Array.isArray(values) ? values : [values]
          for (const v of list as DocRow[]) {
            const i = store.docs.findIndex((d) => d.user_id === v.user_id && d.collection === v.collection && d.doc_id === v.doc_id)
            if (i >= 0) store.docs[i] = { ...v }
            else store.docs.push({ ...v })
          }
          return { data: list, error: null }
        }
        const matched = all.filter((r) => filters.every((f) => f(r)))
        if (op === 'update') {
          for (const r of matched) Object.assign(r, values as Record<string, unknown>, { updated_at: new Date().toISOString() })
        }
        if (op === 'delete') {
          for (const r of matched) all.splice(all.indexOf(r), 1)
        }
        return { data: matched, error: null }
      }
      const api = {
        select() { return api },
        insert(v: unknown) { op = 'insert'; values = v; return api },
        update(v: unknown) { op = 'update'; values = v; return api },
        upsert(v: unknown) { op = 'upsert'; values = v; return api },
        delete() { op = 'delete'; return api },
        eq(col: string, val: unknown) { filters.push((r) => r[col] === val); return api },
        is(col: string, val: unknown) { filters.push((r) => r[col] === val); return api },
        in(col: string, vals: unknown[]) { filters.push((r) => vals.includes(r[col])); return api },
        lt(col: string, val: string) { filters.push((r) => typeof r[col] === 'string' && (r[col] as string) < val); return api },
        gte() { return api },
        or() { return api },
        order() { return api },
        limit() { return api },
        contains() { return api },
        async maybeSingle() { const { data } = exec(); return { data: (data as unknown[])[0] ?? null, error: null } },
        async single() { const { data } = exec(); return { data: (data as unknown[])[0] ?? null, error: null } },
        then(resolve: (v: { data: unknown, error: null }) => unknown, reject?: (e: unknown) => unknown) {
          return Promise.resolve(exec()).then(resolve, reject)
        }
      }
      return api
    }
  } as never
}

const payload = (): CopilotRunPayload => ({
  model: 'anthropic/claude-opus-5.5',
  reasoningLevel: 'fast',
  webSearch: false,
  scope: { connectors: true, widgets: true, trading: false },
  history: [{ role: 'user', content: [{ type: 'text', text: 'what is on my screen?' }] }],
  userText: 'what is on my screen?',
  userMessage: { id: 'u-msg', role: 'user', parts: [{ type: 'text', text: 'what is on my screen?' }, { type: 'attachment', attachment: { id: 'a', kind: 'image', name: 'x.png', mediaType: 'image/png', url: `data:image/png;base64,${'A'.repeat(5000)}` } }] }
})

const conversationDoc = () => store.docs.find((d) => d.collection === 'copilot' && d.doc_id === 'conv-1')?.data as CopilotConversation | undefined

beforeEach(() => {
  store.docs = []
  store.runs = []
  sdkState.turns = []
  sdkState.calls = []
  gateState.behavior = 'ok'
  gateState.finished = []
  gateState.opened = []
})

describe('persistCopilotTurn', () => {
  it('creates the conversation when the browser never persisted it, attachments stripped', async () => {
    const ok = await persistCopilotTurn(makeDb(), {
      userId: 'u1',
      conversationId: 'conv-1',
      turnId: 'turn-1',
      payload: payload(),
      turn: { status: 'done', events: [{ id: 'e', type: 'text', text: 'two widgets', done: true }], usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }, durationMs: 100, runId: 'run-1' }
    })
    expect(ok).toBe(true)
    const conv = conversationDoc()!
    expect(conv.title).toBe('what is on my screen?')
    expect(conv.messages.map((m) => [m.role, m.id])).toEqual([['user', 'u-msg'], ['assistant', 'turn-1']])
    const att = conv.messages[0]!.parts!.find((p) => p.type === 'attachment')
    expect(att && att.type === 'attachment' ? att.attachment.url : 'kept').toBe('')
    expect(conv.messages[1]).toMatchObject({ status: 'done', runId: 'run-1', durationMs: 100, usage: { outputTokens: 5 } })
    expect(conv.usage).toMatchObject({ inputTokens: 10, outputTokens: 5 })
    // Server origin: every device's replicator pulls it.
    expect(store.docs.find((d) => d.collection === 'copilot')!.origin).toBe('server:copilot-run')
    // The spend lands in Account → Usage.
    expect(store.docs.filter((d) => d.collection === 'usage')).toHaveLength(1)
  })

  it('replaces the running stub by turn id and counts the spend once across a rescue', async () => {
    store.docs.push({
      user_id: 'u1',
      collection: 'copilot',
      doc_id: 'conv-1',
      deleted: false,
      origin: 'tab',
      data: {
        id: 'conv-1',
        title: 'Named by the browser',
        createdAt: 1,
        updatedAt: 1,
        messages: [
          { id: 'u-msg', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
          { id: 'turn-1', role: 'assistant', status: 'running', events: [] }
        ],
        usage: { inputTokens: 100, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 }
      }
    })
    const turn = { status: 'done' as const, events: [{ id: 'e', type: 'text' as const, text: 'answer', done: true }], usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }, durationMs: 1, runId: 'run-1' }
    await persistCopilotTurn(makeDb(), { userId: 'u1', conversationId: 'conv-1', turnId: 'turn-1', payload: payload(), turn })
    await persistCopilotTurn(makeDb(), { userId: 'u1', conversationId: 'conv-1', turnId: 'turn-1', payload: payload(), turn })
    const conv = conversationDoc()!
    expect(conv.title).toBe('Named by the browser')
    expect(conv.messages).toHaveLength(2)
    expect(conv.messages[1]).toMatchObject({ id: 'turn-1', status: 'done' })
    expect(conv.usage).toMatchObject({ inputTokens: 110, outputTokens: 105 })
    expect(store.docs.filter((d) => d.collection === 'usage')).toHaveLength(1)
  })

  it('writes nothing into a conversation that was deleted meanwhile', async () => {
    store.docs.push({ user_id: 'u1', collection: 'copilot', doc_id: 'conv-1', deleted: true, origin: null, data: null })
    const ok = await persistCopilotTurn(makeDb(), {
      userId: 'u1',
      conversationId: 'conv-1',
      turnId: 'turn-1',
      payload: payload(),
      turn: { status: 'done', events: [], usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, durationMs: 1, runId: 'r' }
    })
    expect(ok).toBe(false)
    expect(store.docs.filter((d) => d.collection === 'copilot' && !d.deleted)).toHaveLength(0)
  })
})

async function seedRun(): Promise<CopilotRunRow> {
  const run = await createCopilotRun(makeDb(), { userId: 'u1', conversationId: 'conv-1', turnId: 'turn-1', payload: payload() })
  expect(run).toBeTruthy()
  return run!
}

const textTurn = (text: string): ScriptedTurn => ({
  events: [
    { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 }
  ],
  final: { content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 40, output_tokens: 8 } }
})

const toolTurn = (): ScriptedTurn => ({
  events: [{ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu-1', name: 'list_widgets' } }],
  final: { content: [{ type: 'tool_use', id: 'tu-1', name: 'list_widgets', input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 30, output_tokens: 4 } }
})

describe('executeCopilotRun — an attached turn that answers', () => {
  it('honours a remote Stop during an open model request without waiting for a round boundary',async()=>{
    const run=await seedRun()
    sdkState.turns=[{events:[],final:{content:[],stop_reason:'end_turn'},hold:new Promise<void>(()=>{})}]
    const attempt=executeCopilotRun(makeDb(),run,{attached:()=>{},route:'test'})
    await new Promise(resolve=>setTimeout(resolve,20))
    store.runs[0]!.cancelled_at=new Date().toISOString()
    expect(await attempt).toEqual({status:'cancelled'})
    expect(store.runs[0]).toMatchObject({status:'cancelled',lease_until:null})
    expect(sdkState.calls).toHaveLength(1)
  })
  it('streams the steps, finishes the gate with the real usage, writes the doc and settles the row', async () => {
    const run = await seedRun()
    sdkState.turns = [textTurn('you have two widgets')]
    const frames: Record<string, unknown>[] = []
    const outcome = await executeCopilotRun(makeDb(), run, { attached: (f) => frames.push(f as Record<string, unknown>), route: 'test' })
    expect(outcome).toEqual({ status: 'done' })
    expect(frames.map((f) => f.type)).toEqual(['event', 'event', 'event', 'usage', '__done'])
    expect(gateState.finished.at(-1)).toMatchObject({ usage: { inputTokens: 40, outputTokens: 8 } })
    const conv = conversationDoc()!
    expect(conv.messages.at(-1)).toMatchObject({ id: 'turn-1', status: 'done', runId: run.id })
    expect((conv.messages.at(-1)!.events ?? []).find((e) => e.type === 'text')).toMatchObject({ text: 'you have two widgets', done: true })
    expect(store.runs[0]).toMatchObject({ status: 'done', lease_until: null })
    // The background-run addendum reached the model.
    const system = (sdkState.calls[0]!.system as { text: string }[])[0]!.text
    expect(system).toContain('runs in the background')
  })
})

describe('executeCopilotRun — a client that detaches mid-turn', () => {
  it('requeues with a checkpoint at the last round boundary, and the next attempt resumes from it', async () => {
    const run = await seedRun()
    let release!: () => void
    const hold = new Promise<void>((r) => { release = r })
    // Round 1 calls a tool (a completed round); round 2 is where the client goes away.
    sdkState.turns = [toolTurn(), { events: [], final: { content: [], stop_reason: 'end_turn' }, hold }]
    const abort = new AbortController()
    const attempt = executeCopilotRun(makeDb(), run, { attached: () => {}, signal: abort.signal, abortReason: () => 'detach', route: 'test' })
    // Let round 1 land, then pull the plug during round 2.
    await new Promise((r) => setTimeout(r, 30))
    abort.abort()
    release()
    expect(await attempt).toEqual({ status: 'requeued' })

    const row = store.runs[0]!
    expect(row.status).toBe('queued')
    const progress = row.progress as { transcript: unknown[], rounds: number, events: { type: string, status?: string }[] }
    expect(progress.rounds).toBe(1)
    // user turn, the assistant tool_use echo, the tool_result — the resume seed.
    expect(progress.transcript).toHaveLength(3)
    expect(progress.events.find((e) => e.type === 'tool')).toMatchObject({ status: 'done' })
    // The gate was settled for what round 1 spent; nothing was written to the doc yet
    // beyond what the browser persisted (the turn is not over).
    expect(gateState.finished).toHaveLength(1)
    expect(conversationDoc()).toBeUndefined()

    // ── The sweep's attempt: resumes from the transcript, not from the history ──
    sdkState.calls = []
    sdkState.turns = [textTurn('here is the answer')]
    const resumed = { ...row, status: 'running' } as unknown as CopilotRunRow
    const second = await executeCopilotRun(makeDb(), resumed, { route: 'task:test' })
    expect(second).toEqual({ status: 'done' })
    expect((sdkState.calls[0]!.messages as unknown[])).toHaveLength(3)
    const conv = conversationDoc()!
    const events = conv.messages.at(-1)!.events ?? []
    // The tool step from round 1 survives the resume; the answer follows it.
    expect(events.map((e) => e.type)).toEqual(['tool', 'text'])
    expect(conv.usage).toMatchObject({ inputTokens: 70, outputTokens: 12 })
  })
})

describe('executeCopilotRun — a turn refused for credits', () => {
  it('settles the turn with a readable error instead of throwing', async () => {
    const run = await seedRun()
    gateState.behavior = '402'
    const frames: Record<string, unknown>[] = []
    const outcome = await executeCopilotRun(makeDb(), run, { attached: (f) => frames.push(f as Record<string, unknown>), route: 'test' })
    expect(outcome).toEqual({ status: 'error', code: 'insufficient_credits' })
    expect(frames.at(-1)).toMatchObject({ type: '__error', code: 'insufficient_credits', balance: 12 })
    expect(store.runs[0]).toMatchObject({ status: 'error' })
    const conv = conversationDoc()!
    expect(conv.messages.at(-1)).toMatchObject({ status: 'error' })
    expect((conv.messages.at(-1)!.events ?? []).at(-1)).toMatchObject({ type: 'error', code: 'insufficient_credits' })
  })
})

// ── The crew (run_agents) ───────────────────────────────────────────────────

const crewCall = (agents: number): ScriptedTurn => {
  const input = { title: 'Desk', agents: Array.from({ length: agents }, (_, i) => ({ title: `Part ${i + 1}`, task: `Do part ${i + 1}` })) }
  return {
    events: [{ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu-crew', name: 'run_agents' } }],
    final: { content: [{ type: 'tool_use', id: 'tu-crew', name: 'run_agents', input }], stop_reason: 'tool_use', usage: { input_tokens: 50, output_tokens: 20 } }
  }
}

describe('executeCopilotRun — a director with a crew', () => {
  it('runs the crew in the run, holds credits per lane on the crew model, and saves the crew with the turn', async () => {
    const run = await seedRun()
    sdkState.turns = [crewCall(2), textTurn('RESULT: part one'), textTurn('RESULT: part two'), textTurn('Both parts are done.')]
    const frames: Record<string, unknown>[] = []
    const outcome = await executeCopilotRun(makeDb(), run, { attached: (f) => frames.push(f as Record<string, unknown>), route: 'test' })
    expect(outcome).toEqual({ status: 'done' })

    // The director was offered run_agents; the lanes ran on the crew model.
    expect((sdkState.calls[0]!.tools as { name: string }[]).map((t) => t.name)).toContain('run_agents')
    expect(sdkState.calls[1]!.model).toBe('anthropic/claude-sonnet-5.5')
    expect(sdkState.calls[2]!.model).toBe('anthropic/claude-sonnet-5.5')
    // One hold for the director and one per lane, each living as long as a run attempt.
    expect(gateState.opened).toHaveLength(3)
    expect(gateState.opened.map((o) => o.model)).toEqual(['anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5', 'anthropic/claude-sonnet-5.5'])
    expect(gateState.opened.every((o) => (o.ttlSeconds as number) > 300)).toBe(true)

    // The director read every report back.
    const crewResult = (sdkState.calls[3]!.messages as { content: unknown }[]).at(-1)!.content as { content: string }[]
    expect(crewResult[0]!.content).toContain('## Agent 1 — Part 1 (done)\nRESULT: part one')
    expect(crewResult[0]!.content).toContain('## Agent 2 — Part 2 (done)\nRESULT: part two')

    // The board streamed live.
    expect(frames.some((f) => f.type === 'crew')).toBe(true)
    // …and the crew is saved on the run_agents step.
    const conv = conversationDoc()!
    const step = (conv.messages.at(-1)!.events ?? []).find((e) => e.type === 'tool' && e.name === 'run_agents')
    expect(step?.type === 'tool' && step.crew?.lanes.map((l) => l.status)).toEqual(['done', 'done'])
    // The crew's spend is its own usage row (it ran on another model).
    const usage = store.docs.filter((d) => d.collection === 'usage').map((d) => (d.data as { model: string }).model)
    expect(usage.sort()).toEqual(['anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5'])
  })

  it('a detach mid-crew requeues at the crew; the resume keeps finished lanes and continues the rest', async () => {
    const run = await seedRun()
    let release!: () => void
    const hold = new Promise<void>((r) => { release = r })
    sdkState.turns = [
      crewCall(2),
      textTurn('RESULT: part one'),
      // Lane 2 is still streaming when the browser goes away.
      { events: [{ type: 'message_start' }], final: { content: [], stop_reason: 'end_turn' }, hold }
    ]
    const abort = new AbortController()
    const attempt = executeCopilotRun(makeDb(), run, { attached: () => {}, signal: abort.signal, abortReason: () => 'detach', route: 'test' })
    await new Promise((r) => setTimeout(r, 40))
    abort.abort()
    release()
    expect(await attempt).toEqual({ status: 'requeued' })

    const row = store.runs[0]!
    const progress = row.progress as { transcript: { role: string }[], crew?: { toolUseId: string, lanes: Record<string, { status: string }> }, events: { type: string, name?: string, status?: string }[] }
    // The checkpoint is the round WITH its pending run_agents call, plus each lane's state.
    expect(progress.transcript.at(-1)!.role).toBe('assistant')
    expect(progress.crew?.toolUseId).toBe('tu-crew')
    expect(progress.crew?.lanes['tu-crew~0']?.status).toBe('done')
    // "Interrupted" was never recorded as the crew's result.
    expect(progress.events.find((e) => e.name === 'run_agents')?.status).toBe('running')

    // ── The sweep resumes: only lane 2 asks the model again, then the director answers ──
    sdkState.calls = []
    sdkState.turns = [textTurn('RESULT: part two'), textTurn('All done.')]
    const second = await executeCopilotRun(makeDb(), { ...row, status: 'running' } as unknown as CopilotRunRow, { route: 'task:test' })
    expect(second).toEqual({ status: 'done' })
    expect(sdkState.calls).toHaveLength(2)
    expect(JSON.stringify(sdkState.calls[0]!.messages)).toContain('agent 2 of 2')
    const directorSaw = (sdkState.calls[1]!.messages as { content: unknown }[]).at(-1)!.content as { content: string }[]
    expect(directorSaw[0]!.content).toContain('RESULT: part one')
    expect(directorSaw[0]!.content).toContain('RESULT: part two')
    const step = (conversationDoc()!.messages.at(-1)!.events ?? []).find((e) => e.type === 'tool' && e.name === 'run_agents')
    expect(step?.type === 'tool' && step.status).toBe('done')
    expect(step?.type === 'tool' && step.crew?.lanes.map((l) => l.status)).toEqual(['done', 'done'])
  })
})

describe('boundCrewCheckpoint', () => {
  it('leaves a small crew alone and trims long tool results of a big one', () => {
    const small = { toolUseId: 't', lanes: { 't~0': { status: 'working', transcript: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'short' }] }] } } }
    expect(boundCrewCheckpoint(structuredClone(small))).toEqual(small)
    const big = {
      toolUseId: 't',
      lanes: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`t~${i}`, {
        status: 'working',
        transcript: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: `x${i}`, content: 'r'.repeat(100_000) }] }]
      }]))
    }
    const out = boundCrewCheckpoint(big)
    expect(JSON.stringify(out).length).toBeLessThan(100_000)
    const first = (out.lanes['t~0']!.transcript[0]!.content as { content: string }[])[0]!.content
    expect(first).toMatch(/trimmed when the run was checkpointed/)
  })
})
