// @vitest-environment node
import { afterEach, describe, it, expect, vi } from 'vitest'
import { SUBAGENT_TIMEOUT_MS } from '~/codegen/toolLoop/limits'
import {
  MAX_SUBAGENTS_PER_TURN,
  SUBAGENT_ROUND_BUDGET,
  createRoundBudget,
  runWidgetToolLoop,
  WEB_SEARCH_TOOL,
  WIDGET_CHAT_TOOLS,
  type AnthropicLike
} from '~/codegen/widgetToolLoop'
import type { WidgetTodoItem } from '~/codegen/turnEvents'

// Subagents are nested loops over the SAME client, run in parallel, so a sequential
// replay cannot script them. This fake routes by the LAST message: the parent's turns
// come from `parent` in order; a child's turns from `child` keyed by the role named in
// its brief ("You are the RESEARCH agent…"), in order per child.
type Turn = { text?: string[]; content?: unknown[]; usage?: unknown; stopReason?: string; delayMs?: number }
function routedClient(script: { parent: Turn[]; research?: Turn[]; review?: Turn[] }) {
  const calls: Record<string, unknown>[] = []
  let p = 0
  const childIdx: Record<string, number> = { research: 0, review: 0 }
  const client = {
    messages: {
      stream(args: Record<string, unknown>, options?: { signal?: AbortSignal }) {
        calls.push(args)
        const messages = args.messages as { role: string; content: unknown }[]
        const second = messages[1]
        const brief = typeof second?.content === 'string' ? second.content : Array.isArray(second?.content) ? JSON.stringify(second!.content) : ''
        let turn: Turn
        if (brief.includes('agent of the widget builder')) {
          const role = brief.includes('RESEARCH agent') ? 'research' : 'review'
          turn = script[role]?.[childIdx[role]!++] ?? { text: [] }
        } else {
          turn = script.parent[p++] ?? { text: [] }
        }
        const signal = options?.signal
        return {
          on(event: string, cb: (...a: unknown[]) => void) {
            if (event === 'text') for (const d of turn.text ?? []) cb(d)
            return this
          },
          finalMessage: () =>
            new Promise((resolve, reject) => {
              const done = () => resolve({ content: turn.content ?? [], usage: turn.usage, stop_reason: turn.stopReason ?? 'end_turn' })
              if (!turn.delayMs) return done()
              const t = setTimeout(done, turn.delayMs)
              signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')) })
            })
        }
      }
    }
  } as unknown as AnthropicLike
  return { client, calls }
}

const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input })
const stable = { role: 'user' as const, content: [{ type: 'text', text: 'CARDS…', cache_control: { type: 'ephemeral' } }] }
const history = [stable, { role: 'user' as const, content: 'build a tide chart' }]
const usage = (out: number) => ({ input_tokens: 10, output_tokens: out })

function parentOpts(client: AnthropicLike, extra: Record<string, unknown> = {}) {
  const tools: { id?: string; name: string; agent?: string; ok?: boolean; result?: string }[] = []
  const agents: Record<string, unknown>[] = []
  const usages: { out: number; agent?: string; round: number }[] = []
  const executed: { name: string; agent?: string }[] = []
  const opts = {
    client,
    model: 'claude-sonnet-4-6',
    maxTokens: 64_000,
    thinking: true,
    system: 'sys',
    userContent: '',
    history,
    tools: WIDGET_CHAT_TOOLS,
    serverTools: [WEB_SEARCH_TOOL],
    maxRounds: 6,
    agents: { deadlineAt: Date.now() + 300_000 },
    executeTool: async (name: string, _input: Record<string, unknown>, ctx?: { agent?: string }) => {
      executed.push({ name, agent: ctx?.agent })
      return `${name} ok`
    },
    onDelta: () => {},
    onToolStart: (e: { id?: string; name: string; agent?: string }) => { tools.push({ id: e.id, name: e.name, agent: e.agent }) },
    onToolEnd: (e: { id?: string; name: string; agent?: string; ok: boolean; result: string }) => { tools.push({ id: e.id, name: e.name, agent: e.agent, ok: e.ok, result: e.result }) },
    onAgent: (e: Record<string, unknown>) => { agents.push(e) },
    onUsage: (u: { outputTokens: number }, info: { round: number; agent?: string }) => { usages.push({ out: u.outputTokens, agent: info.agent, round: info.round }) },
    ...extra
  }
  return { opts, tools, agents, usages, executed }
}

