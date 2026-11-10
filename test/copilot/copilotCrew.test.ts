// @vitest-environment node
// The Copilot crew engine: up to MAX_CREW lanes run at once behind the stagger gate,
// each fails or stops alone, the director gets every report back in one result, and a
// resumed crew continues only its unfinished lanes.
import { describe, expect, it, vi } from 'vitest'
import type { AnthropicLike, MessageParam } from '~/copilot/copilotAgentLoop'
import { runCopilotCrew, type RunCopilotCrewOptions } from '~/copilot/copilotCrew'
import { createCopilotEventRecorder, crewUsageOf } from '~/copilot/copilotEvents'
import { CREW_REPORT_MAX_CHARS } from '~/copilot/copilotContract'
import type { CopilotCrew, CopilotCrewOp, CopilotEvent } from '~/copilot/copilotTypes'
import { MAX_CREW } from '~/crew/crewTypes'

type Script = (messages: MessageParam[], call: number) => {
  events?: unknown[]
  final: Record<string, unknown>
  delayMs?: number
  error?: Error
}

/** A fake client that routes each request to its lane by the lane's brief. */
function laneClient(scripts: Record<number, Script>) {
  const started: number[] = []
  const calls = new Map<number, number>()
  const laneOf = (messages: MessageParam[]) => {
    const first = messages[0]?.content
    const text = typeof first === 'string' ? first : JSON.stringify(first)
    const m = /agent (\d+) of/.exec(text)
    return m ? Number(m[1]) - 1 : -1
  }
  const client = {
    messages: {
      stream(args: Record<string, unknown>, options?: { signal?: AbortSignal }) {
        const messages = args.messages as MessageParam[]
        const lane = laneOf(messages)
        started.push(lane)
        const n = (calls.get(lane) ?? 0) + 1
        calls.set(lane, n)
        const fallback: Script = () => ({ final: { content: [{ type: 'text', text: `report ${lane}` }], stop_reason: 'end_turn' } })
        const turn: ReturnType<Script> = (scripts[lane] ?? fallback)(messages, n)
        return {
          async *[Symbol.asyncIterator]() {
            if (turn.delayMs) {
              await new Promise<void>((resolve, reject) => {
                const t = setTimeout(resolve, turn.delayMs)
                options?.signal?.addEventListener('abort', () => {
                  clearTimeout(t)
                  reject(new Error('aborted'))
                }, { once: true })
              })
            }
            if (turn.error) throw turn.error
            for (const ev of turn.events ?? [{ type: 'message_start' }]) yield ev
          },
          finalMessage: async () => turn.final
        }
      }
    }
  } as unknown as AnthropicLike
  return { client, started, calls }
}

const answer = (text: string, usage = { input_tokens: 100, output_tokens: 10 }) => ({
  events: [
    { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 }
  ],
  final: { content: [{ type: 'text', text }], stop_reason: 'end_turn', usage }
})

function agents(n: number) {
  return Array.from({ length: n }, (_, i) => ({ title: `Part ${i + 1}`, task: `Do part ${i + 1}` }))
}

function baseOpts(client: AnthropicLike, over: Partial<RunCopilotCrewOptions> = {}): RunCopilotCrewOptions {
  const ops: CopilotCrewOp[] = []
  return {
    toolUseId: 'tu_crew',
    input: { title: 'Desk', agents: agents(3) },
    client,
    model: 'claude-sonnet-5-5',
    tuning: {},
    system: 'lane system',
    serverTools: [],
    clientTools: [],
    makeExecutor: () => async () => ({ content: 'tool ok' }),
    onOp: (op) => ops.push(op),
    maxTokens: 1000,
    ...over
  }
}

/** Record ops onto a run_agents step, exactly as the browser and the runner do. */
function recordInto(): { events: CopilotEvent[], onOp: (op: CopilotCrewOp) => void, crew: () => CopilotCrew | undefined } {
  const events: CopilotEvent[] = []
  const recorder = createCopilotEventRecorder(() => events)
  recorder.onEvent({ kind: 'tool-run', toolUseId: 'tu_crew', name: 'run_agents', input: {} })
  return {
    events,
    onOp: (op) => recorder.onCrew('tu_crew', op),
    crew: () => {
      const step = events[0]
      return step?.type === 'tool' ? step.crew : undefined
    }
  }
}

