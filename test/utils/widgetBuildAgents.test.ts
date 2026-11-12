// @vitest-environment node
//
// Large builds: parallel BUILD agents that write the files they own, and DURABLE SLICING —
// the loop checkpoints every round and hands over to a fresh slice instead of ever failing
// a build for running long ("this build did not finish inside the time limit").
import { describe, it, expect } from 'vitest'
import {
  LoopYield,
  appendResumeNote,
  runWidgetToolLoop,
  WIDGET_CHAT_TOOLS,
  type AnthropicLike,
  type LoopCheckpoint
} from '~/codegen/widgetToolLoop'
import type { AgentLogActivity } from '~/codegen/activity'

type Turn = { text?: string[]; thinking?: string[]; content?: unknown[]; usage?: unknown; delayMs?: number }

// Build agents run IN PARALLEL over the same client, so a sequential replay cannot script
// them. Route each request by its brief: a child's brief names the files it owns, and the
// script keys a child by its first owned file. Everything else is the builder.
function routedClient(script: { parent: Turn[]; children?: Record<string, Turn[]> }) {
  const calls: { who: string; args: Record<string, unknown> }[] = []
  let p = 0
  const idx: Record<string, number> = {}
  const client = {
    messages: {
      stream(args: Record<string, unknown>) {
        const messages = args.messages as { role: string; content: unknown }[]
        const second = messages[1]
        // The loop marks the last message for caching, which turns the brief into blocks.
        const brief = typeof second?.content === 'string'
          ? second.content
          : Array.isArray(second?.content) ? (second!.content as { text?: string }[]).map((b) => b.text ?? '').join('') : ''
        let who = 'parent'
        let turn: Turn
        if (brief.includes('BUILD agent of the widget builder')) {
          const owned = /FILES YOU OWN[^\n]*\n- ([^\s]+)/.exec(brief)?.[1] ?? '?'
          who = owned
          idx[owned] = (idx[owned] ?? 0) + 1
          turn = script.children?.[owned]?.[idx[owned]! - 1] ?? { text: [] }
        } else {
          turn = script.parent[p++] ?? { text: [] }
        }
        calls.push({ who, args })
        return {
          on(event: string, cb: (...a: unknown[]) => void) {
            // A turn that says anything streams: its raw events are the lane's first byte.
            if (event === 'streamEvent' && (turn.text?.length || turn.thinking?.length)) cb({ type: 'message_start' })
            if (event === 'text') for (const d of turn.text ?? []) cb(d)
            if (event === 'thinking') for (const d of turn.thinking ?? []) cb(d, '')
            return this
          },
          finalMessage: () => new Promise((resolve) => {
            const done = () => resolve({ content: turn.content ?? [], usage: turn.usage, stop_reason: 'end_turn' })
            if (turn.delayMs) setTimeout(done, turn.delayMs)
            else done()
          })
        }
      }
    }
  } as unknown as AnthropicLike
  return { client, calls }
}

const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input })
const stable = { role: 'user' as const, content: [{ type: 'text', text: 'CARDS…', cache_control: { type: 'ephemeral' } }] }
const history = [stable, { role: 'user' as const, content: 'build a trading dashboard' }]

function harness(client: AnthropicLike, extra: Record<string, unknown> = {}) {
  const executed: { name: string; path?: string; agent?: string }[] = []
  const ends: { id?: string; name: string; agent?: string; ok: boolean; result: string }[] = []
  const agents: Record<string, unknown>[] = []
  const logs: AgentLogActivity[] = []
  const opts = {
    client,
    model: 'claude-sonnet-4-6',
    maxTokens: 64_000,
    thinking: true,
    system: 'sys',
    userContent: '',
    history,
    tools: WIDGET_CHAT_TOOLS,
    maxRounds: 10,
    agents: { deadlineAt: Date.now() + 600_000 },
    executeTool: async (name: string, input: Record<string, unknown>, ctx?: { agent?: string }) => {
      executed.push({ name, path: typeof input.path === 'string' ? input.path : undefined, agent: ctx?.agent })
      return name === 'write_file' ? `Wrote ${String(input.path)} (3 lines, 40 chars).` : `${name} ok`
    },
    onDelta: () => {},
    onToolEnd: (e: { id?: string; name: string; agent?: string; ok: boolean; result: string }) => { ends.push(e) },
    onAgent: (e: Record<string, unknown>) => { agents.push(e) },
    onAgentLog: (e: AgentLogActivity) => { logs.push(e) },
    ...extra
  }
  return { opts, executed, ends, agents, logs }
}

