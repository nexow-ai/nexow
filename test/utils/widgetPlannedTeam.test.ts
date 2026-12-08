// @vitest-environment node
//
// The front door and its planned team inside the build loop. Requests are routed by what they
// are, because the agents run concurrently and a sequential script could not describe them.
import { describe, it, expect } from 'vitest'
import { LoopYield, runWidgetToolLoop, WIDGET_CHAT_TOOLS, type AnthropicLike, type LoopCheckpoint, type WidgetToolLoopOptions } from '~/codegen/widgetToolLoop'
import { PLANNER_MODEL, SUBMIT_PLAN_TOOL } from '~/codegen/turnPlanner'
import type { WidgetFile } from '~/widgets/files'

type Turn = { text?: string[]; content?: unknown[]; usage?: unknown; delayMs?: number }

const plan = {
  title: 'BTC desk',
  contract: 'lib/chart.js exports drawChart(el, rows)',
  agents: [
    { title: 'Chart', files: ['lib/chart.js'], brief: 'Draw the chart.' },
    { title: 'Shell', files: ['index.js'], brief: 'Mount everything.' }
  ]
}

function routed(script: { planner?: Turn; builder?: Turn[]; agents?: Record<string, Turn[]> }) {
  const log: { who: string; args: Record<string, unknown>; at: number }[] = []
  let b = 0
  const idx: Record<string, number> = {}
  let clock = 0
  const client = {
    messages: {
      stream(args: Record<string, unknown>) {
        const messages = args.messages as { content: unknown }[]
        const brief = JSON.stringify(messages[1]?.content ?? '')
        let who = 'builder'
        let turn: Turn
        if (args.model === PLANNER_MODEL) {
          who = 'planner'
          turn = script.planner ?? {}
        } else if (brief.includes('BUILD agent of the widget builder')) {
          who = /FILES YOU OWN[^-]*- ([^\s\\]+)/.exec(brief)?.[1] ?? '?'
          idx[who] = (idx[who] ?? 0) + 1
          turn = script.agents?.[who]?.[idx[who]! - 1] ?? { text: ['report'] }
        } else {
          turn = script.builder?.[b++] ?? { text: ['Done.'] }
        }
        log.push({ who, args, at: clock++ })
        const handlers: Record<string, ((...a: unknown[]) => void)[]> = {}
        const stream = {
          on(event: string, cb: (...a: unknown[]) => void) {
            ;(handlers[event] ??= []).push(cb)
            return stream
          },
          finalMessage: async () => {
            await Promise.resolve()
            for (const cb of handlers.streamEvent ?? []) cb({ type: 'message_start' })
            for (const d of turn.text ?? []) for (const cb of handlers.text ?? []) cb(d)
            if (turn.delayMs) await new Promise((r) => setTimeout(r, turn.delayMs))
            return { content: turn.content ?? (turn.text?.length ? [{ type: 'text', text: turn.text.join('') }] : []), usage: turn.usage, stop_reason: 'end_turn' }
          }
        }
        return stream
      }
    }
  } as unknown as AnthropicLike
  return { client, log }
}

const write = (path: string) => ({ type: 'tool_use', id: `w-${path}`, name: 'write_file', input: { path, content: 'x' } })

function opts(client: AnthropicLike, extra: Partial<WidgetToolLoopOptions> = {}): WidgetToolLoopOptions {
  return {
    client,
    model: 'claude-sonnet-4-6',
    maxTokens: 64_000,
    system: 's',
    userContent: '',
    history: [{ role: 'user', content: [{ type: 'text', text: 'stable' }] }, { role: 'user', content: 'build a desk' }],
    tools: WIDGET_CHAT_TOOLS,
    maxRounds: 10,
    executeTool: async () => 'wrote it',
    onDelta: () => {},
    agents: { deadlineAt: Date.now() + 600_000 },
    planner: { userText: 'build a desk', files: [{ path: 'index.js', code: '' }], greenfield: true, billingModel: 'claude-sonnet-4-6' },
    ...extra
  }
}

const plannerWithPlan: Turn = {
  text: ['Building a desk.'],
  content: [{ type: 'text', text: 'Building a desk.' }, { type: 'tool_use', id: 'p', name: SUBMIT_PLAN_TOOL.name, input: plan }]
}
const lastMessage = (args: Record<string, unknown>) => JSON.stringify((args.messages as unknown[]).at(-1))

