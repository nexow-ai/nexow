// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import {
  runWidgetToolLoop,
  widgetGenerationTools,
  WIDGET_DOC_TOOLS,
  WIDGET_CHAT_TOOLS,
  type AnthropicLike
} from '~/codegen/widgetToolLoop'

// A fake Anthropic client whose messages.stream() replays a scripted sequence of
// turns. Each turn = { text: string[], inputJson?: { partial: string; snapshot: unknown }[], content: ContentBlock[] }; text deltas are
// emitted synchronously during on('text'), then finalMessage() resolves with the
// turn's content (which may include a tool_use block to drive another round).
function fakeClient(turns: { text: string[]; inputJson?: { partial: string; snapshot: unknown }[]; content?: unknown[]; usage?: unknown }[]) {
  const streamArgs: unknown[] = []
  let i = 0
  const client = {
    messages: {
      stream(args: Record<string, unknown>) {
        streamArgs.push(args)
        const turn = turns[i++] ?? { text: [], content: [] }
        return {
          on(event: string, cb: (...args: unknown[]) => void) {
            if (event === 'text') for (const d of turn.text) cb(d)
            if (event === 'inputJson') for (const j of turn.inputJson ?? []) cb(j.partial, j.snapshot)
            return this
          },
          finalMessage: async () => ({ content: turn.content ?? [], usage: turn.usage })
        }
      }
    }
  } as unknown as AnthropicLike
  return { client, streamArgs: streamArgs as Record<string, unknown>[] }
}

