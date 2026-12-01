// @vitest-environment node
//
// The deployed-agent run engine (server/utils/agentRunner.ts) — the half nobody
// watches. The guarantees under test:
//
//   * a stored snapshot is UNTRUSTED: an invalid one settles into an error run
//     with the schedule advanced (never a throw, never a credit gate opened);
//   * credit exhaustion (402) AUTO-PAUSES the deployment (pause_reason 'credits')
//     instead of erroring hourly against an empty balance;
//   * a happy run persists an agent_runs record + a replicated usage doc and
//     advances next_run_at by the cadence, releasing the lease;
//   * the model's memory_write lands in user_docs with the server origin;
//   * the event recorder bounds what a run stores (inputs, results, total JSON).
//
// Harness follows test/server/widgetBuildJobs.test.ts: #imports mocked, the
// Anthropic SDK and the credit gate mocked, and a small recording PostgREST fake.

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('#imports', () => ({ useRuntimeConfig: () => ({ openrouterApiKey: 'test-key' }) }))
// The bare useRuntimeConfig() auto-import resolves to #app/nuxt in vitest
// (title.post.test.ts precedent).
vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => ({ openrouterApiKey: 'test-key' }) }))

// agentData (the deployed delegate executor) imports the pg driver at module
// scope; it must never touch the network here (postgres.post.test.ts precedent).
vi.mock('pg', () => {
  class ClientMock {
    async connect() {}
    async query() { return { rows: [], fields: [] } }
    async end() {}
  }
  return { Client: ClientMock, default: { Client: ClientMock } }
})

// ---- credit gate mock -------------------------------------------------------
const gateState = vi.hoisted(() => ({
  behavior: 'ok' as 'ok' | '402' | 'down',
  opened: [] as Record<string, unknown>[],
  finished: [] as Record<string, unknown>[]
}))
vi.mock('~~/server/utils/billing/credits', () => ({
  estimateTokens: (chars: number) => Math.ceil(Math.max(0, chars) / 3.5),
  openCreditGateForUser: vi.fn(async (_userId: string, opts: Record<string, unknown>) => {
    gateState.opened.push(opts)
    if (gateState.behavior === '402') {
      throw Object.assign(new Error('Insufficient credits'), { statusCode: 402 })
    }
    if (gateState.behavior === 'down') {
      throw Object.assign(new Error('ledger unreachable'), { statusCode: 503 })
    }
    return {
      userId: 'user-1',
      holdId: 'hold-1',
      granted: 1_000_000,
      cappedMaxTokens: opts.maxTokens as number,
      finish: vi.fn(async (args: Record<string, unknown>) => {
        gateState.finished.push(args)
      })
    }
  })
}))

// ---- Anthropic SDK mock -----------------------------------------------------
type Turn = { events?: unknown[], final: Record<string, unknown> }
const sdkState = vi.hoisted(() => ({ turns: [] as Turn[], calls: [] as Record<string, unknown>[] }))
vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    messages = {
      stream: (args: Record<string, unknown>) => {
        sdkState.calls.push(args)
        const turn = sdkState.turns.shift() ?? { events: [], final: { content: [], stop_reason: 'end_turn' } }
        return {
          async *[Symbol.asyncIterator]() {
            for (const ev of turn.events ?? []) yield ev
          },
          finalMessage: async () => turn.final
        }
      }
    }
  }
  return { default: FakeAnthropic }
})

import { executeAgentRun } from '~~/server/utils/agentRunner'
// Moved to its own leaf (widget-app agents record with it too); same recorder.
import { makeRunEventRecorder } from '~~/server/utils/runEvents'
import type { LoopEvent } from '~/copilot/copilotAgentLoop'

// ---- recording PostgREST fake -----------------------------------------------

interface Call {
  table: string
  op: 'select' | 'insert' | 'update' | 'upsert' | 'delete'
  values?: unknown
  filters: [string, unknown][]
}

const store = vi.hoisted(() => ({
  calls: [] as Call[],
  memoryDoc: null as { data: unknown, deleted: boolean } | null
}))

function makeDb() {
  function builder(table: string, op: Call['op'], values?: unknown) {
    const call: Call = { table, op, values, filters: [] }
    store.calls.push(call)
    const chain: Record<string, unknown> = {}
    const self = chain as {
      eq: (c: string, v: unknown) => typeof chain
      maybeSingle: () => Promise<{ data: unknown, error: null }>
      then: (fn: (r: { data: unknown, error: null }) => unknown) => Promise<unknown>
    }
    chain.eq = (c: string, v: unknown) => {
      call.filters.push([c, v])
      return chain
    }
    chain.select = () => chain
    chain.maybeSingle = async () => ({
      data: table === 'user_docs' && op === 'select' ? store.memoryDoc : null,
      error: null
    })
    chain.then = (fn: (r: { data: unknown, error: null }) => unknown) =>
      Promise.resolve({ data: null, error: null }).then(fn)
    return self
  }
  return {
    from: (table: string) => ({
      select: () => builder(table, 'select'),
      insert: (values: unknown) => builder(table, 'insert', values),
      update: (values: unknown) => builder(table, 'update', values),
      upsert: (values: unknown) => builder(table, 'upsert', values),
      delete: () => builder(table, 'delete')
    })
  } as never
}

