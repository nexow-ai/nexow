// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  PLANNER_MAX_AGENTS,
  PLANNER_MODEL,
  SUBMIT_PLAN_TOOL,
  isGreenfieldTree,
  plannerBillingUsage,
  plannerSystem,
  runTurnPlanner,
  teamHandoff,
  validateTurnPlan,
  type TeamState
} from '~/codegen/turnPlanner'
import { creditsFor } from '~/codegen/credits'

const agent = (title: string, ...files: string[]) => ({ title, files, brief: `Build ${title}.` })
const plan = (...agents: unknown[]) => ({ title: 'BTC desk', contract: 'lib/a.js exports a(): number', agents })

describe('validateTurnPlan', () => {
  it('accepts a full crew of 8 agents — the most that run at once', () => {
    expect(PLANNER_MAX_AGENTS).toBe(8)
    const eight = plan(...Array.from({ length: 8 }, (_, i) => agent(`A${i}`, `m/${i}.js`)))
    expect(validateTurnPlan(eight)?.agents).toHaveLength(8)
  })

  it('accepts a sound plan and normalizes its paths', () => {
    const out = validateTurnPlan(plan(agent('Chart', './lib/chart.js'), agent('Shell', 'index.js')))
    expect(out?.agents.map((a) => a.files)).toEqual([['lib/chart.js'], ['index.js']])
  })

  it.each([
    ['not an object', 'nope'],
    ['no contract', { title: 't', agents: [agent('A', 'a.js'), agent('B', 'b.js')] }],
    ['no title', { contract: 'c', agents: [agent('A', 'a.js'), agent('B', 'b.js')] }],
    ['one agent', plan(agent('A', 'a.js'))],
    ['too many agents', plan(...Array.from({ length: PLANNER_MAX_AGENTS + 1 }, (_, i) => agent(`A${i}`, `f${i}.js`)))],
    ['an agent with no files', plan(agent('A'), agent('B', 'b.js'))],
    ['an agent with no brief', plan({ title: 'A', files: ['a.js'] }, agent('B', 'b.js'))],
    ['a shared file', plan(agent('A', 'a.js'), agent('B', 'a.js'))],
    ['a file inside another agent\'s folder', plan(agent('A', 'lib/'), agent('B', 'lib/b.js'))],
    ['the README', plan(agent('A', 'README.md'), agent('B', 'b.js'))],
    ['a docs file', plan(agent('A', 'docs/api.txt'), agent('B', 'b.js'))],
    ['a path escaping the tree, leaving an agent with nothing', plan(agent('A', '../x.js'), agent('B', 'b.js'))]
  ])('refuses %s', (_label, input) => {
    expect(validateTurnPlan(input)).toBeNull()
  })

  it('refuses a backend that could not deploy: code with no manifest, or a manifest with no code', () => {
    expect(validateTurnPlan(plan(agent('API', 'backend/index.js'), agent('UI', 'index.js')))).toBeNull()
    expect(validateTurnPlan(plan(agent('API', 'app.json'), agent('UI', 'index.js')))).toBeNull()
    expect(validateTurnPlan(plan(agent('API', 'app.json', 'backend/index.js'), agent('UI', 'index.js')))).not.toBeNull()
    expect(validateTurnPlan(plan(agent('API', 'app.json', 'backend/'), agent('UI', 'index.js')))).not.toBeNull()
  })
})

describe('isGreenfieldTree', () => {
  it('is true only while nothing has been written', () => {
    expect(isGreenfieldTree([{ path: 'index.js', code: '  \n' }])).toBe(true)
    expect(isGreenfieldTree([{ path: 'index.js', code: 'export default 1' }])).toBe(false)
  })
})

describe('plannerBillingUsage', () => {
  it('charges the planner\'s own cost through the turn\'s billing model, never less', () => {
    const usage = { inputTokens: 2_000, outputTokens: 600, cacheReadTokens: 0, cacheWriteTokens: 0 }
    const billed = plannerBillingUsage(usage, 'claude-sonnet-4-6')
    expect(billed.inputTokens + billed.cacheReadTokens + billed.cacheWriteTokens).toBe(0)
    expect(creditsFor(billed, 'claude-sonnet-4-6')).toBeGreaterThanOrEqual(creditsFor(usage, PLANNER_MODEL))
    // Haiku 5.5 is far cheaper than the turn's model: the equivalent is a handful of tokens.
    expect(billed.outputTokens).toBeLessThan(100)
  })
})