describe('runWidgetToolLoop', () => {
  const base = {
    model: 'm',
    maxTokens: 100,
    system: 'sys',
    userContent: 'make a chart',
    tools: WIDGET_DOC_TOOLS
  }

  it('streams a single turn live and returns its text when no tools are called', async () => {
    const { client, streamArgs } = fakeClient([{ text: ['export ', 'function render(){}'] }])
    const deltas: string[] = []
    const out = await runWidgetToolLoop({
      ...base,
      client,
      executeTool: async () => 'unused',
      onDelta: (d) => deltas.push(d)
    })
    expect(out).toBe('export function render(){}')
    expect(deltas).toEqual(['export ', 'function render(){}']) // streamed live
    expect(streamArgs).toHaveLength(1) // one round, no tool round-trip
    expect(streamArgs[0]!.tools).toBe(WIDGET_DOC_TOOLS)
  })

  it('executes a tool call, resets the display at the boundary, returns the FINAL turn', async () => {
    const { client, streamArgs } = fakeClient([
      // Round 1: model asks for a doc (tool turn — text is throwaway, reset on boundary).
      {
        text: ['(looking up the order endpoint)'],
        content: [{ type: 'tool_use', id: 'tu_1', name: 'get_venue_doc', input: { path: 'oanda/v20/endpoints/Order.md' } }]
      },
      // Round 2: model emits the real code.
      { text: ['export async function render(){ /* order */ }'], content: [{ type: 'text', text: '...' }] }
    ])
    const executeTool = vi.fn(async () => 'POST /v3/accounts/{id}/orders')
    const boundaries: number[] = []
    let display = ''
    const out = await runWidgetToolLoop({
      ...base,
      client,
      executeTool,
      onTurnBoundary: () => { boundaries.push(1); display = '' },
      onDelta: (d) => { display += d }
    })

    expect(executeTool).toHaveBeenCalledWith('get_venue_doc', { path: 'oanda/v20/endpoints/Order.md' })
    // Final turn is the returned code; the boundary reset cleared turn 1's text.
    expect(out).toBe('export async function render(){ /* order */ }')
    expect(display).toBe('export async function render(){ /* order */ }')
    expect(boundaries).toHaveLength(1) // exactly one boundary, between round 1 and 2

    // Round 2 carried the conversation: assistant tool_use echoed + the tool_result.
    const msgs = streamArgs[1]!.messages as { role: string; content: unknown }[]
    expect(msgs).toHaveLength(3) // user prompt, assistant(tool_use), user(tool_result)
    expect(msgs[1]!.role).toBe('assistant')
    expect(msgs[2]!.content).toMatchObject([
      { type: 'tool_result', tool_use_id: 'tu_1', content: 'POST /v3/accounts/{id}/orders' }
    ])
  })

  it('reports a thrown executor error back to the model instead of failing', async () => {
    const { client, streamArgs } = fakeClient([
      { text: [''], content: [{ type: 'tool_use', id: 'tu_1', name: 'get_venue_doc', input: { path: 'x' } }] },
      { text: ['final code'], content: [] }
    ])
    const out = await runWidgetToolLoop({
      ...base,
      client,
      executeTool: async () => { throw new Error('disk gone') },
      onDelta: () => {}
    })
    expect(out).toBe('final code')
    const toolResult = (streamArgs[1]!.messages as { content: unknown }[])[2]!.content
    expect(toolResult).toMatchObject([{ type: 'tool_result', content: expect.stringContaining('disk gone') }])
  })

  it('reports each completed turn\'s token usage through onUsage (tool turns billed too)', async () => {
    const { client } = fakeClient([
      {
        text: [''],
        content: [{ type: 'tool_use', id: 'tu', name: 'get_venue_doc', input: { path: 'x' } }],
        usage: { input_tokens: 100, output_tokens: 20 }
      },
      {
        text: ['code'],
        content: [],
        usage: { input_tokens: 300, output_tokens: 500, cache_read_input_tokens: 10, cache_creation_input_tokens: 4 }
      }
    ])
    const seen: unknown[] = []
    await runWidgetToolLoop({
      ...base,
      client,
      executeTool: async () => 'doc',
      onDelta: () => {},
      onUsage: (u) => seen.push(u)
    })
    expect(seen).toEqual([
      { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { inputTokens: 300, outputTokens: 500, cacheReadTokens: 10, cacheWriteTokens: 4 }
    ])
  })

  it('reports no usage when the response carries none (fake/partial message)', async () => {
    const { client } = fakeClient([{ text: ['code'] }])
    const onUsage = vi.fn()
    await runWidgetToolLoop({ ...base, client, executeTool: async () => '', onDelta: () => {}, onUsage })
    expect(onUsage).not.toHaveBeenCalled()
  })

  it('omits the tools field entirely when no tools are supplied', async () => {
    const { client, streamArgs } = fakeClient([{ text: ['code'] }])
    await runWidgetToolLoop({ ...base, tools: [], client, executeTool: async () => '', onDelta: () => {} })
    expect('tools' in streamArgs[0]!).toBe(false)
  })

  it('stops at maxRounds and returns the last turn rather than looping forever', async () => {
    // Every turn asks for a tool → would loop forever without the cap.
    const toolTurn = { text: ['…'], content: [{ type: 'tool_use', id: 'tu', name: 'get_venue_doc', input: { path: 'x' } }] }
    const { client, streamArgs } = fakeClient([toolTurn, toolTurn, toolTurn, toolTurn, toolTurn])
    const out = await runWidgetToolLoop({
      ...base,
      client,
      maxRounds: 3,
      executeTool: async () => 'doc',
      onDelta: () => {}
    })
    expect(streamArgs).toHaveLength(3) // capped
    expect(out).toBe('…') // last turn's text, not empty
  })
})

describe('runWidgetToolLoop chat mode', () => {
  const chatBase = { model: 'm', maxTokens: 100, system: 'sys', userContent: '', tools: WIDGET_CHAT_TOOLS }

  it('seeds the loop from history instead of userContent', async () => {
    const { client, streamArgs } = fakeClient([{ text: ['Sure — which venue?'], content: [] }])
    const history = [
      { role: 'user' as const, content: 'a forex chart' },
      { role: 'assistant' as const, content: 'OANDA or Binance?' },
      { role: 'user' as const, content: 'OANDA' }
    ]
    const out = await runWidgetToolLoop({ ...chatBase, client, history, executeTool: async () => '', onDelta: () => {} })
    expect(out).toBe('Sure — which venue?')
    // The conversation the client sent seeds the loop verbatim, except the LAST
    // message carries a cache breakpoint (see the caching describe block below).
    const sent = streamArgs[0]!.messages as { role: string; content: unknown }[]
    expect(sent).toHaveLength(3)
    expect(sent[0]).toEqual(history[0])
    expect(sent[1]).toEqual(history[1])
    expect(sent[2]!.content).toEqual([{ type: 'text', text: 'OANDA', cache_control: { type: 'ephemeral' } }])
  })

  it('captures write_widget code via the executor and returns the confirmation turn', async () => {
    const code = 'export async function render(ctx){ ctx.mount.textContent = "hi" }'
    const { client } = fakeClient([
      // Turn 1: the model calls write_widget (no prose on a tool turn).
      { text: [''], content: [{ type: 'tool_use', id: 'w1', name: 'write_widget', input: { code } }] },
      // Turn 2: it confirms in natural language.
      { text: ['Built a live price widget.'], content: [] }
    ])
    let captured = ''
    const executeTool = async (name: string, input: Record<string, unknown>) => {
      if (name === 'write_widget') { captured = String(input.code); return 'saved' }
      return 'doc'
    }
    const out = await runWidgetToolLoop({ ...chatBase, client, executeTool, onDelta: () => {} })
    expect(captured).toBe(code)
    expect(out).toBe('Built a live price widget.')
  })

  it('streams write_widget code incrementally via inputJson', async () => {
    const code = 'export async function render(ctx){}\n'
    const { client } = fakeClient([
      {
        text: [''],
        inputJson: [
          { partial: '{"code":"export ', snapshot: { code: 'export ' } },
          { partial: '{"code":"export async function render(ctx){}\\n"}', snapshot: { code } }
        ],
        content: [{ type: 'tool_use', id: 'w1', name: 'write_widget', input: { code } }]
      },
      { text: ['Done.'], content: [] }
    ])
    const deltas: string[] = []
    const out = await runWidgetToolLoop({
      ...chatBase,
      client,
      executeTool: async () => 'saved',
      onDelta: () => {},
      onWidgetCodeDelta: (c) => deltas.push(c)
    })
    expect(deltas).toEqual(['export ', code])
    expect(out).toBe('Done.')
  })
})

// A fake client that also records the second (options) argument, so we can assert
// the AbortSignal the server route threads in reaches messages.stream().
function fakeClientWithOpts(turns: { text: string[]; inputJson?: { partial: string; snapshot: unknown }[]; content?: unknown[] }[]) {
  const optsSeen: ({ signal?: AbortSignal } | undefined)[] = []
  let i = 0
  const client = {
    messages: {
      stream(_args: Record<string, unknown>, options?: { signal?: AbortSignal }) {
        optsSeen.push(options)
        const turn = turns[i++] ?? { text: [], content: [] }
        return {
          on(event: string, cb: (...args: unknown[]) => void) {
            if (event === 'text') for (const d of turn.text) cb(d)
            if (event === 'inputJson') for (const j of turn.inputJson ?? []) cb(j.partial, j.snapshot)
            return this
          },
          finalMessage: async () => ({ content: turn.content ?? [] })
        }
      }
    }
  } as unknown as AnthropicLike
  return { client, optsSeen }
}

describe('runWidgetToolLoop conversation caching', () => {
  // Only the system prompt was cached before this — every round of every turn, and
  // every retry, re-sent and re-billed the whole growing conversation at full price.
  const base = { model: 'm', maxTokens: 100, system: 'sys', userContent: 'make a chart', tools: WIDGET_DOC_TOOLS }

  it('marks the LAST block of the LAST message with an ephemeral breakpoint', async () => {
    const { client, streamArgs } = fakeClient([{ text: ['code'] }])
    await runWidgetToolLoop({ ...base, client, executeTool: async () => '', onDelta: () => {} })
    const msgs = streamArgs[0]!.messages as { role: string; content: unknown }[]
    expect(msgs).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'make a chart', cache_control: { type: 'ephemeral' } }] }
    ])
  })

  it('re-marks the NEW last message each round, without stacking markers on earlier ones', async () => {
    const { client, streamArgs } = fakeClient([
      { text: ['…'], content: [{ type: 'tool_use', id: 'tu', name: 'get_venue_doc', input: { path: 'x' } }] },
      { text: ['code'], content: [] }
    ])
    await runWidgetToolLoop({ ...base, client, executeTool: async () => 'doc', onDelta: () => {} })

    // Round 2's request: 3 messages (user prompt, assistant tool_use, user tool_result).
    // Only the LAST one carries the marker — the earlier two are untouched.
    const round2 = streamArgs[1]!.messages as { role: string; content: unknown }[]
    expect(round2).toHaveLength(3)
    // Round 1's user prompt and the assistant tool_use echo were each the "last
    // message" only in an EARLIER (or no) request — untouched here, still their raw shape.
    expect(round2[0]!.content).toEqual('make a chart')
    expect((round2[1]!.content as { cache_control?: unknown }[]).some((b) => 'cache_control' in b)).toBe(false)
    const toolResultBlock = (round2[2]!.content as { cache_control?: unknown }[])[0]!
    expect(toolResultBlock.cache_control).toEqual({ type: 'ephemeral' })
  })

  it('annotates content-block-array messages (attachments) without disturbing earlier blocks', async () => {
    const { client, streamArgs } = fakeClient([{ text: ['ok'], content: [] }])
    const history = [
      {
        role: 'user' as const,
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x' } },
          { type: 'text', text: 'what is this chart showing?' }
        ]
      }
    ]
    await runWidgetToolLoop({ ...base, history, client, executeTool: async () => '', onDelta: () => {} })
    const sent = streamArgs[0]!.messages as { content: unknown[] }[]
    expect(sent[0]!.content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x' } })
    expect(sent[0]!.content[1]).toEqual({
      type: 'text',
      text: 'what is this chart showing?',
      cache_control: { type: 'ephemeral' }
    })
  })

  it('never mutates the original messages array used for bookkeeping across rounds', async () => {
    const { client } = fakeClient([
      { text: ['…'], content: [{ type: 'tool_use', id: 'tu', name: 'get_venue_doc', input: { path: 'x' } }] },
      { text: ['code'], content: [] }
    ])
    // If withCacheBreakpoint mutated in place, the tool_use echo pushed after round 1
    // would carry a stray cache_control from round 1's marker instead of the raw
    // content the model actually returned.
    const out = await runWidgetToolLoop({ ...base, client, executeTool: async () => 'doc', onDelta: () => {} })
    expect(out).toBe('code')
  })
})

