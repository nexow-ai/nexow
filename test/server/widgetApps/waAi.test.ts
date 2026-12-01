// @vitest-environment node
//
// `_wa/ai/chat` + `_wa/ai/agent`: the DEPLOYER's credits gate every call. A 402
// from the gate pauses the deployment (status 'paused', pause_reason 'credits')
// and the backend reads code 'credits' — not an error it can retry its way out
// of. The agent route runs the shared loop; a backend tool named in the request
// is executed by invoking the deployment's `/tool/<name>` handler with a
// depth+1 token, and the loop's memory writes come back in the result.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { makeFakeDb, rowsIn } from './fakeAppDb'
import { DEPLOYER, DEPLOYMENT_ID, MEMBER, deploymentRow, installSigningKey, makeWaEvent, mintToken } from './waHarness'
import { isNexowModel } from '~/ai/models'
import { APP_AI_DEFAULT_MODEL } from '~~/server/utils/widgetApps/ai'

const fake = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./fakeAppDb').makeFakeDb> }))
vi.mock('#supabase/server', () => ({ serverSupabaseServiceRole: () => fake.db.client }))

const gate = vi.hoisted(() => ({
  refuse: null as null | { statusCode: number },
  opens: [] as Record<string, unknown>[],
  finishes: [] as unknown[]
}))
vi.mock('~~/server/utils/billing/credits', () => ({
  estimateTokens: (chars: number) => Math.ceil(chars / 4),
  openCreditGateForUser: vi.fn(async (userId: string, opts: Record<string, unknown>) => {
    gate.opens.push({ userId, ...opts })
    if (gate.refuse) throw gate.refuse
    return {
      userId,
      holdId: 'hold-1',
      granted: 1000,
      cappedMaxTokens: 777,
      async finish(result: unknown) { gate.finishes.push(result) }
    }
  })
}))

const anthropic = vi.hoisted(() => ({
  creates: [] as unknown[],
  throws: null as Error | null
}))
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = {
      create: async (args: unknown) => {
        anthropic.creates.push(args)
        if (anthropic.throws) throw anthropic.throws
        return { content: [{ type: 'text', text: 'hello there' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } }
      },
      stream: () => { throw new Error('not used') }
    }
  }
}))

const loop = vi.hoisted(() => ({ runs: [] as Record<string, unknown>[] }))
vi.mock('~/copilot/copilotAgentLoop', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/copilot/copilotAgentLoop')>()),
  runCopilotAgentLoop: vi.fn(async (opts: any) => {
    loop.runs.push(opts)
    opts.onUsage({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 })
    const r = await opts.executeTool('lookup', { symbol: 'BTC' }, 'tu-1')
    await opts.executeTool('memory_write', { text: 'BTC looked up' }, 'tu-2')
    opts.onEvent({ kind: 'text-delta', blockKey: 'b', delta: `tool said ${r.content}` })
    opts.onUsage({ inputTokens: 50, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 })
  })
}))

const invoke = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }))
vi.mock('~~/server/utils/widgetApps/deployments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/widgetApps/deployments')>()),
  invokeDeployment: vi.fn(async (i: Record<string, unknown>) => {
    invoke.calls.push(i)
    return { envelope: { ok: true, result: { price: 100_000 }, logs: [], usage: { waCalls: 0, wallMs: 1 } }, durationMs: 1, token: {} }
  })
}))

vi.mock('~~/server/utils/agentData', () => ({
  makeServerDataExecutor: () => async (name: string) => ({ content: `builtin ${name}`, isError: false })
}))

let body: unknown = {}
vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  readRawBody: vi.fn(async () => JSON.stringify(body))
}))

process.env.NUXT_OPENROUTER_API_KEY = 'test-key'

const chatRoute = (await import('~~/server/routes/_wa/ai/chat.post')).default as unknown as (e: unknown) => Promise<any>
const agentRoute = (await import('~~/server/routes/_wa/ai/agent.post')).default as unknown as (e: unknown) => Promise<any>

async function chat(req: unknown) {
  body = { req }
  const { event, res } = makeWaEvent(await mintToken({ t: 'job', c: null, r: 'owner' }))
  return { envelope: await chatRoute(event), status: res.statusCode }
}
async function agent(req: unknown, tokenPartial: Record<string, unknown> = {}) {
  body = { req }
  const { event, res } = makeWaEvent(await mintToken({ t: 'api', c: MEMBER, r: 'member', b: { calls: 10, ai: 1, depth: 0 }, ...tokenPartial }))
  return { envelope: await agentRoute(event), status: res.statusCode }
}