describe('the front door', () => {
  it('starts the team with no builder round first, then hands the builder the reports', async () => {
    const { client, log } = routed({
      planner: plannerWithPlan,
      agents: { 'lib/chart.js': [{ content: [write('lib/chart.js')] }, { text: ['chart report'] }], 'index.js': [{ content: [write('index.js')] }, { text: ['shell report'] }] }
    })
    const acks: string[] = []
    const plans: unknown[] = []
    const out = await runWidgetToolLoop(opts(client, { onAck: (d) => acks.push(d), onPlan: (p) => plans.push(p) }))

    expect(acks.join('')).toBe('Building a desk.')
    expect(plans).toHaveLength(1)
    expect(log[0]!.who).toBe('planner')
    const builderFirst = log.findIndex((c) => c.who === 'builder')
    expect(log.slice(1, builderFirst).map((c) => c.who).sort()).toEqual(['index.js', 'index.js', 'lib/chart.js', 'lib/chart.js'])
    expect(lastMessage(log[builderFirst]!.args)).toContain('chart report')
    expect(lastMessage(log[builderFirst]!.args)).toContain('shell report')
    expect(out).toBe('Done.')
  })

  it('lets the agents write on a new widget, where the builder itself is held to set_design', async () => {
    // A build agent may not call set_design, so holding its lane to the builder's design gate
    // refused every write it made: a planned team on a new widget wrote nothing at all.
    const { client } = routed({
      planner: plannerWithPlan,
      agents: { 'lib/chart.js': [{ content: [write('lib/chart.js')] }, { text: ['chart report'] }], 'index.js': [{ content: [write('index.js')] }, { text: ['shell report'] }] }
    })
    const written: { path: unknown, agent: unknown }[] = []
    const refused: string[] = []
    await runWidgetToolLoop(opts(client, {
      requireDesign: true,
      executeTool: async (name, input, ctx) => {
        if (name === 'write_file') written.push({ path: input.path, agent: (ctx as { agent?: string } | undefined)?.agent })
        return 'wrote it'
      },
      onToolEnd: (e) => { if (!e.ok) refused.push(`${e.name}: ${e.result}`) }
    }))

    expect(refused).toEqual([])
    expect(written.map((w) => w.path).sort()).toEqual(['index.js', 'lib/chart.js'])
    expect(written.every((w) => typeof w.agent === 'string')).toBe(true)
  })

  it('takes the plan\'s contract as the design: the builder fixes seams after the team without set_design', async () => {
    // The builder used to be refused every edit after the team, call set_design, then send
    // the same edits again: one paid round for nothing.
    const edit = { type: 'tool_use', id: 'e1', name: 'edit_file', input: { path: 'index.js', old_string: 'a', new_string: 'b' } }
    const { client } = routed({
      planner: plannerWithPlan,
      builder: [{ content: [edit] }, { text: ['Done.'] }],
      agents: { 'lib/chart.js': [{ content: [write('lib/chart.js')] }, { text: ['chart report'] }], 'index.js': [{ content: [write('index.js')] }, { text: ['shell report'] }] }
    })
    const refused: string[] = []
    const edited: unknown[] = []
    await runWidgetToolLoop(opts(client, {
      requireDesign: true,
      executeTool: async (name, input) => { if (name === 'edit_file') edited.push(input.path); return 'ok' },
      onToolEnd: (e) => { if (!e.ok) refused.push(`${e.name}: ${e.result}`) }
    }))

    expect(refused).toEqual([])
    expect(edited).toEqual(['index.js'])
  })

  it('keeps the design settled when a slice resumes after the team', async () => {
    let cp: LoopCheckpoint | null = null
    const first = routed({
      planner: plannerWithPlan,
      agents: { 'lib/chart.js': [{ content: [write('lib/chart.js')] }, { text: ['r'] }], 'index.js': [{ content: [write('index.js')] }, { text: ['r'] }] }
    })
    await expect(runWidgetToolLoop(opts(first.client, {
      requireDesign: true,
      slice: { shouldYield: () => true, onCheckpoint: (c) => { cp = c } }
    }))).rejects.toBeInstanceOf(LoopYield)
    expect(cp).not.toBeNull()

    const edit = { type: 'tool_use', id: 'e1', name: 'edit_file', input: { path: 'index.js', old_string: 'a', new_string: 'b' } }
    const second = routed({ builder: [{ content: [edit] }, { text: ['Done.'] }] })
    const refused: string[] = []
    await runWidgetToolLoop(opts(second.client, {
      requireDesign: true,
      slice: { resume: cp! },
      onToolEnd: (e) => { if (!e.ok) refused.push(`${e.name}: ${e.result}`) }
    }))
    expect(refused).toEqual([])
  })

  it('never mixes the acknowledgement into the builder\'s reply', async () => {
    const { client } = routed({ planner: { text: ['On it.'], content: [{ type: 'text', text: 'On it.' }] }, builder: [{ text: ['The answer.'] }] })
    const deltas: string[] = []
    const out = await runWidgetToolLoop(opts(client, { onDelta: (d) => deltas.push(d), onAck: () => {} }))
    expect(deltas.join('')).toBe('The answer.')
    expect(out).toBe('The answer.')
  })

  it('gives every agent the same contract, outside its task', async () => {
    const { client, log } = routed({ planner: plannerWithPlan })
    await runWidgetToolLoop(opts(client))
    const briefs = log.filter((c) => c.who === 'lib/chart.js' || c.who === 'index.js').map((c) => JSON.stringify(c.args.messages))
    expect(briefs.length).toBe(2)
    for (const b of briefs) expect(b).toContain('SHARED CONTRACT')
    for (const b of briefs) expect(b).toContain(plan.contract)
  })

  it('starts the rest of the team only after the first agent\'s first byte, so one writes the cache', async () => {
    const { client, log } = routed({ planner: plannerWithPlan, agents: { 'lib/chart.js': [{ text: ['first'], delayMs: 5 }] } })
    const order: string[] = []
    await runWidgetToolLoop(opts(client, { onAgent: (e) => { if (e.state === 'working') order.push(e.id) } }))
    expect(order).toEqual(['plan~1', 'plan~2'])
    expect(log[1]!.who).toBe('lib/chart.js')
    expect(log[2]!.who).toBe('index.js')
  })

  it('names the team and its titles on the lanes, and stamps when each really started', async () => {
    const { client } = routed({ planner: plannerWithPlan })
    const working: { team?: string; title?: string; at?: number }[] = []
    await runWidgetToolLoop(opts(client, { onAgent: (e) => { if (e.state === 'working') working.push(e) } }))
    expect(working.map((w) => w.team)).toEqual(['plan', 'plan'])
    expect(working.map((w) => w.title)).toEqual(['Chart', 'Shell'])
    expect(working.every((w) => typeof w.at === 'number')).toBe(true)
  })

  it.each<[string, Turn]>([
    ['a model that plans nothing', { text: ['On it.'], content: [{ type: 'text', text: 'On it.' }] }],
    ['an invalid plan', { content: [{ type: 'tool_use', id: 'p', name: SUBMIT_PLAN_TOOL.name, input: { ...plan, agents: [plan.agents[0]] } }] }]
  ])('falls through to the builder on %s', async (_label, planner) => {
    const { client, log } = routed({ planner })
    const out = await runWidgetToolLoop(opts(client))
    expect(log.map((c) => c.who)).toEqual(['planner', 'builder'])
    expect(out).toBe('Done.')
  })

  it('leaves a turn the balance cannot pay a team for with the builder', async () => {
    const { client, log } = routed({ planner: plannerWithPlan })
    await runWidgetToolLoop(opts(client, { agents: { deadlineAt: Date.now() + 600_000, outputLeft: () => 10_000 } }))
    expect(log.map((c) => c.who)).toEqual(['planner', 'builder'])
  })

  it('never fans out on existing code: the builder has read it, the planner has not', async () => {
    const files: WidgetFile[] = [{ path: 'index.js', code: 'export default 1' }]
    const { client, log } = routed({ planner: plannerWithPlan })
    await runWidgetToolLoop(opts(client, { planner: { userText: 'change it', files, greenfield: false, billingModel: 'claude-sonnet-4-6' } }))
    expect(log.some((c) => c.who === 'index.js' || c.who === 'lib/chart.js')).toBe(false)
    expect(log.find((c) => c.who === 'planner')!.args).not.toHaveProperty('tools')
  })

  it.each<[string, Partial<WidgetToolLoopOptions>]>([
    ['plan mode', { plan: true }],
    ['a tight budget', { maxTokens: 8_000 }],
    ['attachments it would not see', { history: [{ role: 'user', content: 'stable' }, { role: 'user', content: [{ type: 'image', source: {} }, { type: 'text', text: 'this' }] }] }],
    ['no planner armed (a non-Claude provider)', { planner: undefined }]
  ])('stays out of %s', async (_label, extra) => {
    const { client, log } = routed({ planner: plannerWithPlan })
    await runWidgetToolLoop(opts(client, extra))
    expect(log.map((c) => c.who)).toEqual(['builder'])
  })

  it('bills the planner at the turn\'s rate, attributed to it', async () => {
    const { client } = routed({ planner: { text: ['Ok.'], content: [{ type: 'text', text: 'Ok.' }], usage: { input_tokens: 2_000, output_tokens: 50 } } })
    const usage: { agent?: string }[] = []
    await runWidgetToolLoop(opts(client, { onUsage: (_u, info) => usage.push(info) }))
    expect(usage.some((u) => u.agent === 'planner')).toBe(true)
  })

  it('gives each agent a share of what the turn can pay for, so a team cannot outspend the hold', async () => {
    const { client, log } = routed({ planner: plannerWithPlan })
    await runWidgetToolLoop(opts(client, { agents: { deadlineAt: Date.now() + 600_000, outputLeft: () => 20_000 } }))
    const agents = log.filter((c) => c.who === 'lib/chart.js' || c.who === 'index.js')
    for (const a of agents) expect(a.args.max_tokens).toBeLessThanOrEqual(10_000)
  })

  it('keeps the tool list identical for agents when the builder offers write_api_spec, or they miss its cache', async () => {
    const { client, log } = routed({ planner: plannerWithPlan })
    await runWidgetToolLoop(opts(client, { onApiSpec: () => {} }))
    const names = (who: string) => (log.find((c) => c.who === who)!.args.tools as { name: string }[]).map((t) => t.name)
    expect(names('lib/chart.js')).toContain('write_api_spec')
    expect(names('lib/chart.js')).toEqual(names('builder'))
  })
})

