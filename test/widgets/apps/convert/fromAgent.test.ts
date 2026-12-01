// @vitest-environment node
//
// Agent → app widget: the manifest reflects the harness (cadence → job, grants → tool
// sets, AI grant, trading opt-in, connections) and the generated backend is executed
// against a stub ctx — run loop, memory upsert, runs log + cap, the emit_signal tool.

import { describe, it, expect } from 'vitest'
import { makeAgent, type Agent } from '~/agents/contract'
import { buildDeploySpec } from '~/agents/deployContract'
import { composeAgentSystemPrompt } from '~/agents/runContract'
import { parseManifest, validateManifest } from '~/widgets/apps/manifest'
import { BACKEND_ENTRY, ENTRY_PATH, MANIFEST_PATH, validateFiles } from '~/widgets/files'
import { hashWidgetFiles } from '~/widgets/db/codeHash'
import {
  AGENT_RUNS_KEPT,
  LEGACY_AGENT_DOC_PATH,
  MEMORY_EMPTY_SENTENCE,
  agentToolNames,
  fromAgent
} from '~/widgets/apps/convert/fromAgent'
import { README_PATH } from '~/widgets/apps/convert/fromBot'
import { assertRenderParses, loadBackend, stubCtx } from './harness'

const AGENT_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'

/** The full harness: trading unattended, memory, every server-safe grant. */
function fullAgent(): Agent {
  const a = makeAgent(AGENT_ID, 'Scout', 1, 1000)
  a.spec.instructions = 'Watch BTC and report anything unusual.'
  a.spec.harness.model = { enabled: true, model: 'claude-haiku-4-5' }
  a.spec.harness.memory = { enabled: true, note: 'scout' }
  a.spec.harness.skills = { enabled: true, items: ['chart reading', 'risk sizing'] }
  a.spec.harness.knowledge = { enabled: true, note: 'BTC trades 24/7.' }
  a.spec.harness.triggers = { enabled: true, cadence: '1h' }
  a.spec.harness.tools = {
    enabled: true,
    grants: { web: true, market: true, account: true, db: true, vector: true, social: true, widgets: true, signals: true, trading: true },
    unattendedTrading: true,
    maxOrdersPerRun: 3,
    dbConnectionId: 'conn-pg',
    brokerConnectionId: 'conn-oanda'
  }
  return a
}

const fileOf = (files: { path: string; code: string }[], path: string) => files.find((f) => f.path === path)!.code

describe('fromAgent — manifest', () => {
  it('full harness: job, ai, connections, trading, collections, api, tools, legacy', () => {
    const agent = fullAgent()
    const out = fromAgent({ agentId: AGENT_ID, agent, deploy: null, deployment: { enabled: true, pauseReason: null } })
    expect(validateFiles(out.files)).toBeNull()
    expect(validateManifest(out.manifest).ok).toBe(true)
    expect(out.files.map((f) => f.path).sort()).toEqual([ENTRY_PATH, MANIFEST_PATH, BACKEND_ENTRY, LEGACY_AGENT_DOC_PATH, README_PATH].sort())

    const m = out.manifest
    expect(m.name).toBe('Scout')
    expect(m.slug).toBe('agent-0a1b2c3d')
    expect(m.jobs).toEqual({ run: { schedule: '1h' } })
    expect(m.permissions?.ai).toEqual({ models: ['anthropic/claude-haiku-5.5'], webSearch: true, maxRounds: 8 })
    expect(m.permissions?.connections).toEqual(['conn-pg', 'conn-oanda'])
    expect(m.permissions?.trading).toEqual({ unattended: true, maxOrdersPerRun: 3 })
    expect(m.permissions?.notify).toBe(true)
    expect(m.collections).toEqual({
      memory: { read: 'members', schema: { text: 'string', updatedAt: 'number' } },
      runs: { read: 'members', schema: { at: 'number', status: 'string', summary: 'string' } }
    })
    expect(m.api).toEqual({ 'run-now': { method: 'POST', auth: 'owner' }, recent: { method: 'GET', auth: 'owner' } })
    expect(m.tools?.emit_signal?.input).toEqual({ topic: 'string', payload: 'json', delivery: 'string' })
    expect(m.legacy).toMatchObject({ kind: 'agent', id: AGENT_ID, cadence: '1h', enabled: true })
    expect(out.legacyTopic).toBe(`agent:${AGENT_ID}`)

    const parsed = parseManifest(fileOf(out.files, MANIFEST_PATH))
    expect(parsed.ok).toBe(true)
    expect(parsed.manifest).toEqual(m)
    expect(JSON.parse(fileOf(out.files, LEGACY_AGENT_DOC_PATH))).toEqual({ agent, deploy: buildDeploySpec(agent) })
  })

  it('manual cadence → no jobs, api only', () => {
    const agent = makeAgent(AGENT_ID, 'Clerk', 0, 1)
    const out = fromAgent({ agentId: AGENT_ID, agent, deploy: null })
    expect(out.manifest.jobs).toBeUndefined()
    expect(out.manifest.api?.['run-now']).toBeDefined()
    expect(out.manifest.permissions?.connections).toBeUndefined()
    expect(out.manifest.permissions?.trading).toBeUndefined()
    expect(out.manifest.permissions?.ai).toEqual({ models: ['anthropic/claude-haiku-5.5'], webSearch: false, maxRounds: 8 })
    expect(validateManifest(out.manifest).ok).toBe(true)
  })

  it('uses the deploy snapshot over the live doc when given one', () => {
    const agent = fullAgent()
    const deploy = { ...buildDeploySpec(agent), cadence: '4h' as const, name: 'Scout (deployed)' }
    const out = fromAgent({ agentId: AGENT_ID, agent, deploy })
    expect(out.manifest.jobs).toEqual({ run: { schedule: '4h' } })
    expect(out.title).toBe('Scout (deployed)')
  })

  it('is deterministic', () => {
    const a = fromAgent({ agentId: AGENT_ID, agent: fullAgent(), deploy: null })
    const b = fromAgent({ agentId: AGENT_ID, agent: fullAgent(), deploy: null })
    expect(hashWidgetFiles(a.files)).toBe(hashWidgetFiles(b.files))
  })
})