const AGENT_ID = '3f2b8c9d-1e4a-4b6c-9d0e-5a7f8b9c0d1e'

function snapshot(patch: Record<string, unknown> = {}) {
  return {
    agentId: AGENT_ID,
    name: 'Scout',
    instructions: 'Watch BTC.',
    model: 'claude-sonnet-5',
    cadence: '1h',
    tools: { enabled: true, grants: { web: false, market: true, signals: true }, unattendedTrading: false, maxOrdersPerRun: 1 },
    memoryEnabled: true,
    skills: [],
    knowledge: '',
    ...patch
  }
}

function row(patch: Record<string, unknown> = {}) {
  return {
    id: AGENT_ID,
    user_id: 'user-1',
    snapshot: snapshot(),
    enabled: true,
    pause_reason: null,
    next_run_at: new Date().toISOString(),
    lease_until: new Date(Date.now() + 60_000).toISOString(),
    attempts: 1,
    manual_requested: false,
    last_run_at: null,
    last_status: null,
    last_error: null,
    deployed_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...patch
  } as never
}

const calls = (table: string, op: Call['op']) => store.calls.filter((c) => c.table === table && c.op === op)

beforeEach(() => {
  gateState.behavior = 'ok'
  gateState.opened = []
  gateState.finished = []
  sdkState.turns = []
  sdkState.calls = []
  store.calls = []
  store.memoryDoc = null
})