describe('runCopilotCrew', () => {
  it('runs every lane and returns all reports in one result', async () => {
    const { client } = laneClient({
      0: () => answer('RESULT: BTC chart built'),
      1: () => answer('RESULT: ETH chart built'),
      2: () => answer('RESULT: SOL chart built')
    })
    const rec = recordInto()
    const result = await runCopilotCrew(baseOpts(client, { onOp: rec.onOp }))
    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('All 3 agents finished.')
    expect(result.content).toContain('## Agent 1 — Part 1 (done)\nRESULT: BTC chart built')
    expect(result.content).toContain('## Agent 3 — Part 3 (done)\nRESULT: SOL chart built')
    const crew = rec.crew()!
    expect(crew.title).toBe('Desk')
    expect(crew.endedAt).toBeTypeOf('number')
    expect(crew.lanes.map((l) => l.status)).toEqual(['done', 'done', 'done'])
    expect(crew.lanes[0]!.id).toBe('tu_crew~0')
    expect(crew.lanes[0]!.rounds).toBe(1)
    expect(crew.lanes[0]!.firstByteAt).toBeTypeOf('number')
    // Each lane recorded its own timeline.
    expect(crew.lanes[1]!.events.some((e) => e.type === 'text' && e.text.includes('ETH'))).toBe(true)
  })

  it('starts lane 0 first and the rest at its first stream event (one cache write)', async () => {
    const { client, started } = laneClient({
      0: () => ({ ...answer('zero'), delayMs: 30 })
    })
    const order: string[] = []
    const run = runCopilotCrew(baseOpts(client, {
      input: { agents: agents(4) },
      onOp: (op) => {
        if (op.op === 'meta' && op.meta.firstByteAt) order.push(`first:${op.lane}`)
        if (op.op === 'meta' && op.meta.status === 'working') order.push(`working:${op.lane}`)
      }
    }))
    await new Promise((r) => setTimeout(r, 10))
    // Only lane 0 has asked the model while it has not streamed yet.
    expect(started).toEqual([0])
    await run
    expect(started[0]).toBe(0)
    expect(new Set(started)).toEqual(new Set([0, 1, 2, 3]))
    expect(order.indexOf('first:tu_crew~0')).toBeLessThan(order.indexOf('working:tu_crew~1'))
  })

  it('caps the crew at MAX_CREW lanes', async () => {
    const { client, started } = laneClient({})
    await runCopilotCrew(baseOpts(client, { input: { agents: agents(MAX_CREW + 3) } }))
    expect(new Set(started).size).toBe(MAX_CREW)
  })

  it('refuses a call with no agents', async () => {
    const { client } = laneClient({})
    const result = await runCopilotCrew(baseOpts(client, { input: { agents: [] } }))
    expect(result.isError).toBe(true)
    expect(result.content).toMatch(/needs agents/)
  })

  it('fails one lane alone and tells the director which', async () => {
    const { client } = laneClient({
      1: () => ({ final: {}, error: new Error('model exploded') })
    })
    const rec = recordInto()
    const result = await runCopilotCrew(baseOpts(client, { onOp: rec.onOp }))
    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('1 of 3 agents failed')
    expect(result.content).toContain('## Agent 2 — Part 2 (failed)\nThis agent failed: model exploded.')
    expect(rec.crew()!.lanes.map((l) => l.status)).toEqual(['done', 'failed', 'done'])
    expect(rec.crew()!.lanes[1]!.error).toBe('model exploded')
  })

  it('stops one lane on the user\'s Stop and lets the others finish', async () => {
    const stops = new Map<string, AbortController>()
    const signalFor = (id: string) => {
      if (!stops.has(id)) stops.set(id, new AbortController())
      return stops.get(id)!.signal
    }
    const { client } = laneClient({
      1: () => ({ ...answer('slow'), delayMs: 200 })
    })
    const rec = recordInto()
    const run = runCopilotCrew(baseOpts(client, { onOp: rec.onOp, laneSignal: signalFor }))
    setTimeout(() => {
      signalFor('tu_crew~1')
      stops.get('tu_crew~1')!.abort()
    }, 20)
    const result = await run
    expect(rec.crew()!.lanes.map((l) => l.status)).toEqual(['done', 'stopped', 'done'])
    expect(result.content).toContain('(stopped)')
    expect(result.content).toContain('Stopped by the user')
  })

  it('gives each lane its own credit hold; a lane the balance cannot fund fails alone', async () => {
    const { client } = laneClient({})
    const finished: Array<{ lane: string, out: number }> = []
    const openGate = vi.fn(async (laneId: string) => {
      if (laneId === 'tu_crew~2') throw Object.assign(new Error('Insufficient credits'), { statusCode: 402 })
      return {
        maxTokens: 500,
        finish: async (usage: { outputTokens: number }) => {
          finished.push({ lane: laneId, out: usage.outputTokens })
          return 7
        }
      }
    })
    const rec = recordInto()
    await runCopilotCrew(baseOpts(client, { onOp: rec.onOp, openGate }))
    expect(openGate).toHaveBeenCalledTimes(3)
    const lanes = rec.crew()!.lanes
    expect(lanes[2]!.status).toBe('failed')
    expect(lanes[2]!.error).toBe('not enough credits for this agent')
    expect(finished.map((f) => f.lane).sort()).toEqual(['tu_crew~0', 'tu_crew~1'])
    expect(lanes[0]!.credits).toBe(7)
  })

  it('reports the prose after the last tool call, capped', async () => {
    const long = 'x'.repeat(CREW_REPORT_MAX_CHARS + 500)
    const { client } = laneClient({
      0: (_m, call) => call === 1
        ? {
            events: [
              { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
              { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Let me look.' } },
              { type: 'content_block_stop', index: 0 }
            ],
            final: { content: [{ type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: 't1', name: 'list_widgets', input: {} }], stop_reason: 'tool_use' }
          }
        : answer(long)
    })
    const result = await runCopilotCrew(baseOpts(client, { input: { agents: agents(1) } }))
    expect(result.content).not.toContain('Let me look.')
    expect(result.content).toContain('(report truncated)')
  })

  it('records a lane\'s widgets and its current step on the board', async () => {
    const { client } = laneClient({
      0: (_m, call) => call === 1
        ? { final: { content: [{ type: 'tool_use', id: 'w1', name: 'create_widget', input: { prompt: 'BTC 1h candles' } }], stop_reason: 'tool_use' } }
        : answer('RESULT: built')
    })
    const rec = recordInto()
    const lives: string[] = []
    await runCopilotCrew(baseOpts(client, {
      input: { agents: agents(1) },
      makeExecutor: (_lane, onProgress) => async (_name, _input, useId) => {
        onProgress(useId, { build: { widgetId: 'wid-1', mode: 'create', title: 'BTC chart' } })
        return { content: 'Created' }
      },
      onOp: (op) => {
        rec.onOp(op)
        const live = rec.crew()?.lanes[0]?.live
        if (live) lives.push(live)
      }
    }))
    const lane = rec.crew()!.lanes[0]!
    expect(lane.widgets).toEqual([{ id: 'wid-1', title: 'BTC chart' }])
    expect(lane.toolCount).toBe(1)
    expect(lives).toContain('widget.create · BTC 1h candles')
    // The lane's own step carries the build pointer, so the drawer streams it.
    const step = lane.events.find((e) => e.type === 'tool')
    expect(step?.type === 'tool' && step.build?.widgetId).toBe('wid-1')
  })

  it('leaves lanes resumable when the whole run goes down', async () => {
    const ac = new AbortController()
    const { client } = laneClient({
      0: () => ({ ...answer('slow'), delayMs: 200 }),
      1: () => ({ ...answer('slow'), delayMs: 200 })
    })
    const rec = recordInto()
    const run = runCopilotCrew(baseOpts(client, { input: { agents: agents(2) }, onOp: rec.onOp, signal: ac.signal }))
    setTimeout(() => ac.abort(), 20)
    const result = await run
    expect(result.isError).toBe(true)
    expect(result.content).toMatch(/interrupted/)
    // Not failed, not stopped: a resume continues them.
    expect(rec.crew()!.lanes.map((l) => l.status)).not.toContain('failed')
    expect(rec.crew()!.lanes.map((l) => l.status)).not.toContain('stopped')
  })

  it('resumes: finished lanes keep their reports, unfinished ones continue from their transcript', async () => {
    const { client, started } = laneClient({
      1: (messages) => answer(`continued from ${messages.length} messages`)
    })
    const crew: CopilotCrew = {
      title: 'Desk',
      startedAt: 1,
      lanes: [
        { id: 'tu_crew~0', index: 0, title: 'Part 1', task: 'Do part 1', status: 'done', rounds: 2, toolCount: 1, report: 'RESULT: one', events: [] },
        { id: 'tu_crew~1', index: 1, title: 'Part 2', task: 'Do part 2', status: 'working', rounds: 1, toolCount: 1, events: [] }
      ]
    }
    const transcript: MessageParam[] = [
      { role: 'user', content: 'You are agent 2 of 2: "Part 2".' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'x', name: 'list_widgets', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'none' }] }
    ]
    const result = await runCopilotCrew(baseOpts(client, {
      input: {},
      resume: { crew, lanes: { 'tu_crew~1': { status: 'working', transcript, rounds: 1 } } }
    }))
    expect(started).toEqual([1])
    expect(result.content).toContain('## Agent 1 — Part 1 (done)\nRESULT: one')
    expect(result.content).toContain('continued from 3 messages')
  })
})

describe('crewUsageOf', () => {
  it('sums every lane of every crew in a turn', () => {
    const lane = (out: number) => ({ id: 'l', index: 0, title: 't', task: 't', status: 'done' as const, rounds: 1, toolCount: 0, events: [], usage: { inputTokens: 1, outputTokens: out, cacheReadTokens: 0, cacheWriteTokens: 0 } })
    const events: CopilotEvent[] = [
      { id: 'a', type: 'tool', useId: 'u', name: 'run_agents', kind: 'crew', title: 'crew.run', status: 'done', startedAt: 0, crew: { startedAt: 0, lanes: [lane(5), lane(7)] } },
      { id: 'b', type: 'text', text: 'hi' }
    ]
    expect(crewUsageOf(events)).toEqual({ inputTokens: 2, outputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0 })
    expect(crewUsageOf([])).toBeUndefined()
  })
})