describe('a planned team across slices', () => {
  const sliced = (extra: Partial<NonNullable<WidgetToolLoopOptions['slice']>> = {}) => {
    const saved: LoopCheckpoint[] = []
    return { saved, slice: { onCheckpoint: (cp: LoopCheckpoint) => { saved.push(JSON.parse(JSON.stringify(cp))) }, shouldYield: () => false, ...extra } }
  }

  it('checkpoints after the plan and after each agent, so a dead worker loses only what was running', async () => {
    const { client } = routed({ planner: plannerWithPlan })
    const { saved, slice } = sliced()
    await runWidgetToolLoop(opts(client, { slice }))
    const teams = saved.filter((cp) => cp.team)
    expect(Object.keys(teams[0]!.team!.done)).toEqual([])
    expect(Object.keys(teams.at(-1)!.team!.done).sort()).toEqual(['plan~1', 'plan~2'])
    // Once the handoff is in the tail the team is over, and it must not be replayed.
    const after = saved.find((cp) => !cp.team && cp.tail.length)!
    expect(JSON.stringify(after.tail)).toContain('[Build system, not the user]')
  })

  it('a resume never plans again, and never re-runs a finished agent', async () => {
    const { client, log } = routed({})
    const resume: LoopCheckpoint = {
      v: 1, tail: [], rounds: 0, roundNo: 0, budget: 20, buildBudget: 40, spawned: 0, spawnedBuild: 2, lastTodos: null, lastTurnText: '', probed: [], thoughtBefore: false,
      team: { team: 'plan', plan, done: { 'plan~1': 'chart report' } }
    }
    await runWidgetToolLoop(opts(client, { slice: { resume } }))
    expect(log.map((c) => c.who)).toEqual(['builder'])
    const text = JSON.stringify(log[0]!.args.messages)
    expect(text).toContain('chart report')
    expect(text).toContain('This agent did not finish')
  })

  it('gives an unfinished agent\'s place back for the builder to re-delegate', async () => {
    const { client } = routed({})
    const resume: LoopCheckpoint = {
      v: 1, tail: [], rounds: 0, roundNo: 0, budget: 20, buildBudget: 40, spawned: 0, spawnedBuild: 2, lastTodos: null, lastTurnText: '', probed: [], thoughtBefore: false,
      team: { team: 'plan', plan, done: { 'plan~1': 'chart report' } }
    }
    const { saved, slice } = sliced({ resume })
    const { client: c2 } = routed({ builder: [{ content: [{ type: 'tool_use', id: 't', name: 'set_todos', input: { items: [{ text: 'a', status: 'pending' }] } }] }] })
    await runWidgetToolLoop(opts(c2 ?? client, { slice, onTodo: () => {} }))
    expect(saved[0]!.spawnedBuild).toBe(1)
  })

  it('hands over right after a team that spent the slice\'s share', async () => {
    const { client } = routed({ planner: plannerWithPlan })
    const { slice } = sliced({ shouldYield: () => true })
    await expect(runWidgetToolLoop(opts(client, { slice }))).rejects.toBeInstanceOf(LoopYield)
  })
})