describe('teamHandoff', () => {
  const state: TeamState = {
    team: 'plan',
    plan: { title: 'Desk', contract: 'THE CONTRACT', agents: [agent('Chart', 'lib/chart.js'), agent('Shell', 'index.js')] },
    done: { 'plan~1': 'Files written: lib/chart.js.' }
  }

  it('carries the contract and each report, and says which agent did not finish', () => {
    const text = teamHandoff(state)
    expect(text).toContain('THE CONTRACT')
    expect(text).toContain('Files written: lib/chart.js.')
    expect(text).toMatch(/## Shell \(index\.js\)\nThis agent did not finish/)
  })

  it('is plain text the model cannot mistake for the user', () => {
    expect(teamHandoff(state).startsWith('[Build system, not the user]')).toBe(true)
  })
})

function client(script: { text?: string[]; content?: unknown[]; stopReason?: string; usage?: unknown; fail?: boolean; hang?: boolean }) {
  const calls: Record<string, unknown>[] = []
  const options: unknown[] = []
  return {
    calls,
    options,
    messages: {
      stream(args: Record<string, unknown>, opts?: { signal?: AbortSignal }) {
        calls.push(args)
        options.push(opts)
        return {
          on(event: string, cb: (delta: string) => void) {
            if (event === 'text') for (const d of script.text ?? []) cb(d)
            return this
          },
          finalMessage() {
            if (script.fail) return Promise.reject(new Error('overloaded'))
            if (script.hang) {
              return new Promise((_resolve, reject) => {
                opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
              })
            }
            return Promise.resolve({ content: script.content ?? [], usage: script.usage, stop_reason: script.stopReason ?? 'end_turn' })
          }
        }
      }
    }
  }
}

const planCall = { type: 'tool_use', name: SUBMIT_PLAN_TOOL.name, input: plan(agent('A', 'a.js'), agent('B', 'index.js')) }
const base = { userText: 'build a desk', files: [{ path: 'index.js', code: '' }], billingModel: 'claude-sonnet-4-6' }

describe('runTurnPlanner', () => {
  it('streams the acknowledgement and returns a valid plan', async () => {
    const c = client({ text: ['On ', 'it.'], content: [planCall] })
    const acks: string[] = []
    const out = await runTurnPlanner({ ...base, client: c as never, greenfield: true, onAck: (d) => acks.push(d) })
    expect(acks.join('')).toBe('On it.')
    expect(out?.agents).toHaveLength(2)
    expect(c.calls[0]).toMatchObject({ model: PLANNER_MODEL, thinking: { type: 'disabled' }, tool_choice: { type: 'auto' } })
  })

  it('never retries: a retry would stall the very turn it exists to speed up', async () => {
    const c = client({ content: [] })
    await runTurnPlanner({ ...base, client: c as never, greenfield: true })
    expect(c.options[0]).toMatchObject({ maxRetries: 0 })
  })

  it('offers no plan tool on an existing widget, and tells it so', async () => {
    const c = client({ text: ['Okay.'], content: [] })
    const out = await runTurnPlanner({ ...base, client: c as never, greenfield: false })
    expect(out).toBeNull()
    expect(c.calls[0]).not.toHaveProperty('tools')
    expect(plannerSystem(false)).not.toContain('submit_plan')
    expect(plannerSystem(true)).toContain('submit_plan')
  })

  it.each([
    ['a request that fails', { fail: true }],
    ['a model that plans nothing', { content: [{ type: 'text', text: 'hi' }] }],
    ['an invalid plan', { content: [{ ...planCall, input: plan(agent('A', 'a.js')) }] }],
    ['a plan cut off by the token cap', { content: [planCall], stopReason: 'max_tokens' }],
    ['a refusal', { content: [planCall], stopReason: 'refusal' }]
  ])('resolves to null on %s, never rejecting', async (_label, script) => {
    await expect(runTurnPlanner({ ...base, client: client(script) as never, greenfield: true })).resolves.toBeNull()
  })

  it('gives up when the turn is aborted', async () => {
    const ac = new AbortController()
    const run = runTurnPlanner({ ...base, client: client({ hang: true }) as never, greenfield: true, signal: ac.signal })
    ac.abort()
    await expect(run).resolves.toBeNull()
  })

  it('does nothing without a message to read', async () => {
    const c = client({})
    await expect(runTurnPlanner({ ...base, userText: '   ', client: c as never, greenfield: true })).resolves.toBeNull()
    expect(c.calls).toHaveLength(0)
  })

  it('reports its usage at the turn\'s billing rate', async () => {
    const c = client({ content: [], usage: { input_tokens: 2_000, output_tokens: 100 } })
    const seen: unknown[] = []
    await runTurnPlanner({ ...base, client: c as never, greenfield: false, onUsage: (u) => seen.push(u) })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ inputTokens: 0 })
  })
})

// A Turbo turn widens the team a plan may start (see ~/codegen/teamMode).
describe('the planner under Turbo', () => {
  const crew = (n: number) => plan(...Array.from({ length: n }, (_, i) => agent(`A${i}`, `m/${i}.js`)))

  it('accepts up to the width it is given, and no more', () => {
    expect(validateTurnPlan(crew(12))).toBeNull()
    expect(validateTurnPlan(crew(12), 20)?.agents).toHaveLength(12)
    expect(validateTurnPlan(crew(20), 20)?.agents).toHaveLength(20)
    expect(validateTurnPlan(crew(21), 20)).toBeNull()
  })

  it('tells the model the width, in the rules and in the tool', async () => {
    expect(plannerSystem(true, 20)).toContain('2 to 20 agents')
    expect(plannerSystem(true)).toContain('2 to 8 agents')
    const c = client({ content: [{ type: 'tool_use', name: 'submit_plan', input: crew(14) }] })
    const out = await runTurnPlanner({ ...base, client: c as never, greenfield: true, maxAgents: 20 })
    expect(out?.agents).toHaveLength(14)
    const tools = c.calls[0]!.tools as { input_schema: { properties: { agents: { description: string } } } }[]
    expect(tools[0]!.input_schema.properties.agents.description).toBe('One entry per agent, 2 to 20.')
  })
})