describe('runWidgetToolLoop abort handling', () => {
  const base = { model: 'm', maxTokens: 100, system: 'sys', userContent: 'go', tools: WIDGET_DOC_TOOLS }

  it('threads the AbortSignal into messages.stream() as the options arg', async () => {
    const { client, optsSeen } = fakeClientWithOpts([{ text: ['code'] }])
    const ac = new AbortController()
    await runWidgetToolLoop({ ...base, client, signal: ac.signal, executeTool: async () => '', onDelta: () => {} })
    expect(optsSeen[0]).toEqual({ signal: ac.signal })
  })

  it('passes no options arg when no signal is given (back-compat)', async () => {
    const { client, optsSeen } = fakeClientWithOpts([{ text: ['code'] }])
    await runWidgetToolLoop({ ...base, client, executeTool: async () => '', onDelta: () => {} })
    expect(optsSeen[0]).toBeUndefined()
  })

  it('throws before opening another turn once the signal is aborted', async () => {
    // Round 1 requests a tool; abort fires before round 2 would start.
    const toolTurn = { text: ['…'], content: [{ type: 'tool_use', id: 'tu', name: 'get_venue_doc', input: { path: 'x' } }] }
    const { client, optsSeen } = fakeClientWithOpts([toolTurn, { text: ['never'] }])
    const ac = new AbortController()
    await expect(
      runWidgetToolLoop({
        ...base,
        client,
        signal: ac.signal,
        executeTool: async () => {
          ac.abort() // consumer disconnected mid tool-turn
          return 'doc'
        },
        onDelta: () => {}
      })
    ).rejects.toThrow('aborted')
    expect(optsSeen).toHaveLength(1) // round 2 never opened
  })
})

// The toolsets each mode exposes. probe_url (endpoint verification) must reach the
// model in EVERY mode — chat, one-shot with docs, and one-shot without docs — or
// the builder is back to shipping URLs it never checked. The names here are the
// wire contract between the toolsets and the three executors.
describe('toolsets', () => {
  it('chat exposes docs + probe + write, in that order', () => {
    expect(WIDGET_CHAT_TOOLS.map((t) => t.name)).toEqual(['get_venue_doc', 'probe_url', 'write_widget'])
  })

  it('one-shot generation always carries the probe, docs only when indexed', () => {
    expect(widgetGenerationTools(false).map((t) => t.name)).toEqual(['probe_url'])
    expect(widgetGenerationTools(true).map((t) => t.name)).toEqual(['get_venue_doc', 'probe_url'])
  })
})
