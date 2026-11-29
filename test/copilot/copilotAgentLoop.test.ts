// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { runCopilotAgentLoop, withRollingCacheBreakpoint, type AnthropicLike, type LoopEvent } from '~/copilot/copilotAgentLoop'

// A fake Anthropic client whose messages.stream() replays a scripted sequence of
// turns. Each turn = { events: streamEvents, final: finalMessage }. The stream is
// async-iterable (the loop does `for await (const ev of stream)`) and exposes
// finalMessage() which resolves to the turn's authoritative content + stop_reason.
type Turn = { events?: unknown[]; final: Record<string, unknown> }

function fakeClient(turns: Turn[]) {
  const streamArgs: Record<string, unknown>[] = []
  const optsSeen: ({ signal?: AbortSignal } | undefined)[] = []
  let i = 0
  const client = {
    messages: {
      stream(args: Record<string, unknown>, options?: { signal?: AbortSignal }) {
        streamArgs.push(args)
        optsSeen.push(options)
        const turn = turns[i++] ?? { events: [], final: { content: [], stop_reason: 'end_turn' } }
        const events = turn.events ?? []
        return {
          async *[Symbol.asyncIterator]() {
            for (const ev of events) yield ev
          },
          finalMessage: async () => turn.final
        }
      }
    }
  } as unknown as AnthropicLike
  return { client, streamArgs, optsSeen }
}

const base = {
  model: 'claude-opus-4-8',
  maxTokens: 100,
  system: 'sys',
  messages: [{ role: 'user' as const, content: 'hello' }],
  serverTools: [{ type: 'web_search_20260209', name: 'web_search' }],
  clientTools: [{ name: 'list_connections', description: 'd', input_schema: { type: 'object' as const, properties: {} } }],
  executeTool: async () => ({ content: 'unused' }),
  onEvent: () => {}
}