describe('run_agent — delegation', () => {
  it('spawns a nested loop on the SAME prefix (tools/system/model/thinking/messages[0]) with only the brief after it', async () => {
    const { client, calls } = routedClient({
      parent: [
        { content: [toolUse('tu1', 'run_agent', { role: 'research', task: 'find a keyless tides API' })], usage: usage(5) },
        { text: ['Built.'], usage: usage(7) }
      ],
      research: [
        { content: [toolUse('c1', 'probe_url', { url: 'https://tides.example/v1' })], usage: usage(3) },
        { text: ['ENDPOINT: GET https://tides.example/v1\nVERIFIED SHAPE: {…}\nGOTCHAS: none\nUNRESOLVED: none'], usage: usage(4) }
      ]
    })
    const { opts, tools, agents, usages, executed } = parentOpts(client)
    const out = await runWidgetToolLoop(opts as never)
    expect(out).toBe('Built.')
    // parent round 1, child round 1, child round 2, parent round 2
    expect(calls).toHaveLength(4)
    const parent = calls[0]!
    const child = calls[1]!
    for (const k of ['model', 'thinking', 'output_config', 'system', 'speed', 'betas']) expect(child[k]).toEqual(parent[k])
    // Byte-identical tools (the cache key), rebuilt per loop from the same options.
    expect(child.tools).toEqual(parent.tools)
    const childMessages = child.messages as { role: string; content: unknown }[]
    expect(childMessages).toHaveLength(2)
    expect(childMessages[0]).toEqual((parent.messages as unknown[])[0])
    expect(JSON.stringify(childMessages[1]!.content)).toContain('RESEARCH agent')
    expect(child.max_tokens).toBe(8000)
    // The child's tool ran through the parent's executor, tagged with the lane.
    expect(executed).toEqual([{ name: 'probe_url', agent: 'tu1' }])
    expect(tools.filter((t) => t.agent === 'tu1').map((t) => t.name)).toEqual(['probe_url', 'probe_url'])
    // The run_agent row itself: start, then end with the report.
    const runRow = tools.filter((t) => t.name === 'run_agent')
    expect(runRow[1]).toMatchObject({ id: 'tu1', ok: true })
    expect(runRow[1]!.result).toContain('ENDPOINT: GET https://tides.example/v1')
    expect(agents.map((a) => a.state)).toEqual(['working', 'done'])
    expect(agents[1]).toMatchObject({ id: 'tu1', role: 'research', tokens: 7 })
    expect((agents[1]!.summary as string)).toContain('ENDPOINT')
    // Usage of every round reaches the parent, children tagged.
    expect(usages).toEqual([
      { out: 5, agent: undefined, round: 1 },
      { out: 3, agent: 'tu1', round: 1 },
      { out: 4, agent: 'tu1', round: 2 },
      { out: 7, agent: undefined, round: 2 }
    ])
    // The parent's next request carries the child's report as the tool_result.
    const secondParent = calls[3]!.messages as { role: string; content: unknown }[]
    const results = secondParent[secondParent.length - 1]!.content as { type: string; content: string }[]
    expect(results[0]!.content).toContain('VERIFIED SHAPE')
  })

  it('refuses whitelist breaches with a steer (before the executor), delegation by a child, and todos by a child', async () => {
    const { client } = routedClient({
      parent: [
        { content: [toolUse('tu1', 'run_agent', { role: 'review', task: 'review index.js' })] },
        { text: ['Done.'] }
      ],
      review: [
        { content: [toolUse('c1', 'write_file', { path: 'a.js', content: 'x' }), toolUse('c2', 'run_agent', { role: 'research', task: 'x' }), toolUse('c3', 'set_todos', { items: [{ text: 'a', status: 'pending' }] }), toolUse('c4', 'read_file', { path: 'index.js' })] },
        { text: ['NO ISSUES'] }
      ]
    })
    const { opts, tools, executed } = parentOpts(client)
    await runWidgetToolLoop(opts as never)
    const ends = tools.filter((t) => t.agent === 'tu1' && t.ok !== undefined)
    expect(ends.map((t) => [t.name, t.ok])).toEqual([['write_file', false], ['run_agent', false], ['set_todos', false], ['read_file', true]])
    expect(ends[0]!.result).toContain("not available to the review agent. Use only: list_files, read_file, probe_url")
    expect(ends[0]!.result).toContain('reply with your report now')
    expect(ends[1]!.result).toContain('Agents cannot delegate')
    expect(executed).toEqual([{ name: 'read_file', agent: 'tu1' }])
  })

  it('caps spawns per turn, dedupes identical calls in a round, and runs siblings in parallel', async () => {
    const { client, calls } = routedClient({
      parent: [
        {
          content: [
            toolUse('a', 'run_agent', { role: 'research', task: 'one' }),
            toolUse('b', 'run_agent', { role: 'research', task: 'one' }),
            toolUse('c', 'run_agent', { role: 'review', task: 'two' }),
            toolUse('d', 'run_agent', { role: 'research', task: 'three' }),
            toolUse('e', 'run_agent', { role: 'research', task: 'four' })
          ]
        },
        { text: ['Done.'] }
      ],
      research: [{ text: ['R1'], delayMs: 30 }, { text: ['R3'], delayMs: 30 }],
      review: [{ text: ['NO ISSUES'], delayMs: 30 }]
    })
    const { opts, tools, agents } = parentOpts(client)
    const t0 = Date.now()
    await runWidgetToolLoop(opts as never)
    expect(Date.now() - t0).toBeLessThan(120) // three 30ms children overlapped, not summed
    expect(agents.filter((a) => a.state === 'working')).toHaveLength(MAX_SUBAGENTS_PER_TURN)
    const ends = Object.fromEntries(tools.filter((t) => t.name === 'run_agent' && t.ok !== undefined).map((t) => [t.id, t]))
    expect(ends.a).toMatchObject({ ok: true, result: 'R1' })
    expect(ends.b).toMatchObject({ ok: true, result: 'R1' }) // shared with a
    expect(ends.c).toMatchObject({ ok: true, result: 'NO ISSUES' })
    expect(ends.d).toMatchObject({ ok: true, result: 'R3' })
    expect(ends.e!.ok).toBe(false)
    expect(ends.e!.result).toContain('Delegation budget for this turn is used up')
    // 1 parent + 3 children + 1 parent
    expect(calls).toHaveLength(5)
  })

  afterEach(() => { vi.useRealTimers() })

  it('a child that times out is aborted (its stream sees the signal) and reports failed', async () => {
    vi.useFakeTimers()
    const { client } = routedClient({
      parent: [{ content: [toolUse('tu1', 'run_agent', { role: 'review', task: 'slow' })] }, { text: ['Done.'] }],
      review: [{ text: [], delayMs: 10 * 60_000 }]
    })
    const { opts, tools, agents } = parentOpts(client, { agents: { deadlineAt: Date.now() + 300_000 } })
    const run = runWidgetToolLoop(opts as never)
    // Past the review box the child's stream is aborted and the parent carries on.
    await vi.advanceTimersByTimeAsync(SUBAGENT_TIMEOUT_MS.review + 1_000)
    await run
    expect(agents[1]).toMatchObject({ state: 'failed' })
    const end = tools.find((t) => t.name === 'run_agent' && t.ok !== undefined)
    expect(end).toMatchObject({ ok: false, result: 'The agent produced no report.' })
  })

  it('a review cut off mid-report hands over what it had written', async () => {
    vi.useFakeTimers()
    const { client } = routedClient({
      parent: [{ content: [toolUse('tu1', 'run_agent', { role: 'review', task: 'slow' })] }, { text: ['Done.'] }],
      review: [{ text: ['1. [high] index.js:4 — total is undefined'], delayMs: 10 * 60_000 }]
    })
    const { opts, tools } = parentOpts(client, { agents: { deadlineAt: Date.now() + 300_000 } })
    const run = runWidgetToolLoop(opts as never)
    await vi.advanceTimersByTimeAsync(SUBAGENT_TIMEOUT_MS.review + 1_000)
    await run
    const end = tools.find((t) => t.name === 'run_agent' && t.ok !== undefined)
    expect(end?.ok).toBe(true)
    expect(end?.result).toContain('total is undefined')
    expect(end?.result).toContain('Incomplete')
  })

  it('refuses when little time is left, when delegation is off, in one-shot mode, and on a tiny output budget', async () => {
    const mk = () => routedClient({ parent: [{ content: [toolUse('tu1', 'run_agent', { role: 'research', task: 'x' })] }, { text: ['Done.'] }] })
    const cases: [Record<string, unknown>, string][] = [
      [{ agents: { deadlineAt: Date.now() + 60_000 } }, 'Not enough time is left'],
      [{ agents: undefined }, 'Delegation is off for this run'],
      [{ maxTokens: 4000 }, 'output budget too small'],
      [{ history: undefined, userContent: 'one-shot' }, 'Agents cannot delegate']
    ]
    for (const [extra, expected] of cases) {
      const { client, calls } = mk()
      const { opts, tools } = parentOpts(client, extra)
      await runWidgetToolLoop(opts as never)
      const end = tools.find((t) => t.name === 'run_agent' && t.ok !== undefined)
      expect(end!.ok).toBe(false)
      expect(end!.result).toContain(expected)
      expect(calls).toHaveLength(2)
    }
  })

  it('shares one round budget: a child stops with a partial report when only the parent reserve is left', async () => {
    const { client, calls } = routedClient({
      parent: [{ content: [toolUse('tu1', 'run_agent', { role: 'research', task: 'x' })] }, { text: ['Done.'] }],
      research: [
        { text: ['partial'], content: [toolUse('c1', 'probe_url', { url: 'https://a' })] },
        { text: ['never'], content: [toolUse('c2', 'probe_url', { url: 'https://b' })] }
      ]
    })
    // 4 rounds total: parent takes 1, child takes 1 (leaving 2 = reserve) then is refused.
    const { opts, tools } = parentOpts(client, { agents: { deadlineAt: Date.now() + 300_000, budget: createRoundBudget(4) } })
    const out = await runWidgetToolLoop(opts as never)
    expect(out).toBe('Done.')
    expect(calls).toHaveLength(3)
    const end = tools.find((t) => t.name === 'run_agent' && t.ok !== undefined)
    expect(end).toMatchObject({ ok: true, result: 'partial' })
    expect(SUBAGENT_ROUND_BUDGET).toBe(10)
  })

  it('trims an oversized report and strips fenced code from a review', async () => {
    const { client } = routedClient({
      parent: [{ content: [toolUse('tu1', 'run_agent', { role: 'review', task: 'x' })] }, { text: ['Done.'] }],
      review: [{ text: [`1. [high] a.js:1 — bug — fix\n\`\`\`js\n${'x'.repeat(5000)}\n\`\`\``] }]
    })
    const { opts, tools } = parentOpts(client)
    await runWidgetToolLoop(opts as never)
    const end = tools.find((t) => t.name === 'run_agent' && t.ok !== undefined)!
    expect(end.result).toContain('[code omitted — describe the fix]')
    expect(end.result).not.toContain('xxxxx')
  })
})