/** The tool_result the builder was handed for `toolUseId` (from its next request). */
function resultFor(calls: { who: string; args: Record<string, unknown> }[], toolUseId: string): { content: string; is_error?: boolean } | undefined {
  for (const c of calls.filter((x) => x.who === 'parent')) {
    for (const m of c.args.messages as { role: string; content: unknown }[]) {
      if (!Array.isArray(m.content)) continue
      for (const b of m.content as { type: string; tool_use_id?: string; content?: string; is_error?: boolean }[]) {
        if (b.type === 'tool_result' && b.tool_use_id === toolUseId) return { content: String(b.content), is_error: b.is_error }
      }
    }
  }
  return undefined
}

describe('build agents — parallel writers', () => {
  it('write ONLY the files they own, in parallel, and report what they actually wrote', async () => {
    const { client, calls } = routedClient({
      parent: [
        {
          content: [
            toolUse('tuA', 'run_agent', { role: 'build', task: 'chart module: export renderChart(el, rows)', files: ['lib/chart.js'] }),
            toolUse('tuB', 'run_agent', { role: 'build', task: 'table module: export renderTable(el, rows)', files: ['lib/table.js'] })
          ]
        },
        { text: ['Wired the modules.'] }
      ],
      children: {
        'lib/chart.js': [
          {
            thinking: ['Plan the chart.'],
            content: [
              toolUse('a1', 'write_file', { path: 'lib/chart.js', content: 'export function renderChart() {}' }),
              // Not this agent's file: refused before it reaches the executor.
              toolUse('a2', 'write_file', { path: 'lib/table.js', content: 'oops' })
            ],
            delayMs: 10
          },
          { text: ['FILES: lib/chart.js — renderChart(el, rows)'] }
        ],
        'lib/table.js': [
          { content: [toolUse('b1', 'write_file', { path: 'lib/table.js', content: 'export function renderTable() {}' })], delayMs: 10 },
          { text: ['FILES: lib/table.js — renderTable(el, rows)'] }
        ]
      }
    })
    const { opts, executed, ends, agents, logs } = harness(client)
    const out = await runWidgetToolLoop(opts as never)
    expect(out).toBe('Wired the modules.')

    // PARALLEL: both children opened their first round before either reached its second.
    const order = calls.map((c) => c.who)
    expect(order.slice(0, 3)).toEqual(['parent', 'lib/chart.js', 'lib/table.js'])

    // Ownership: each write landed from its own lane; the trespass never ran.
    const writes = executed.filter((e) => e.name === 'write_file')
    expect(writes).toEqual([
      { name: 'write_file', path: 'lib/chart.js', agent: 'tuA' },
      { name: 'write_file', path: 'lib/table.js', agent: 'tuB' }
    ])
    const refused = ends.find((e) => e.id === 'a2')!
    expect(refused).toMatchObject({ ok: false, agent: 'tuA' })
    expect(refused.result).toMatch(/do not own lib\/table\.js/)

    // The builder learns what was written, whatever the report says.
    expect(resultFor(calls, 'tuA')!.content).toMatch(/^Files written: lib\/chart\.js \(3 lines\)\./)
    expect(resultFor(calls, 'tuA')!.content).toContain('FILES: lib/chart.js')

    // The lanes: owned files on start, rounds on finish.
    expect(agents.find((a) => a.id === 'tuA' && a.state === 'working')).toMatchObject({ role: 'build', files: ['lib/chart.js'] })
    expect(agents.find((a) => a.id === 'tuA' && a.state === 'done')).toMatchObject({ role: 'build', rounds: 2 })

    // Full logs: each child's reasoning and prose went to ITS lane, never to the builder.
    expect(logs).toContainEqual({ id: 'tuA', kind: 'thinking', d: 'Plan the chart.' })
    expect(logs).toContainEqual({ id: 'tuB', kind: 'text', d: 'FILES: lib/table.js — renderTable(el, rows)' })
  })

  it('refuses a second agent that would own a file a running agent owns', async () => {
    const { client, calls } = routedClient({
      parent: [
        {
          content: [
            toolUse('tuA', 'run_agent', { role: 'build', task: 'state', files: ['lib/'] }),
            toolUse('tuB', 'run_agent', { role: 'build', task: 'other', files: ['lib/state.js'] })
          ]
        },
        { text: ['ok'] }
      ],
      children: { 'lib/': [{ text: ['FILES: none'] }] }
    })
    const { opts } = harness(client)
    await runWidgetToolLoop(opts as never)
    const second = resultFor(calls, 'tuB')!
    expect(second.is_error).toBe(true)
    expect(second.content).toMatch(/already owned by another build agent/)
  })

  it('needs files to own, and is off in plan mode', async () => {
    const noFiles = routedClient({ parent: [{ content: [toolUse('tu1', 'run_agent', { role: 'build', task: 'x' })] }, { text: ['ok'] }] })
    await runWidgetToolLoop(harness(noFiles.client).opts as never)
    expect(resultFor(noFiles.calls, 'tu1')).toMatchObject({ is_error: true })
    expect(resultFor(noFiles.calls, 'tu1')!.content).toMatch(/needs files/)

    const plan = routedClient({ parent: [{ content: [toolUse('tu1', 'run_agent', { role: 'build', task: 'x', files: ['a.js'] })] }, { text: ['ok'] }] })
    await runWidgetToolLoop(harness(plan.client, { plan: true }).opts as never)
    expect(resultFor(plan.calls, 'tu1')!.content).toMatch(/Plan mode/)
  })
})