describe('runCopilotAgentLoop', () => {
  it('streams thinking + text deltas as events and reports usage on a single end_turn turn', async () => {
    const { client, streamArgs } = fakeClient([
      {
        events: [
          { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'let me think' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'content_block_start', index: 1, content_block: { type: 'text' } },
          { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hello ' } },
          { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'world' } },
          { type: 'content_block_stop', index: 1 }
        ],
        final: {
          content: [{ type: 'thinking', thinking: 'let me think' }, { type: 'text', text: 'Hello world' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 12, output_tokens: 8 }
        }
      }
    ])
    const events: LoopEvent[] = []
    const usages: unknown[] = []
    await runCopilotAgentLoop({ ...base, client, onEvent: (e) => events.push(e), onUsage: (u) => usages.push(u) })

    const kinds = events.map((e) => e.kind)
    expect(kinds).toEqual([
      'thinking-start', 'thinking-delta', 'thinking-stop',
      'text-start', 'text-delta', 'text-delta', 'text-stop'
    ])
    expect(events.filter((e) => e.kind === 'text-delta').map((e) => (e as { delta: string }).delta)).toEqual(['Hello ', 'world'])
    expect(usages).toEqual([{ inputTokens: 12, outputTokens: 8, cacheReadTokens: 0, cacheWriteTokens: 0 }])
    expect(streamArgs).toHaveLength(1) // no tool round-trip
    // The server + client tools are merged into the request.
    expect((streamArgs[0]!.tools as unknown[]).length).toBe(2)
  })

  it('executes a client tool, echoes the assistant content verbatim, and feeds back a tool_result', async () => {
    const toolBlock = { type: 'tool_use', id: 'tu_1', name: 'list_connections', input: { foo: 'bar' } }
    const { client, streamArgs } = fakeClient([
      {
        events: [{ type: 'content_block_start', index: 0, content_block: toolBlock }],
        final: { content: [{ type: 'thinking', thinking: 'need connections' }, toolBlock], stop_reason: 'tool_use' }
      },
      { final: { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } }
    ])
    const executeTool = vi.fn(async () => ({ content: 'CONN_LIST', meta: { connected: [] } }))
    const events: LoopEvent[] = []
    await runCopilotAgentLoop({ ...base, client, executeTool, onEvent: (e) => events.push(e) })

    expect(executeTool).toHaveBeenCalledWith('list_connections', { foo: 'bar' }, 'tu_1')
    expect(streamArgs).toHaveLength(2) // round-trip happened

    // Round 2 carried: original user, assistant(content verbatim incl. thinking+tool_use), user(tool_result).
    const msgs = streamArgs[1]!.messages as { role: string; content: unknown }[]
    expect(msgs).toHaveLength(3)
    expect(msgs[1]!.role).toBe('assistant')
    expect(msgs[1]!.content).toEqual([{ type: 'thinking', thinking: 'need connections' }, toolBlock])
    expect(msgs[2]!.content).toMatchObject([{ type: 'tool_result', tool_use_id: 'tu_1', content: 'CONN_LIST' }])

    // The step is recorded as tool-start (stream) → tool-run → tool-result (final).
    const kinds = events.map((e) => e.kind)
    expect(kinds).toContain('tool-start')
    expect(kinds).toContain('tool-run')
    expect(kinds).toContain('tool-result')
  })

  it('marks a thrown executor error on the tool_result instead of failing the run', async () => {
    const toolBlock = { type: 'tool_use', id: 'tu_1', name: 'list_connections', input: {} }
    const { client, streamArgs } = fakeClient([
      { final: { content: [toolBlock], stop_reason: 'tool_use' } },
      { final: { content: [{ type: 'text', text: 'recovered' }], stop_reason: 'end_turn' } }
    ])
    const events: LoopEvent[] = []
    await runCopilotAgentLoop({
      ...base, client,
      executeTool: async () => { throw new Error('boom') },
      onEvent: (e) => events.push(e)
    })
    const result = (streamArgs[1]!.messages as { content: unknown }[])[2]!.content
    expect(result).toMatchObject([{ type: 'tool_result', tool_use_id: 'tu_1', content: expect.stringContaining('boom'), is_error: true }])
  })

  it('resumes on pause_turn by echoing the assistant content with no tool_result turn', async () => {
    const serverUse = { type: 'server_tool_use', id: 'srv_1', input: { query: 'nvda earnings' } }
    const { client, streamArgs } = fakeClient([
      { final: { content: [serverUse], stop_reason: 'pause_turn' } },
      { final: { content: [{ type: 'text', text: 'answer' }], stop_reason: 'end_turn' } }
    ])
    await runCopilotAgentLoop({ ...base, client })
    expect(streamArgs).toHaveLength(2)
    const msgs = streamArgs[1]!.messages as { role: string; content: unknown }[]
    // original user + echoed assistant(content); NO user tool_result turn.
    expect(msgs).toHaveLength(2)
    expect(msgs[1]!.role).toBe('assistant')
  })

  it('emits web_search steps from server_tool_use + web_search_tool_result blocks', async () => {
    const { client } = fakeClient([
      {
        events: [
          { type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'srv_1', input: { query: 'btc price' } } },
          {
            type: 'content_block_start',
            index: 1,
            content_block: {
              type: 'web_search_tool_result',
              tool_use_id: 'srv_1',
              content: [
                { type: 'web_search_result', title: 'BTC hits high', url: 'https://ex.com/a' },
                { type: 'web_search_result', url: 'https://ex.com/b' }
              ]
            }
          }
        ],
        final: { content: [{ type: 'text', text: 'BTC is up' }], stop_reason: 'end_turn' }
      }
    ])
    const events: LoopEvent[] = []
    await runCopilotAgentLoop({ ...base, client, onEvent: (e) => events.push(e) })
    const start = events.find((e) => e.kind === 'search-start') as { query?: string } | undefined
    const result = events.find((e) => e.kind === 'search-result') as { results: { title: string; url: string }[] } | undefined
    expect(start?.query).toBe('btc price')
    expect(result?.results).toEqual([
      { title: 'BTC hits high', url: 'https://ex.com/a' },
      { title: 'https://ex.com/b', url: 'https://ex.com/b' } // title falls back to url
    ])
  })

  it('emits a refusal event and stops on stop_reason refusal', async () => {
    const { client, streamArgs } = fakeClient([
      { final: { content: [{ type: 'text', text: 'I cannot help with that.' }], stop_reason: 'refusal' } },
      { final: { content: [{ type: 'text', text: 'should not run' }], stop_reason: 'end_turn' } }
    ])
    const events: LoopEvent[] = []
    await runCopilotAgentLoop({ ...base, client, onEvent: (e) => events.push(e) })
    expect(streamArgs).toHaveLength(1) // stopped after the refusal
    const refusal = events.find((e) => e.kind === 'refusal') as { explanation?: string } | undefined
    expect(refusal).toBeTruthy()
    expect(refusal?.explanation).toBe('I cannot help with that.')
  })

  it('threads the AbortSignal into stream() and throws before opening another turn once aborted', async () => {
    const toolBlock = { type: 'tool_use', id: 'tu', name: 'list_connections', input: {} }
    const { client, optsSeen } = fakeClient([
      { final: { content: [toolBlock], stop_reason: 'tool_use' } },
      { final: { content: [{ type: 'text', text: 'never' }], stop_reason: 'end_turn' } }
    ])
    const ac = new AbortController()
    await expect(runCopilotAgentLoop({
      ...base, client,
      signal: ac.signal,
      executeTool: async () => { ac.abort(); return { content: 'x' } }
    })).rejects.toThrow('aborted')
    expect(optsSeen[0]).toEqual({ signal: ac.signal })
    expect(optsSeen).toHaveLength(1) // round 2 never opened
  })

  it('stops at maxRounds rather than looping forever on repeated tool calls', async () => {
    const toolTurn: Turn = { final: { content: [{ type: 'tool_use', id: 'tu', name: 'list_connections', input: {} }], stop_reason: 'tool_use' } }
    const { client, streamArgs } = fakeClient([toolTurn, toolTurn, toolTurn, toolTurn])
    await runCopilotAgentLoop({ ...base, client, maxRounds: 2, executeTool: async () => ({ content: 'r' }) })
    expect(streamArgs).toHaveLength(2)
  })

  it('raises the cap to phoneMaxRounds once the turn operates a phone', async () => {
    const phoneTurn: Turn = { final: { content: [{ type: 'tool_use', id: 'tu', name: 'phone', input: { op: 'screenshot' } }], stop_reason: 'tool_use' } }
    const { client, streamArgs } = fakeClient([phoneTurn, phoneTurn, phoneTurn, phoneTurn, phoneTurn])
    await runCopilotAgentLoop({ ...base, client, maxRounds: 2, phoneMaxRounds: 4, executeTool: async () => ({ content: 'r' }) })
    expect(streamArgs).toHaveLength(4)
    // Other tools keep the normal cap.
    const other = fakeClient([
      { final: { content: [{ type: 'tool_use', id: 'tu', name: 'list_connections', input: {} }], stop_reason: 'tool_use' } },
      { final: { content: [{ type: 'tool_use', id: 'tu', name: 'list_connections', input: {} }], stop_reason: 'tool_use' } },
      { final: { content: [{ type: 'tool_use', id: 'tu', name: 'list_connections', input: {} }], stop_reason: 'tool_use' } }
    ])
    await runCopilotAgentLoop({ ...base, client: other.client, maxRounds: 2, phoneMaxRounds: 4, executeTool: async () => ({ content: 'r' }) })
    expect(other.streamArgs).toHaveLength(2)
  })
})