describe('set_todos + plan mode', () => {
  it('set_todos is loop-internal: forwards the list, reports counts, detects churn', async () => {
    const items: WidgetTodoItem[] = [{ text: 'probe', status: 'done' }, { text: 'write', status: 'in_progress' }]
    const { client } = routedClient({
      parent: [
        { content: [toolUse('t1', 'set_todos', { items })] },
        { content: [toolUse('t2', 'set_todos', { items }), toolUse('t3', 'set_todos', { items: [{ text: '', status: 'nope' }] })] },
        { text: ['Done.'] }
      ]
    })
    const todos: WidgetTodoItem[][] = []
    const { opts, tools, executed } = parentOpts(client, { onTodo: (l: WidgetTodoItem[]) => todos.push(l) })
    await runWidgetToolLoop(opts as never)
    expect(todos).toEqual([items])
    const ends = tools.filter((t) => t.name === 'set_todos' && t.ok !== undefined)
    expect(ends[0]).toMatchObject({ ok: true, result: 'Todos: 1/2 done.' })
    expect(ends[1]).toMatchObject({ ok: true, result: 'Todo list unchanged — call set_todos only when a status changes.' })
    expect(ends[2]!.ok).toBe(false)
    expect(executed).toEqual([])
  })

  it('plan mode refuses writes (never reaching the executor) but lets reads and delegation through', async () => {
    const { client } = routedClient({
      parent: [
        { content: [toolUse('w', 'edit_file', { path: 'index.js', old_string: 'a', new_string: 'b' }), toolUse('r', 'read_file', { path: 'index.js' }), toolUse('s', 'write_api_spec', { spec: {} })] },
        { text: ['Plan: …\nOptions: Build it · Adjust'] }
      ]
    })
    const { opts, tools, executed } = parentOpts(client, { plan: true, onApiSpec: () => {} })
    const out = await runWidgetToolLoop(opts as never)
    expect(out).toContain('Options: Build it · Adjust')
    const ends = Object.fromEntries(tools.filter((t) => t.ok !== undefined).map((t) => [t.id, t]))
    expect(ends.w).toMatchObject({ ok: false })
    expect(ends.w!.result).toContain('Plan mode: this turn plans and does not change files')
    expect(ends.s).toMatchObject({ ok: false })
    expect(ends.r).toMatchObject({ ok: true })
    expect(executed.map((e) => e.name)).toEqual(['read_file'])
  })
})