describe('executeAgentRun', () => {
  it('happy path: persists an ok run + usage doc and advances the schedule', async () => {
    sdkState.turns = [{
      events: [
        { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'All quiet.' } },
        { type: 'content_block_stop', index: 0 }
      ],
      final: {
        content: [{ type: 'text', text: 'All quiet.' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 20 }
      }
    }]

    await executeAgentRun(makeDb(), row())

    // Gate: opened as kind 'agent' from the cron route, settled with real usage.
    expect(gateState.opened[0]).toMatchObject({ kind: 'agent', route: 'task:agents:tick' })
    expect(gateState.finished).toHaveLength(1)

    // Run record: ok, with the report as summary.
    const runInsert = calls('agent_runs', 'insert')[0]!
    expect(runInsert.values).toMatchObject({ agent_id: AGENT_ID, kind: 'scheduled', status: 'ok', summary: 'All quiet.' })

    // Replicated usage doc with the server origin.
    const usageDoc = calls('user_docs', 'upsert').find((c) => (c.values as { collection?: string })?.collection === 'usage')
    expect(usageDoc).toBeTruthy()
    expect(usageDoc!.values).toMatchObject({ origin: 'server:agent-run' })

    // Schedule advanced ~1h, lease released, attempts reset.
    const settle = calls('agent_deployments', 'update').find((c) => (c.values as { attempts?: number })?.attempts === 0)!
    const vals = settle.values as { next_run_at: string, lease_until: null, last_status: string }
    expect(vals.last_status).toBe('ok')
    expect(vals.lease_until).toBeNull()
    const delta = Date.parse(vals.next_run_at) - Date.now()
    expect(delta).toBeGreaterThan(55 * 60_000)
    expect(delta).toBeLessThan(65 * 60_000)
  })

  it('an invalid snapshot settles an error run without opening the credit gate', async () => {
    await executeAgentRun(makeDb(), row({ snapshot: { agentId: 'nope' } }))
    expect(gateState.opened).toHaveLength(0)
    expect(sdkState.calls).toHaveLength(0)
    const runInsert = calls('agent_runs', 'insert')[0]!
    expect(runInsert.values).toMatchObject({ status: 'error' })
    expect(String((runInsert.values as { error: string }).error)).toContain('invalid deployment snapshot')
    // Schedule still advances (backoff) so the sweep can't hot-loop the row.
    expect(calls('agent_deployments', 'update').length).toBeGreaterThan(0)
  })

  it('a 402 auto-pauses the deployment with pause_reason credits', async () => {
    gateState.behavior = '402'
    await executeAgentRun(makeDb(), row())
    const runInsert = calls('agent_runs', 'insert')[0]!
    expect(runInsert.values).toMatchObject({ status: 'error', error: 'insufficient-credits' })
    const settle = calls('agent_deployments', 'update').find((c) => (c.values as { enabled?: boolean })?.enabled === false)!
    expect(settle.values).toMatchObject({ enabled: false, pause_reason: 'credits' })
  })

  it('a ledger outage propagates (the lease/attempts machinery owns the retry)', async () => {
    gateState.behavior = 'down'
    await expect(executeAgentRun(makeDb(), row())).rejects.toThrow('ledger unreachable')
    expect(calls('agent_runs', 'insert')).toHaveLength(0)
  })

  it("the model's memory_write lands in user_docs with the server origin", async () => {
    store.memoryDoc = { data: { id: AGENT_ID, text: 'old note', updatedAt: 1 }, deleted: false }
    sdkState.turns = [
      {
        final: {
          content: [{ type: 'tool_use', id: 'tu1', name: 'memory_write', input: { mode: 'append', text: 'BTC calm' } }],
          stop_reason: 'tool_use',
          usage: { input_tokens: 50, output_tokens: 10 }
        }
      },
      {
        final: {
          content: [{ type: 'text', text: 'Noted.' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 60, output_tokens: 5 }
        }
      }
    ]

    await executeAgentRun(makeDb(), row())

    const memWrite = calls('user_docs', 'upsert').find((c) => (c.values as { collection?: string })?.collection === 'agent-memory')!
    expect(memWrite).toBeTruthy()
    const doc = memWrite.values as { origin: string, data: { text: string } }
    expect(doc.origin).toBe('server:agent-run')
    expect(doc.data.text).toBe('old note\nBTC calm')

    // The run's timeline recorded the tool step.
    const runInsert = calls('agent_runs', 'insert')[0]!
    const events = (runInsert.values as { events: { type: string, name?: string }[] }).events
    expect(events.some((e) => e.type === 'tool' && e.name === 'memory_write')).toBe(true)
  })

  it('a manual_requested row records kind manual and clears the marker', async () => {
    sdkState.turns = [{ final: { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } }]
    await executeAgentRun(makeDb(), row({ manual_requested: true }))
    expect(calls('agent_runs', 'insert')[0]!.values).toMatchObject({ kind: 'manual' })
    const settle = calls('agent_deployments', 'update').find((c) => (c.values as { attempts?: number })?.attempts === 0)!
    expect(settle.values).toMatchObject({ manual_requested: false })
  })
})

describe('makeRunEventRecorder', () => {
  const text = (key: string, s: string): LoopEvent[] => [
    { kind: 'text-start', blockKey: key },
    { kind: 'text-delta', blockKey: key, delta: s }
  ]

  it('accumulates final text and records tool steps with capped inputs/results', () => {
    const rec = makeRunEventRecorder()
    for (const ev of text('0:0', 'hello ')) rec.onEvent(ev)
    rec.onEvent({ kind: 'tool-start', toolUseId: 't1', name: 'market_history' })
    rec.onEvent({ kind: 'tool-run', toolUseId: 't1', name: 'market_history', input: { symbol: 'BTCUSDT' } })
    rec.onEvent({ kind: 'tool-result', toolUseId: 't1', name: 'market_history', result: { content: 'x'.repeat(5000) } })
    for (const ev of text('1:0', 'world')) rec.onEvent(ev)

    expect(rec.text()).toBe('hello world')
    const events = rec.settled() as { type: string, result?: string, input?: Record<string, unknown> }[]
    const tool = events.find((e) => e.type === 'tool')!
    expect(tool.input).toEqual({ symbol: 'BTCUSDT' })
    expect(tool.result!.length).toBeLessThanOrEqual(1000)
  })

  it('replaces an oversized tool input with a truncation note', () => {
    const rec = makeRunEventRecorder()
    rec.onEvent({ kind: 'tool-start', toolUseId: 't1', name: 'query_database' })
    rec.onEvent({ kind: 'tool-run', toolUseId: 't1', name: 'query_database', input: { sql: 'x'.repeat(2000) } })
    const events = rec.settled() as { type: string, input?: { note?: string } }[]
    expect(events.find((e) => e.type === 'tool')!.input!.note).toContain('truncated')
  })

  it('bounds the settled timeline JSON', () => {
    const rec = makeRunEventRecorder()
    for (let i = 0; i < 500; i++) {
      rec.onEvent({ kind: 'tool-start', toolUseId: `t${i}`, name: 'market_history' })
      rec.onEvent({ kind: 'tool-result', toolUseId: `t${i}`, name: 'market_history', result: { content: 'y'.repeat(900) } })
    }
    const json = JSON.stringify(rec.settled())
    expect(json.length).toBeLessThanOrEqual(70_000)
  })
})
