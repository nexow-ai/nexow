// @vitest-environment node
//
// Trading in a widget's cloud agents needs the OWNER's yes — the auto-trade consent on the
// widget head (WidgetRecord.autoTrade), given behind the trade & risk warning — on top of
// the author's `permissions.trading.unattended`. Without it the trading set is withheld and
// the agent is told so. A declared agent (app.json `agents`) gets its team as consult
// tools (a consulted sibling never trades), its memory in `_agents`, and a run row; every
// order a cloud agent places is a Notices row naming the widget.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { makeFakeDb, rowsIn } from './fakeAppDb'
import { DEPLOYER, MEMBER, deploymentRow, installSigningKey, makeWaEvent, manifest, mintToken } from './waHarness'
import { TRADING_OFF_NOTE } from '~~/server/utils/widgetApps/agentLoop'

const fake = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./fakeAppDb').makeFakeDb> }))
vi.mock('#supabase/server', () => ({ serverSupabaseServiceRole: () => fake.db.client }))

vi.mock('~~/server/utils/billing/credits', () => ({
  estimateTokens: (chars: number) => Math.ceil(chars / 4),
  openCreditGateForUser: vi.fn(async () => ({ cappedMaxTokens: 1000, async finish() {} }))
}))
vi.mock('@anthropic-ai/sdk', () => ({ default: class {} }))
vi.mock('~~/server/utils/pushSender', () => ({ pushToUser: vi.fn(async () => ({ sent: 1 })) }))

type LoopOpts = { system: Array<{ text: string }> | string; clientTools: Array<{ name: string }>; executeTool: (n: string, i: Record<string, unknown>, id: string) => Promise<{ content: string }>; onEvent: (e: unknown) => void; onUsage: (u: unknown) => void }
const loop = vi.hoisted(() => ({
  runs: [] as LoopOpts[],
  script: null as null | ((opts: LoopOpts, nth: number) => Promise<void>)
}))
vi.mock('~/copilot/copilotAgentLoop', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/copilot/copilotAgentLoop')>()),
  runCopilotAgentLoop: vi.fn(async (opts: LoopOpts) => {
    const nth = loop.runs.push(opts) - 1
    opts.onUsage({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 })
    await loop.script?.(opts, nth)
    opts.onEvent({ kind: 'text-delta', blockKey: 'b', delta: `report ${nth}` })
  })
}))

const trades = vi.hoisted(() => ({ onTrade: null as null | ((t: unknown) => Promise<void>) }))
vi.mock('~~/server/utils/agentData', () => ({
  makeServerDataExecutor: (_db: unknown, _u: unknown, _s: unknown, opts: { onTrade?: (t: unknown) => Promise<void> } = {}) => {
    trades.onTrade = opts.onTrade ?? null
    return async (name: string) => ({ content: `builtin ${name}` })
  }
}))

let body: unknown = {}
vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  readRawBody: vi.fn(async () => JSON.stringify(body))
}))
process.env.NUXT_OPENROUTER_API_KEY = 'test-key'

const agentRoute = (await import('~~/server/routes/_wa/ai/agent.post')).default as unknown as (e: unknown) => Promise<any>

const TRADING_MANIFEST = manifest({
  permissions: { connections: ['conn-1'], ai: { maxRounds: 3 }, notify: true, trading: { unattended: true, maxOrdersPerRun: 2 } },
  agents: {
    analyst: { name: 'Analyst', instructions: 'Read the market.', tools: ['market'] },
    trader: { name: 'Trader', instructions: 'Decide and trade.', tools: ['market', 'trading'], consults: ['analyst'], connections: { broker: 'conn-1' }, schedule: '15m' }
  }
})

async function agent(req: unknown) {
  body = { req }
  const { event } = makeWaEvent(await mintToken({ t: 'job', c: null, r: 'owner', b: { calls: 10, ai: 1, depth: 0 } }))
  return agentRoute(event)
}
function toolNames(opts: LoopOpts): string[] {
  return opts.clientTools.map((t) => t.name)
}
function systemText(opts: LoopOpts): string {
  return typeof opts.system === 'string' ? opts.system : opts.system.map((b) => b.text).join('')
}
function consent(at: number | null) {
  rowsIn(fake.db, 'user_docs').push({
    user_id: DEPLOYER, collection: 'widget', doc_id: 'widget-1', deleted: false,
    data: { widgetId: 'widget-1', meta: { title: 'BTC Desk' }, ...(at ? { autoTrade: { at } } : {}) }
  })
}

beforeEach(() => {
  fake.db = makeFakeDb(['widget_app_deployments', 'widget_app_signals', 'widget_app_rows', 'widget_app_runs', 'user_docs'])
  rowsIn(fake.db, 'widget_app_deployments').push(deploymentRow({ manifest: TRADING_MANIFEST }))
  fake.db.rpc.widget_app_usage_bump = () => null
  fake.db.rpc.widget_app_rows_put = (args) => ({ id: args.p_id, ...(args.p_data as object) })
  installSigningKey()
  loop.runs = []
  loop.script = null
  trades.onTrade = null
})