describe('tool rows', () => {
  it('every tool call emits start + end with id, ok, result and ms — including an invalid eager input', async () => {
    const { client } = routedClient({
      parent: [
        {
          content: [
            toolUse('a', 'read_file', { path: 'index.js' }),
            { type: 'tool_use', id: 'b', name: 'write_file', input: { path: 'x.js' } } // required `content` missing
          ]
        },
        { text: ['Done.'] }
      ]
    })
    const ms: number[] = []
    const { opts, tools } = parentOpts(client, {
      executeTool: async (name: string) => ({ content: `${name} meta`, ok: true, meta: { lines: 3 } }),
      onToolEnd: (e: { id?: string; name: string; ok: boolean; result: string; ms: number; meta?: { lines?: number } }) => {
        ms.push(e.ms)
        tools.push({ id: e.id, name: e.name, ok: e.ok, result: e.result })
        if (e.id === 'a') expect(e.meta).toEqual({ lines: 3 })
      }
    })
    await runWidgetToolLoop(opts as never)
    // b is refused synchronously (invalid input never reaches the executor), so it ends
    // before a's executor resolves.
    expect(tools.map((t) => [t.id, t.name, t.ok])).toEqual([['a', 'read_file', undefined], ['b', 'write_file', undefined], ['b', 'write_file', false], ['a', 'read_file', true]])
    expect(tools[2]!.result).toContain('INVALID_JSON')
    expect(ms.every((n) => n >= 0)).toBe(true)
  })
})