beforeEach(() => {
  fake.db = makeFakeDb(['widget_app_deployments', 'widget_app_signals', 'user_docs'])
  rowsIn(fake.db, 'widget_app_deployments').push(deploymentRow())
  fake.db.rpc.widget_app_usage_bump = () => null
  installSigningKey()
  gate.refuse = null
  gate.opens = []
  gate.finishes = []
  anthropic.creates = []
  anthropic.throws = null
  loop.runs = []
  invoke.calls = []
})

describe('_wa/ai/chat', () => {
  it('gates on the DEPLOYER, calls once non-streaming within the granted cap, settles, meters', async () => {
    const r = await chat({ system: 'be brief', messages: [{ role: 'user', content: 'hi' }], maxTokens: 9999 })
    expect(r.status).toBe(200)
    expect(r.envelope.ok).toBe(true)
    expect(r.envelope.result).toEqual({
      text: 'hello there', stopReason: 'end_turn', model: 'anthropic/claude-haiku-5.5',
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }
    })
    expect(gate.opens[0]).toMatchObject({ userId: DEPLOYER, kind: 'widget-app', route: '_wa/ai/chat', rounds: 1, maxTokens: 4096 })
    expect(anthropic.creates[0]).toEqual({ model: 'anthropic/claude-haiku-5.5', max_tokens: 777, system: 'be brief', messages: [{ role: 'user', content: 'hi' }] })
    expect(gate.finishes[0]).toMatchObject({ usage: { inputTokens: 10, outputTokens: 5 } })
    const bump = fake.db.rpcCalls.find((c) => c.fn === 'widget_app_usage_bump')!
    expect(bump.args).toEqual({ p_deployment: DEPLOYMENT_ID, p_trigger: 'job', p_invocations: 0, p_errors: 0, p_wall_ms: 0, p_wa_calls: 0, p_ai_tokens: 15 })
    // The deployer's Account → Usage row: kind widget-app, platform mode, the app's name.
    const docs = rowsIn(fake.db, 'user_docs')
    expect(docs).toHaveLength(1)
    expect(docs[0]).toMatchObject({ user_id: DEPLOYER, collection: 'usage', deleted: false, origin: 'server:widget-app' })
    expect(docs[0]!.data).toMatchObject({ kind: 'widget-app', mode: 'platform', model: 'anthropic/claude-haiku-5.5', usage: { inputTokens: 10, outputTokens: 5 } })
    expect((docs[0]!.data as { label: string }).label).toMatch(/· ai\.chat$/)
  })

  it('an app that never named a model keeps its model when the builder default moves', async () => {
    await chat({ messages: [{ role: 'user', content: 'hi' }] })
    expect((anthropic.creates[0] as { model: string }).model).toBe(APP_AI_DEFAULT_MODEL)
    // Its own pinned constant, not the builder's default (which may move).
    expect(isNexowModel(APP_AI_DEFAULT_MODEL)).toBe(true)
  })

  it('asks a model that cannot switch thinking off for as little as it allows', async () => {
    // Leaving `thinking` out would think at the default effort inside the app's max_tokens.
    await chat({ messages: [{ role: 'user', content: 'hi' }], model: 'claude-sonnet-5-5' })
    // A legacy Claude API id is normalised to its catalog slug.
    expect(anthropic.creates[0]).toMatchObject({ model: 'anthropic/claude-sonnet-5.5', output_config: { effort: 'low' } })
    expect(anthropic.creates[0]).not.toHaveProperty('thinking')
  })

  it('402 from the gate pauses the deployment and answers code credits (HTTP 200); nothing is called', async () => {
    gate.refuse = { statusCode: 402 }
    const r = await chat({ messages: [{ role: 'user', content: 'hi' }] })
    expect(r.status).toBe(200)
    expect(r.envelope.ok).toBe(false)
    expect(r.envelope.error.code).toBe('credits')
    expect(anthropic.creates).toHaveLength(0)
    const row = rowsIn(fake.db, 'widget_app_deployments')[0]!
    expect(row.status).toBe('paused')
    expect(row.pause_reason).toBe('credits')
    expect(row.enabled).toBe(false)
    // The read cache was dropped: the very next call sees the pause as a 404.
    const next = await chat({ messages: [{ role: 'user', content: 'hi' }] })
    expect(next.status).toBe(404)
  })

  it('a provider failure refunds the hold and surfaces an upstream code; bad input never opens a gate', async () => {
    anthropic.throws = new Error('overloaded')
    const r = await chat({ messages: [{ role: 'user', content: 'hi' }] })
    expect(r.envelope.ok).toBe(false)
    expect(r.envelope.error.code).toBe('upstream')
    expect(gate.finishes[0]).toMatchObject({ usage: { inputTokens: 0, outputTokens: 0 } })

    gate.opens = []
    expect((await chat({ messages: [] })).envelope.error.code).toBe('badRequest')
    expect((await chat({ messages: [{ role: 'system', content: 'x' }] })).envelope.error.code).toBe('badRequest')
    expect((await chat({ messages: [{ role: 'user', content: 'x' }], model: 'gpt-9' })).envelope.error.code).toBe('badRequest')
    expect(gate.opens).toHaveLength(0)
  })
})