describe('durable slicing — a build never fails for running long', () => {
  it('yields at a round boundary with a checkpoint the next slice resumes from', async () => {
    const first = routedClient({ parent: [{ content: [toolUse('t1', 'list_files', {})] }, { text: ['never reached in slice 1'] }] })
    const checkpoints: LoopCheckpoint[] = []
    const { opts } = harness(first.client, {
      slice: { onCheckpoint: (cp: LoopCheckpoint) => checkpoints.push(cp), shouldYield: () => true }
    })
    const err = await runWidgetToolLoop(opts as never).catch((e) => e)
    expect(err).toBeInstanceOf(LoopYield)
    // One round ran — never zero: a slice always makes progress before it may yield.
    expect(first.calls).toHaveLength(1)
    const cp = (err as LoopYield).checkpoint
    expect(cp.rounds).toBe(1)
    expect(cp.tail.map((m) => m.role)).toEqual(['assistant', 'user'])
    expect(checkpoints).toHaveLength(1)

    // Slice 2: same history + the checkpoint; the conversation continues where it stopped,
    // with the resume note on the last user message.
    const second = routedClient({ parent: [{ text: ['Done.'] }] })
    const resumed = harness(second.client, { slice: { resume: { ...cp, note: '[resumed]' }, shouldYield: () => true } })
    const out = await runWidgetToolLoop(resumed.opts as never)
    expect(out).toBe('Done.')
    const sent = second.calls[0]!.args.messages as { role: string; content: unknown }[]
    expect(sent).toHaveLength(history.length + 2)
    const last = sent.at(-1)!.content as { type: string; text?: string; tool_use_id?: string }[]
    expect(last[0]).toMatchObject({ type: 'tool_result', tool_use_id: 't1' })
    expect(last.at(-1)).toMatchObject({ type: 'text', text: '[resumed]' })
  })

  it('counts rounds across slices toward maxRounds', async () => {
    const { client, calls } = routedClient({ parent: [{ content: [toolUse('t1', 'list_files', {})] }, { text: ['x'] }] })
    const resume: LoopCheckpoint = {
      v: 1, tail: [], rounds: 9, roundNo: 9, budget: 20, buildBudget: 10, spawned: 0, spawnedBuild: 0,
      lastTodos: null, lastTurnText: 'earlier', probed: [], thoughtBefore: false
    }
    const { opts } = harness(client, { maxRounds: 10, slice: { resume } })
    await runWidgetToolLoop(opts as never)
    // Round 10 was the last one allowed: the tool round ran, and no 11th call followed.
    expect(calls).toHaveLength(1)
  })
})