describe('cloud trading needs the owner’s auto-trade consent', () => {
  it('withholds the trading set and says so when the widget has no consent', async () => {
    consent(null)
    const r = await agent({ instructions: 'trade', tools: ['trading'], connections: { broker: 'conn-1' } })
    expect(r.ok).toBe(true)
    expect(r.result.tradingOff).toBe(true)
    expect(toolNames(loop.runs[0]!)).not.toContain('place_order')
    expect(systemText(loop.runs[0]!)).toContain(TRADING_OFF_NOTE)
  })

  it('offers the order tools once the owner allowed auto-trading', async () => {
    consent(Date.now())
    const r = await agent({ instructions: 'trade', tools: ['trading'], connections: { broker: 'conn-1' } })
    expect(r.result.tradingOff).toBeUndefined()
    expect(toolNames(loop.runs[0]!)).toContain('place_order')
  })

  it('every cloud order is a Notices row naming the widget (and the agent)', async () => {
    consent(Date.now())
    loop.script = async () => {
      await trades.onTrade!({ action: 'order', venue: 'binance', symbol: 'BTCUSDT', side: 'buy', units: 0.01, result: { status: 'filled', instrument: 'BTCUSDT', units: 0.01, price: 64000 } })
    }
    await agent({ agent: 'trader' })
    const notice = rowsIn(fake.db, 'user_docs').find((d) => d.collection === 'notice')
    expect(notice).toBeTruthy()
    expect(notice!.origin).toBe('server:widget-app')
    expect(notice!.data).toMatchObject({ kind: 'alert', source: 'trading', title: 'BTC Desk · Trader: BUY 0.01 BTCUSDT' })
    expect(notice!.data.meta).toMatchObject({ widgetId: 'widget-1', cloud: true, auto: true, venue: 'binance', status: 'filled' })
  })
})

describe('declared agents', () => {
  it('runs the trader with its team; the consulted analyst never trades; a run row and memory are kept', async () => {
    consent(Date.now())
    loop.script = async (opts, nth) => {
      if (nth !== 0) return // the analyst, consulted
      expect(toolNames(opts)).toEqual(expect.arrayContaining(['place_order', 'consult_analyst']))
      const answer = await opts.executeTool('consult_analyst', { question: 'trend?' }, 'tu-1')
      expect(answer.content).toBe('report 1')
      await opts.executeTool('memory_write', { mode: 'replace', text: 'bought the dip' }, 'tu-2')
    }
    const r = await agent({ agent: 'trader' })
    expect(r.ok).toBe(true)
    expect(r.result).toMatchObject({ agent: 'trader', tradingOff: false })

    const analyst = loop.runs[1]!
    expect(toolNames(analyst)).not.toContain('place_order')
    expect(toolNames(analyst).some((n) => n.startsWith('consult_'))).toBe(false)
    expect(systemText(analyst)).toContain('Read the market.')

    const run = rowsIn(fake.db, 'widget_app_runs').at(-1)!
    expect(run).toMatchObject({ trigger: 'agent', name: 'trader', status: 'ok', deployer_id: DEPLOYER })
    expect(run.summary).toContain('report 0')
    const put = fake.db.rpcCalls.find((c) => c.fn === 'widget_app_rows_put')!
    expect(put.args).toMatchObject({ p_collection: '_agents', p_id: 'trader', p_data: { text: 'bought the dip' } })
  })

  it('an agent\'s notify signal reaches the owner in Notices, not just a signal row', async () => {
    consent(null)
    loop.script = async (opts, nth) => {
      if (nth === 0) await opts.executeTool('emit_signal', { topic: 'breakout', payload: { symbol: 'BTC', price: 70000 } }, 'tu-9')
    }
    await agent({ agent: 'trader' })
    expect(rowsIn(fake.db, 'widget_app_signals')[0]).toMatchObject({ topic: 'breakout', delivery: 'notify' })
    const notice = rowsIn(fake.db, 'user_docs').find((d) => d.collection === 'notice')!
    expect(notice.data).toMatchObject({ kind: 'alert', source: 'widget-app', title: 'BTC Desk · Trader: breakout', description: 'symbol: BTC, price: 70000' })
  })

  it('refuses an agent the manifest does not declare', async () => {
    const r = await agent({ agent: 'ghost' })
    expect(r.ok).toBe(false)
    expect(r.error.message).toMatch(/no agent named "ghost"/)
    expect(loop.runs).toHaveLength(0)
  })
})

describe('the github tool set', () => {
  it('needs a declared connection, offers its three tools, and opens the owner\'s connection', async () => {
    const refused = await agent({ instructions: 'triage', tools: ['github'] })
    expect(refused.error.message).toMatch(/needs connections\.github/)
    const undeclared = await agent({ instructions: 'triage', tools: ['github'], connections: { github: 'other' } })
    expect(undeclared.ok).toBe(false)
    expect(loop.runs).toHaveLength(0)

    let answer = ''
    loop.script = async (opts) => { answer = (await opts.executeTool('github_api', { path: '/user' }, 'tu-1')).content }
    const r = await agent({ instructions: 'triage', tools: ['github'], connections: { github: 'conn-1' } })
    expect(r.ok).toBe(true)
    expect(toolNames(loop.runs[0]!)).toEqual(expect.arrayContaining(['github_tools', 'github_call', 'github_api']))
    // No such connection is stored in this fake: the agent reads why instead of the run failing.
    expect(answer).toMatch(/^Error: /)
  })

  it('an agent without the set has none of them', async () => {
    await agent({ instructions: 'look', tools: ['market'] })
    expect(toolNames(loop.runs[0]!).some((n) => n.startsWith('github_'))).toBe(false)
  })
})

void MEMBER