describe('the backend pre-check', () => {
  const tree = (...paths: string[]) => paths.map((path) => ({ path, code: 'x' }))

  it('runs once lint is clean and buys a repair the builder can finish in several calls', async () => {
    const preflight: WidgetFile[][] = []
    let files = tree('index.js', 'app.json', 'backend/index.js')
    const { client, log } = routed({
      builder: [
        { content: [{ type: 'tool_use', id: 'w', name: 'write_file', input: { path: 'backend/index.js', content: 'x' } }] },
        { text: ['Built.'] },
        // The repair reads first, then writes, then is done: every step needs a model call.
        { content: [{ type: 'tool_use', id: 'r', name: 'read_file', input: { path: 'backend/index.js' } }] },
        { content: [{ type: 'tool_use', id: 'w2', name: 'write_file', input: { path: 'backend/index.js', content: 'y' } }] },
        { text: ['Fixed.'] }
      ]
    })
    const out = await runWidgetToolLoop(opts(client, {
      planner: undefined,
      executeTool: async (name) => {
        if (name === 'write_file') files = [...files.slice(0, 2), { path: 'backend/index.js', code: `v${preflight.length}` }]
        return 'ok'
      },
      verify: {
        maxRepairRounds: 2,
        lint: () => [],
        snapshot: () => ({ code: 'x', files }),
        preflight: async (f) => {
          preflight.push(f)
          return preflight.length === 1 ? ['The backend failed to load: boom'] : []
        }
      }
    }))
    expect(preflight).toHaveLength(2)
    expect(JSON.stringify(log[2]!.args.messages)).toContain('boom')
    expect(log.map((c) => c.who)).toHaveLength(5)
    // What the user reads is the build's summary, not the note about the repair.
    expect(out).toBe('Built.')
  })

  it('does not run for a widget with no backend, or while lint has findings', async () => {
    let ran = 0
    const run = async (files: WidgetFile[], lint: string[]) => {
      const { client } = routed({ builder: [{ content: [write('index.js')] }, { text: ['Built.'] }, { text: ['Fixed.'] }] })
      await runWidgetToolLoop(opts(client, {
        planner: undefined,
        verify: { maxRepairRounds: 1, lint: () => lint, snapshot: () => ({ code: 'x', files }), preflight: async () => { ran++; return [] } }
      }))
    }
    await run(tree('index.js'), [])
    await run(tree('index.js', 'app.json', 'backend/index.js'), ['a lint finding'])
    expect(ran).toBe(0)
  })

  it('treats a check that throws as clean: it never blocks a build', async () => {
    const { client } = routed({ builder: [{ content: [write('app.json')] }, { text: ['Built.'] }] })
    const out = await runWidgetToolLoop(opts(client, {
      planner: undefined,
      verify: { lint: () => [], snapshot: () => ({ code: 'x', files: tree('index.js', 'app.json', 'backend/index.js') }), preflight: async () => { throw new Error('no') } }
    }))
    expect(out).toBe('Built.')
  })
})