describe('agentToolNames — grants → tool sets (the deployed-mode rules of allowedCopilotNames)', () => {
  it('full grants with connections and unattended trading', () => {
    expect(agentToolNames(buildDeploySpec(fullAgent()).tools)).toEqual(['market', 'account', 'db', 'trading', 'emit_signal'])
  })

  it('db/account/trading need their connection; trading needs the opt-in; signals gate emit_signal', () => {
    const a = fullAgent()
    a.spec.harness.tools = { enabled: true, grants: { market: true, account: true, db: true, trading: true, signals: false }, unattendedTrading: false }
    expect(agentToolNames(buildDeploySpec(a).tools)).toEqual(['market'])
    a.spec.harness.tools = { enabled: true, grants: { market: false, trading: true, signals: true }, unattendedTrading: true, brokerConnectionId: 'b' }
    expect(agentToolNames(buildDeploySpec(a).tools)).toEqual(['trading', 'emit_signal'])
  })
})

describe('fromAgent — the backend, executed', () => {
  function load(agent: Agent = fullAgent()) {
    const out = fromAgent({ agentId: AGENT_ID, agent, deploy: null })
    return { out, mod: loadBackend(fileOf(out.files, BACKEND_ENTRY)) }
  }

  it('exports the declared job, routes and tool; the frontend parses', () => {
    const { out, mod } = load()
    expect(typeof mod.jobs?.run).toBe('function')
    expect(typeof mod.api?.['run-now']).toBe('function')
    expect(typeof mod.api?.recent).toBe('function')
    expect(typeof mod.tools?.emit_signal).toBe('function')
    assertRenderParses(fileOf(out.files, ENTRY_PATH))
    expect(fileOf(out.files, ENTRY_PATH)).toContain("ctx.backend.call('run-now')")
    expect(fileOf(out.files, ENTRY_PATH)).toContain("ctx.on('agent:' + CFG.agentId")
  })

  it('a run calls ctx.ai.agent with the baked prompt, tools and memory, then logs the run', async () => {
    const agent = fullAgent()
    const { mod } = load(agent)
    const stub = stubCtx({
      legacyId: AGENT_ID,
      name: 'Scout',
      rows: { memory: [{ id: 'main', text: 'BTC was 60k yesterday', updatedAt: 1 }] },
      agent: async () => ({ text: 'All quiet.', rounds: 2, usage: {}, memory: { text: 'BTC was 60k yesterday; quiet today' } })
    })
    const run = await mod.jobs!.run!(stub.ctx) as Record<string, unknown>
    expect(run).toMatchObject({ kind: 'job', status: 'ok', summary: 'All quiet.', rounds: 2 })

    const req = stub.calls.find((c) => c.method === 'ai.agent')!.args[0] as Record<string, unknown>
    expect(req.model).toBe('anthropic/claude-haiku-5.5')
    expect(req.tools).toEqual(['market', 'account', 'db', 'trading', 'emit_signal'])
    expect(req.maxRounds).toBe(8)
    expect(req.maxOrdersPerRun).toBe(3)
    expect(req.skills).toEqual(['chart reading', 'risk sizing'])
    expect(req.memory).toEqual({ text: 'BTC was 60k yesterday' })
    // The prompt is composeAgentSystemPrompt's non-interactive text with the live memory folded in.
    const expected = composeAgentSystemPrompt(agent, { interactive: false, memoryText: 'BTC was 60k yesterday', cfg: buildDeploySpec(agent).tools })
    expect(req.instructions).toBe(expected)
    expect(String(req.instructions)).not.toContain(MEMORY_EMPTY_SENTENCE)

    // memory written back as the single 'main' row; the run logged
    expect(stub.rows.memory).toEqual([{ id: 'main', text: 'BTC was 60k yesterday; quiet today', updatedAt: expect.any(Number) }])
    expect(stub.rows.runs).toHaveLength(1)
    expect(stub.rows.runs![0]).toMatchObject({ kind: 'job', status: 'ok', summary: 'All quiet.' })
  })

  it('run-now is a manual run; recent lists the newest runs', async () => {
    const { mod } = load()
    const stub = stubCtx({ legacyId: AGENT_ID, name: 'Scout', rows: { runs: [{ id: 'r1', at: 5, status: 'ok', summary: 'old' }] } })
    const run = await mod.api!['run-now']!({ method: 'POST' }, stub.ctx) as Record<string, unknown>
    expect(run.kind).toBe('manual')
    const recent = await mod.api!.recent!({ method: 'GET' }, stub.ctx) as { runs: Record<string, unknown>[] }
    expect(recent.runs.map((r) => r.summary)).toEqual(['done', 'old'])
  })

  it('a failing loop is recorded as an error run, not thrown', async () => {
    const { mod } = load()
    const stub = stubCtx({ legacyId: AGENT_ID, name: 'Scout', agent: async () => { throw new Error('402 credits') } })
    const run = await mod.jobs!.run!(stub.ctx) as Record<string, unknown>
    expect(run).toMatchObject({ status: 'error', summary: '402 credits' })
    expect(stub.rows.runs![0]).toMatchObject({ status: 'error' })
  })

  it(`caps the runs collection at ${AGENT_RUNS_KEPT}`, async () => {
    const { mod } = load()
    const runs = Array.from({ length: AGENT_RUNS_KEPT + 4 }, (_, i) => ({ id: `r${i}`, at: i, status: 'ok', summary: String(i) }))
    const stub = stubCtx({ legacyId: AGENT_ID, name: 'Scout', rows: { runs } })
    await mod.jobs!.run!(stub.ctx)
    expect(stub.rows.runs).toHaveLength(AGENT_RUNS_KEPT)
    // the oldest went, the newest (this run) stayed
    expect(stub.rows.runs!.some((r) => r.id === 'r0')).toBe(false)
    expect(stub.rows.runs!.some((r) => r.summary === 'done')).toBe(true)
  })

  it('memory off: no memory read, no memory in the request, nothing written', async () => {
    const agent = fullAgent()
    agent.spec.harness.memory = { enabled: false }
    const { mod } = load(agent)
    const stub = stubCtx({ legacyId: AGENT_ID, name: 'Scout', agent: async () => ({ text: 'x', rounds: 1, memory: { text: 'should be ignored' } }) })
    await mod.jobs!.run!(stub.ctx)
    expect(stub.calls.some((c) => c.method === 'db.get')).toBe(false)
    const req = stub.calls.find((c) => c.method === 'ai.agent')!.args[0] as Record<string, unknown>
    expect(req.memory).toBeUndefined()
    expect(stub.rows.memory).toBeUndefined()
  })

  it('emit_signal: bus → ctx.emit on agent:<id>; notify → ctx.notify with the collapse tag', async () => {
    const { mod } = load()
    const stub = stubCtx({ legacyId: AGENT_ID, name: 'Scout' })
    await mod.tools!.emit_signal!({ topic: 'price-alert', payload: { symbol: 'BTC', price: 61000 }, delivery: 'bus' }, stub.ctx)
    expect(stub.calls[0]).toEqual({ method: 'emit', args: [`agent:${AGENT_ID}`, { topic: 'price-alert', symbol: 'BTC', price: 61000 }] })

    const res = await mod.tools!.emit_signal!({ topic: 'daily-digest', payload: { note: 'quiet' } }, stub.ctx)
    expect(res).toEqual({ ok: true, delivery: 'notify', topic: 'daily-digest' })
    const notice = stub.calls[1]!.args[0] as Record<string, unknown>
    expect(stub.calls[1]!.method).toBe('notify')
    expect(notice).toMatchObject({ title: 'Scout', tag: `agent:${AGENT_ID}`, body: 'daily-digest — note: quiet', data: { topic: 'daily-digest', note: 'quiet' } })
  })
})