describe('appendResumeNote', () => {
  it('adds the note to the last user message, string or blocks, and leaves an assistant tail alone', () => {
    expect(appendResumeNote([{ role: 'user', content: 'hi' }], 'NOTE')).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'text', text: 'NOTE' }] }
    ])
    const blocks = [{ role: 'user' as const, content: [{ type: 'tool_result', tool_use_id: 'x', content: 'r' }] }]
    expect((appendResumeNote(blocks, 'NOTE')[0]!.content as unknown[]).at(-1)).toEqual({ type: 'text', text: 'NOTE' })
    const paused = [{ role: 'assistant' as const, content: [] }]
    expect(appendResumeNote(paused, 'NOTE')).toBe(paused)
  })
})

describe('a long turn is told before its rounds run out', () => {
  it('appends a rounds-left notice to the conversation while there is room to finish', async () => {
    const turns = Array.from({ length: 6 }, (_, i) => ({ content: [toolUse(`t${i}`, 'list_files', {})] }))
    const { client, calls } = routedClient({ parent: turns })
    const { opts } = harness(client, { maxRounds: 6 })
    await runWidgetToolLoop(opts as never)
    const notice = (i: number) => JSON.stringify((calls[i]!.args.messages as unknown[]).at(-1)).includes('model rounds remain')
    expect(calls).toHaveLength(6)
    expect(notice(1)).toBe(false)
    expect(notice(2)).toBe(true) // 6 - 2 = 4 rounds left
  })
})