describe('withRollingCacheBreakpoint', () => {
  it('caches the conversation up to the newest block on every round, without touching the stored transcript', async () => {
    const toolBlock = { type: 'tool_use', id: 'tu_1', name: 'list_connections', input: {} }
    const { client, streamArgs } = fakeClient([
      { final: { content: [toolBlock], stop_reason: 'tool_use' } },
      { final: { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } }
    ])
    let stored: unknown[] = []
    await runCopilotAgentLoop({ ...base, client, executeTool: async () => ({ content: 'BIG_CHUNK' }), onRound: (m) => { stored = m } })

    // Round 1: the user's question (a string) becomes a cached text block.
    expect(streamArgs[0]!.messages).toEqual([{ role: 'user', content: [{ type: 'text', text: 'hello', cache_control: { type: 'ephemeral' } }] }])
    // Round 2: the breakpoint moves to the newest tool_result; earlier turns are sent as-is.
    const sent = streamArgs[1]!.messages as { content: unknown }[]
    expect(sent[0]!.content).toBe('hello')
    expect(sent.at(-1)!.content).toEqual([{ type: 'tool_result', tool_use_id: 'tu_1', content: 'BIG_CHUNK', cache_control: { type: 'ephemeral' } }])
    // The transcript handed to onRound (checkpoints, history) carries no cache_control.
    expect(JSON.stringify(stored)).not.toContain('cache_control')
  })

  it('leaves an empty conversation alone', () => {
    expect(withRollingCacheBreakpoint([])).toEqual([])
  })

  it('runs a round\'s tool calls at the same time and returns the results in order', async () => {
    const a = { type: 'tool_use', id: 'tu_a', name: 'market_history', input: { symbol: 'BTC' } }
    const b = { type: 'tool_use', id: 'tu_b', name: 'market_history', input: { symbol: 'ETH' } }
    const { client, streamArgs } = fakeClient([
      { final: { content: [a, b], stop_reason: 'tool_use' } },
      { final: { content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } }
    ])
    let running = 0
    let peak = 0
    const executeTool = async (_name: string, input: Record<string, unknown>) => {
      running++
      peak = Math.max(peak, running)
      // ETH answers first: the results must still come back in the model's order.
      await new Promise((r) => setTimeout(r, input.symbol === 'BTC' ? 20 : 1))
      running--
      return { content: String(input.symbol) }
    }
    await runCopilotAgentLoop({ ...base, client, executeTool })
    expect(peak).toBe(2)
    const results = (streamArgs[1]!.messages as { content: unknown }[])[2]!.content as { tool_use_id: string, content: string }[]
    expect(results.map((r) => [r.tool_use_id, r.content])).toEqual([['tu_a', 'BTC'], ['tu_b', 'ETH']])
  })

  it('treats a screen/trade tool as a barrier: what follows starts after it', async () => {
    const screen = { type: 'tool_use', id: 'tu_s', name: 'create_screen', input: { name: 'Desk' } }
    const w1 = { type: 'tool_use', id: 'tu_1', name: 'create_widget', input: { prompt: 'one' } }
    const w2 = { type: 'tool_use', id: 'tu_2', name: 'create_widget', input: { prompt: 'two' } }
    const { client } = fakeClient([
      { final: { content: [screen, w1, w2], stop_reason: 'tool_use' } },
      { final: { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' } }
    ])
    const log: string[] = []
    let screenDone = false
    const executeTool = async (name: string, input: Record<string, unknown>) => {
      if (name === 'create_screen') {
        await new Promise((r) => setTimeout(r, 10))
        screenDone = true
        log.push('screen')
        return { content: 'screen' }
      }
      log.push(`${input.prompt}:${screenDone ? 'after' : 'BEFORE'}`)
      return { content: 'w' }
    }
    await runCopilotAgentLoop({ ...base, client, executeTool })
    expect(log).toEqual(['screen', 'one:after', 'two:after'])
  })

  it('re-executes a trailing pending tool_use turn first, marked as resumed', async () => {
    const pending = { type: 'tool_use', id: 'tu_p', name: 'run_agents', input: { agents: [] } }
    const { client, streamArgs } = fakeClient([
      { final: { content: [{ type: 'text', text: 'after the crew' }], stop_reason: 'end_turn' } }
    ])
    const calls: unknown[][] = []
    await runCopilotAgentLoop({
      ...base,
      client,
      messages: [{ role: 'user', content: 'go' }, { role: 'assistant', content: [pending] }],
      executeTool: async (...args) => {
        calls.push(args)
        return { content: 'CREW REPORT' }
      }
    })
    expect(calls).toEqual([['run_agents', { agents: [] }, 'tu_p', { resumed: true }]])
    const sent = streamArgs[0]!.messages as { role: string, content: unknown }[]
    expect(sent).toHaveLength(3)
    expect(sent[2]!.content).toMatchObject([{ type: 'tool_result', tool_use_id: 'tu_p', content: 'CREW REPORT' }])
  })

  it('snapshots the round with its pending calls before they run (onToolsStart)', async () => {
    const crew = { type: 'tool_use', id: 'tu_c', name: 'run_agents', input: {} }
    const { client } = fakeClient([
      { final: { content: [crew], stop_reason: 'tool_use' } },
      { final: { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' } }
    ])
    const seen: Array<{ last: string, names: string[] }> = []
    await runCopilotAgentLoop({
      ...base,
      client,
      executeTool: async () => ({ content: 'r' }),
      onToolsStart: (msgs, names) => seen.push({ last: msgs.at(-1)!.role, names })
    })
    expect(seen).toEqual([{ last: 'assistant', names: ['run_agents'] }])
  })

  it('reports the first stream event once', async () => {
    const { client } = fakeClient([
      { events: [{ type: 'content_block_start', index: 0, content_block: { type: 'text' } }, { type: 'content_block_stop', index: 0 }], final: { content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' } }
    ])
    const onFirstByte = vi.fn()
    await runCopilotAgentLoop({ ...base, client, onFirstByte })
    expect(onFirstByte).toHaveBeenCalledTimes(1)
  })
})