describe('_wa/ai/agent', () => {
  it('runs the loop with the backend tool, executes it through invokeDeployment at depth+1, returns text/rounds/usage/memory', async () => {
    const r = await agent({ instructions: 'Watch BTC', kickoff: 'go', tools: ['lookup'], memory: { text: 'old note' }, maxRounds: 99 })
    expect(r.status).toBe(200)
    expect(r.envelope.ok).toBe(true)
    expect(r.envelope.result).toEqual({
      text: 'tool said {"price":100000}',
      rounds: 2,
      usage: { inputTokens: 150, outputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0 },
      memory: { text: 'old note\nBTC looked up' }
    })

    expect(invoke.calls).toHaveLength(1)
    expect(invoke.calls[0]).toMatchObject({
      kind: 'tool', name: 'lookup', trigger: 'tool',
      caller: { id: MEMBER, role: 'member' },
      input: { symbol: 'BTC' },
      budget: { depth: 1 },
      deadlineMs: 20_000
    })
    expect((invoke.calls[0]!.deployment as { id: string }).id).toBe(DEPLOYMENT_ID)

    const run = loop.runs[0]!
    expect(run.maxRounds).toBe(3) // manifest permissions.ai.maxRounds caps the request's 99
    expect(run.maxTokens).toBe(777)
    const names = (run.clientTools as { name: string }[]).map((t) => t.name)
    expect(names).toContain('lookup')
    expect(names).toContain('memory_write')
    expect(names).toContain('emit_signal')
    expect(names).not.toContain('market_history')
    const lookup = (run.clientTools as { name: string; input_schema: unknown }[]).find((t) => t.name === 'lookup')!
    expect(lookup.input_schema).toEqual({ type: 'object', properties: { symbol: { type: 'string' } } })
    expect(gate.opens[0]).toMatchObject({ userId: DEPLOYER, kind: 'widget-app', route: '_wa/ai/agent', rounds: 3 })
    expect(gate.finishes).toHaveLength(1)
    const docs = rowsIn(fake.db, 'user_docs')
    expect(docs).toHaveLength(1)
    expect(docs[0]!.data).toMatchObject({ kind: 'widget-app', usage: { inputTokens: 150, outputTokens: 30 } })
    expect((docs[0]!.data as { label: string }).label).toMatch(/· ai\.agent$/)
  })

  it('built-in sets need their connection; an unknown tool is refused before the gate', async () => {
    expect((await agent({ instructions: 'x', tools: ['db'] })).envelope.error.code).toBe('badRequest')
    expect((await agent({ instructions: 'x', tools: ['db'], connections: { db: 'conn-9' } })).status).toBe(403)
    expect((await agent({ instructions: 'x', tools: ['nope'] })).envelope.error.code).toBe('badRequest')
    expect((await agent({ instructions: 'x', tools: ['trading'], connections: { broker: 'conn-1' } })).status).toBe(403)
    expect(gate.opens).toHaveLength(0)

    const ok = await agent({ instructions: 'x', tools: ['market', 'db'], connections: { db: 'conn-1' } })
    expect(ok.envelope.ok).toBe(true)
    const names = ((loop.runs[0]!.clientTools) as { name: string }[]).map((t) => t.name)
    expect(names).toContain('market_history')
    expect(names).toContain('query_database')
  })

  it('a nested tool invocation (depth 1) may still call ai; depth 2 is refused by the gate', async () => {
    expect((await agent({ instructions: 'x', tools: [] }, { b: { calls: 10, ai: 1, depth: 1 } })).envelope.ok).toBe(true)
    expect((await agent({ instructions: 'x', tools: [] }, { b: { calls: 10, ai: 1, depth: 2 } })).status).toBe(403)
  })

  it('402 pauses the deployment with code credits', async () => {
    gate.refuse = { statusCode: 402 }
    const r = await agent({ instructions: 'x', tools: [] })
    expect(r.envelope.error.code).toBe('credits')
    expect(rowsIn(fake.db, 'widget_app_deployments')[0]!.pause_reason).toBe('credits')
    expect(loop.runs).toHaveLength(0)
  })
})