// Live finding (2026-11-01): told to launch four build agents "in one message", the model
// emitted ONE run_agent per message, so the modules were written one after another.
// run_agents carries the whole team in one call — parallel by construction.
describe('run_agents — a team in one call', () => {
  it('starts the team behind agent 1\'s first byte and returns every report together', async () => {
    const { client, calls } = routedClient({
      parent: [
        {
          content: [toolUse('team', 'run_agents', { agents: [
            { role: 'build', task: 'chart', files: ['ui/chart.js'] },
            { role: 'build', task: 'table', files: ['ui/table.js'] },
            { role: 'build', task: 'clash', files: ['ui/chart.js'] }
          ] })]
        },
        { text: ['Wired.'] }
      ],
      children: {
        // Agent 1 streams at once: its first byte is what lets the rest of the team start
        // (they then read the prompt cache it wrote instead of each writing it again).
        'ui/chart.js': [{ text: ['Writing the chart.'], content: [toolUse('c1', 'write_file', { path: 'ui/chart.js', content: 'x' })], delayMs: 15 }, { text: ['FILES: ui/chart.js'] }],
        'ui/table.js': [{ content: [toolUse('t1', 'write_file', { path: 'ui/table.js', content: 'y' })], delayMs: 15 }, { text: ['FILES: ui/table.js'] }]
      }
    })
    const { opts, executed, agents } = harness(client)
    expect(await runWidgetToolLoop(opts as never)).toBe('Wired.')
    // Agent 1 asked first; agent 2 opened its first round at agent 1's first byte, before
    // either reached its second round — staggered, still in parallel.
    expect(calls.map((c) => c.who).slice(0, 3)).toEqual(['parent', 'ui/chart.js', 'ui/table.js'])
    expect(executed.filter((e) => e.name === 'write_file').map((e) => e.agent)).toEqual(['team~1', 'team~2'])
    expect(agents.filter((a) => a.state === 'working').map((a) => a.id)).toEqual(['team~1', 'team~2'])
    const report = resultFor(calls, 'team')!
    expect(report.is_error).toBeUndefined()
    expect(report.content).toMatch(/## Agent 1 \(build — ui\/chart\.js\)\nFiles written: ui\/chart\.js/)
    expect(report.content).toMatch(/## Agent 2 \(build — ui\/table\.js\)\nFiles written: ui\/table\.js/)
    // The third owned a file a running sibling owns: refused, reported, the team still ran.
    expect(report.content).toMatch(/## Agent 3 \(build — ui\/chart\.js\) — not run\n.*already owned/)
    // …and it shows on the team's board as failed, not only in the builder's tool result.
    expect(agents.find((a) => a.id === 'team~3')).toMatchObject({ state: 'failed', team: 'team', role: 'build' })
  })

  it('runs at most 8 build agents at once, but lets a finished team\'s slots be reused', async () => {
    const nine = Array.from({ length: 9 }, (_, i) => ({ role: 'build', task: `module ${i}`, files: [`m/${i}.js`] }))
    const { client, calls } = routedClient({
      parent: [
        { content: [toolUse('t1', 'run_agents', { agents: nine })] },
        { content: [toolUse('t2', 'run_agents', { agents: [{ role: 'build', task: 'redo', files: ['m/redo.js'] }] })] },
        { text: ['Done.'] }
      ]
    })
    const { opts } = harness(client)
    expect(await runWidgetToolLoop(opts as never)).toBe('Done.')
    // run_agents takes the first 8 entries (the crew width).
    expect(resultFor(calls, 't1')!.content.match(/## Agent \d/g)).toHaveLength(8)
    // A second team after the first reported is admitted: 8 is a width, not a lifetime.
    const second = resultFor(calls, 't2')!
    expect(second.is_error).toBeUndefined()
    expect(second.content).not.toMatch(/used up|already running/)
  })

  it('stops one agent on the owner\'s Stop; its files are reported as not written', async () => {
    const stops = new Map<string, AbortController>()
    const stopSignal = (id: string) => {
      if (!stops.has(id)) stops.set(id, new AbortController())
      return stops.get(id)!.signal
    }
    const { client, calls } = routedClient({
      parent: [
        { content: [toolUse('team', 'run_agents', { agents: [
          { role: 'build', task: 'chart', files: ['ui/chart.js'] },
          { role: 'build', task: 'table', files: ['ui/table.js'] }
        ] })] },
        { text: ['Wired.'] }
      ],
      children: {
        'ui/chart.js': [{ text: ['Chart.'], content: [toolUse('c1', 'write_file', { path: 'ui/chart.js', content: 'x' })] }, { text: ['FILES: ui/chart.js'] }],
        'ui/table.js': [{ text: ['Table…'], delayMs: 200 }]
      }
    })
    const { opts, agents } = harness(client, { agents: { deadlineAt: Date.now() + 600_000, stopSignal } })
    setTimeout(() => {
      stopSignal('team~2')
      stops.get('team~2')!.abort()
    }, 30)
    expect(await runWidgetToolLoop(opts as never)).toBe('Wired.')
    const done = agents.filter((a) => a.state !== 'working')
    expect(done.find((a) => a.id === 'team~2')).toMatchObject({ state: 'stopped' })
    expect(done.find((a) => a.id === 'team~1')).toMatchObject({ state: 'done' })
    const report = resultFor(calls, 'team')!.content
    expect(report).toMatch(/## Agent 2 \(build — ui\/table\.js\)\nThe user stopped this agent before it finished/)
    expect(report).toMatch(/Not written: ui\/table\.js/)
  })

  it('reports each finished agent\'s whole spend, model and first byte for the board', async () => {
    const { client } = routedClient({
      parent: [
        { content: [toolUse('team', 'run_agents', { agents: [{ role: 'build', task: 'chart', files: ['ui/chart.js'] }] })] },
        { text: ['ok'] }
      ],
      children: {
        'ui/chart.js': [{ text: ['FILES'], usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 5000 } }]
      }
    })
    const { opts, agents } = harness(client)
    await runWidgetToolLoop(opts as never)
    const done = agents.find((a) => a.id === 'team~1' && a.state === 'done')!
    expect(done.usage).toEqual({ inputTokens: 1200, outputTokens: 300, cacheReadTokens: 5000, cacheWriteTokens: 0 })
    expect(done.model).toBe('claude-sonnet-4-6')
    expect(done.firstByteMs).toBeTypeOf('number')
  })
})

// The composer's Turbo button (see ~/codegen/teamMode): off = ONE agent, step by step; on = a
// team of up to 20 at once. The loop enforces it, so every executor holds a turn to it.
describe('team mode — the Turbo button', () => {
  /** The text of the last user message the builder's FIRST request carried. */
  function currentTurnText(calls: { who: string; args: Record<string, unknown> }[]): string {
    const first = calls.find((c) => c.who === 'parent')!
    const messages = first.args.messages as { role: string; content: unknown }[]
    const last = messages[messages.length - 1]!
    return typeof last.content === 'string'
      ? last.content
      : (last.content as { text?: string }[]).map((b) => b.text ?? '').join('\n')
  }

  it('solo (Turbo off) refuses every delegation and tells the builder so up front', async () => {
    const { client, calls } = routedClient({
      parent: [
        { content: [toolUse('t1', 'run_agents', { agents: [{ role: 'build', task: 'chart', files: ['ui/chart.js'] }] }), toolUse('r1', 'run_agent', { role: 'research', task: 'find an API' })] },
        { text: ['Done myself.'] }
      ]
    })
    const { opts, executed } = harness(client, { team: 'solo' })
    expect(await runWidgetToolLoop(opts as never)).toBe('Done myself.')
    expect(currentTurnText(calls)).toMatch(/Turbo is OFF: this turn runs as ONE agent/)
    // No child ever ran: every request went to the builder.
    expect(calls.every((c) => c.who === 'parent')).toBe(true)
    expect(executed.some((e) => e.agent)).toBe(false)
    expect(resultFor(calls, 't1')!.content).toMatch(/## Agent 1 .* — not run\nTurbo is off/)
    expect(resultFor(calls, 'r1')).toMatchObject({ is_error: true, content: expect.stringMatching(/^Turbo is off/) })
  })

  it('turbo runs up to 20 build agents at once and tells the builder it may', async () => {
    const many = Array.from({ length: 22 }, (_, i) => ({ role: 'build', task: `module ${i}`, files: [`m/${i}.js`] }))
    const { client, calls } = routedClient({
      parent: [
        { content: [toolUse('t1', 'run_agents', { agents: many })] },
        { text: ['Done.'] }
      ]
    })
    const { opts } = harness(client, { team: 'turbo' })
    expect(await runWidgetToolLoop(opts as never)).toBe('Done.')
    expect(currentTurnText(calls)).toMatch(/TURBO is ON: .* up to 20 build agents at once/)
    const report = resultFor(calls, 't1')!.content
    expect(report.match(/## Agent \d+/g)).toHaveLength(20)
    expect(report).not.toMatch(/already running/)
    expect(new Set(calls.filter((c) => c.who !== 'parent').map((c) => c.who)).size).toBe(20)
  })

  it('a turn that names no mode keeps the original width of 8 and gets no note', async () => {
    const nine = Array.from({ length: 9 }, (_, i) => ({ role: 'build', task: `module ${i}`, files: [`m/${i}.js`] }))
    const { client, calls } = routedClient({ parent: [{ content: [toolUse('t1', 'run_agents', { agents: nine })] }, { text: ['Done.'] }] })
    const { opts } = harness(client)
    await runWidgetToolLoop(opts as never)
    expect(currentTurnText(calls)).not.toMatch(/Turbo/)
    expect(resultFor(calls, 't1')!.content.match(/## Agent \d/g)).toHaveLength(8)
  })

  it('the note rides the current turn only, so the cached leading block is the same in both modes', async () => {
    const solo = routedClient({ parent: [{ text: ['ok'] }] })
    await runWidgetToolLoop(harness(solo.client, { team: 'solo' }).opts as never)
    const turbo = routedClient({ parent: [{ text: ['ok'] }] })
    await runWidgetToolLoop(harness(turbo.client, { team: 'turbo' }).opts as never)
    const lead = (c: typeof solo.calls) => JSON.stringify((c[0]!.args.messages as unknown[])[0])
    expect(lead(solo.calls)).toBe(lead(turbo.calls))
    expect(JSON.stringify(solo.calls[0]!.args.tools)).toBe(JSON.stringify(turbo.calls[0]!.args.tools))
  })
})
