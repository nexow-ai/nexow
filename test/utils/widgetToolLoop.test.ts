// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { DESIGN_FIELDS } from '~/codegen/widgetDesign'
import {
  runWidgetToolLoop,
  widgetPrewarmRequest,
  widgetRequestBase,
  WEB_SEARCH_TOOL,
  widgetGenerationTools,
  WIDGET_DOC_TOOLS,
  WIDGET_CHAT_TOOLS,
  withCacheBreakpoint,
  REFUSAL_REPLY,
  type AnthropicLike,
  type WidgetCodePatch
} from '~/codegen/widgetToolLoop'

// A fake Anthropic client whose messages.stream() replays a scripted sequence of
// turns. Each turn = { text: string[], events?: raw SSE events, content: ContentBlock[] }; text deltas are
// emitted synchronously during on('text'), then finalMessage() resolves with the
// turn's content (which may include a tool_use block to drive another round).
function fakeClient(turns: { text: string[]; thinking?: string[]; events?: unknown[]; content?: unknown[]; usage?: unknown; stopReason?: string }[]) {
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
            if (event === 'thinking') for (const d of turn.thinking ?? []) cb(d, '')
            if (event === 'streamEvent') for (const e of turn.events ?? []) cb(e)
            return this
          },
          finalMessage: async () => ({ content: turn.content ?? [], usage: turn.usage, stop_reason: turn.stopReason ?? 'end_turn' })
        }
      }
    }
  } as unknown as AnthropicLike
  return { client, streamArgs: streamArgs as Record<string, unknown>[] }
}

/** The raw SSE events of one tool_use block whose input JSON arrives in `chunks`. */
function toolEvents(index: number, name: string, chunks: string[]): unknown[] {
  return [
    { type: 'content_block_start', index, content_block: { type: 'tool_use', name } },
    ...chunks.map((partial_json) => ({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json } }))
  ]
}

/** `value` as JSON string BODY chunks (escaped, no quotes), one per element of `parts`. */
const jsonBody = (v: string) => JSON.stringify(v).slice(1, -1)

describe('runWidgetToolLoop', () => {
  const base = {
    model: 'm',
    maxTokens: 100,
    system: 'sys',
    userContent: 'make a chart',
    tools: WIDGET_DOC_TOOLS
  }

  it('requires the design contract before production file writes without another model lane', async () => {
    const write = (id: string) => ({ text: [], content: [{ type: 'tool_use', id, name: 'write_file', input: { path: 'index.js', content: 'export function render() {}' } }] })
    const { client } = fakeClient([
      write('early'),
      { text: [], content: [{ type: 'tool_use', id: 'design', name: 'set_design', input: Object.fromEntries(DESIGN_FIELDS.map(field => [field, field])) }] },
      write('confirmed'),
      { text: ['Done'] }
    ])
    const executeTool = vi.fn(async () => 'Saved')
    const ends: { name: string, ok: boolean }[] = []
    await runWidgetToolLoop({ ...base, tools: WIDGET_CHAT_TOOLS, client, requireDesign: true, maxRounds: 5, executeTool, onDelta: () => {}, onToolEnd: e => ends.push(e) })
    expect(ends.find(e => e.name === 'write_file')?.ok).toBe(false)
    expect(ends.find(e => e.name === 'set_design')?.ok).toBe(true)
    expect(executeTool).toHaveBeenCalledTimes(1)
    expect(executeTool).toHaveBeenCalledWith('write_file', expect.objectContaining({ path: 'index.js' }), expect.anything())
  })

  it('runs the finished draft for real and repairs what broke, before the turn ends', async () => {
    const write = (id: string, content: string) => ({ text: [], content: [{ type: 'tool_use', id, name: 'write_file', input: { path: 'index.js', content } }] })
    const { client, streamArgs } = fakeClient([write('a', 'v1'), { text: ['Built.'] }, write('b', 'v2'), { text: ['Fixed.'] }])
    let code = ''
    const dryRun = vi.fn(async () => (code === 'v1' ? ['Running this version failed: total is not defined'] : []))
    await runWidgetToolLoop({
      ...base, tools: WIDGET_CHAT_TOOLS, client, maxRounds: 5, onDelta: () => {},
      executeTool: async (_n, input) => { code = String(input.content); return 'Saved' },
      verify: { lint: () => [], snapshot: () => (code ? { code, files: [{ path: 'index.js', code }] } : null), dryRun, maxRepairRounds: 2 }
    })
    expect(code).toBe('v2')
    expect(dryRun).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(streamArgs[2]!.messages)).toContain('total is not defined')
  })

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

    // The third argument is the call context: the tool_use id a browser-executed tool
    // (run_js) is keyed by, and the lane for a subagent's reads.
    expect(executeTool).toHaveBeenCalledWith('get_venue_doc', { path: 'oanda/v20/endpoints/Order.md' }, expect.objectContaining({ toolUseId: expect.any(String) }))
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

  // A tool result lives on in the durable checkpoint's tail, and Postgres jsonb refuses a NUL
  // or half an emoji: one such character made every later checkpoint of a build fail. Repaired
  // before the model sees it, so what a resume replays is exactly what was sent.
  it('hands the model (and the checkpoint) tool results Postgres can store', async () => {
    const { client, streamArgs } = fakeClient([
      { text: [''], content: [{ type: 'tool_use', id: 'tu_1', name: 'get_venue_doc', input: { path: 'x' } }] },
      { text: ['done'], content: [] }
    ])
    const ends: string[] = []
    await runWidgetToolLoop({
      ...base,
      client,
      executeTool: async () => ({ content: 'glTF\u0000\u0002 bytes, cut \ud83d', ok: true }),
      onToolEnd: (e) => ends.push(e.result),
      onDelta: () => {}
    })
    const toolResult = (streamArgs[1]!.messages as { content: { content: string }[] }[])[2]!.content[0]!.content
    expect(toolResult).toBe('glTF�\u0002 bytes, cut �')
    expect(ends).toEqual([toolResult])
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

  it('streams write_widget code incrementally from the raw deltas', async () => {
    const code = 'export async function render(ctx){}\n'
    const { client } = fakeClient([
      {
        text: [''],
        events: toolEvents(0, 'write_widget', ['{"code":"export ', 'async function render(ctx){}\\n"}']),
        content: [{ type: 'tool_use', id: 'w1', name: 'write_widget', input: { code } }]
      },
      { text: ['Done.'], content: [] }
    ])
    const patches: WidgetCodePatch[] = []
    const out = await runWidgetToolLoop({
      ...chatBase,
      client,
      executeTool: async () => 'saved',
      onDelta: () => {},
      onWidgetCodeDelta: (p) => patches.push(p)
    })
    // The module OPENS once and is EXTENDED thereafter — never re-sent whole.
    expect(patches).toEqual([{ replace: 'export ' }, { append: 'async function render(ctx){}\n' }])
    expect(reassemble(patches)).toBe(code)
    expect(out).toBe('Done.')
  })

  // THE regression this protocol exists for. The SDK hands back the entire
  // accumulated tool input on every inputJson event, so forwarding the snapshot made
  // the emitted bytes grow as the SQUARE of the module: a 45KB widget cost tens of
  // MB of progress records and the build stalled behind its own stream. Patches must
  // stay proportional to the module, whatever the delta count.
  it('emits bytes linear in module size, not quadratic in delta count', async () => {
    const line = 'const x = 1;'.padEnd(64, ' ') + '\n'
    const chunks = Array.from({ length: 200 }, (_, i) => line.repeat(i + 1))
    const code = chunks[chunks.length - 1]!
    const { client } = fakeClient([
      {
        text: [''],
        events: toolEvents(0, 'write_widget', ['{"code":"', ...chunks.map(() => jsonBody(line)), '"}']),
        content: [{ type: 'tool_use', id: 'w1', name: 'write_widget', input: { code } }]
      },
      { text: ['Done.'], content: [] }
    ])
    const patches: WidgetCodePatch[] = []
    await runWidgetToolLoop({
      ...chatBase,
      client,
      executeTool: async () => 'saved',
      onDelta: () => {},
      onWidgetCodeDelta: (p) => patches.push(p)
    })
    const emitted = patches.reduce((n, p) => n + ('replace' in p ? p.replace.length : p.append.length), 0)
    // Snapshot-per-delta would have emitted sum(1..200) lines ≈ 100× the module.
    expect(emitted).toBe(code.length)
    expect(reassemble(patches)).toBe(code)
    // …and coalesced, so 200 deltas do not become 200 records.
    expect(patches.length).toBeLessThan(30)
  })

  // A repair round rewrites the module from scratch: its first patch must RESET the
  // consumer's buffer, or the second module is appended onto the first.
  it('opens a fresh module with a replace on a later round', async () => {
    const first = 'export async function render(a){}\n'
    const second = 'export async function render(b){}\n'
    const { client } = fakeClient([
      {
        text: [''],
        events: toolEvents(0, 'write_widget', [`{"code":"${jsonBody(first)}"}`]),
        content: [{ type: 'tool_use', id: 'w1', name: 'write_widget', input: { code: first } }]
      },
      {
        text: [''],
        events: toolEvents(0, 'write_widget', [`{"code":"${jsonBody(second)}"}`]),
        content: [{ type: 'tool_use', id: 'w2', name: 'write_widget', input: { code: second } }]
      },
      { text: ['Done.'], content: [] }
    ])
    const patches: WidgetCodePatch[] = []
    await runWidgetToolLoop({
      ...chatBase,
      client,
      executeTool: async () => 'saved',
      onDelta: () => {},
      onWidgetCodeDelta: (p) => patches.push(p)
    })
    expect(patches).toEqual([{ replace: first }, { replace: second }])
    expect(reassemble(patches)).toBe(second)
  })

  // write_file is the tool the contract steers to. Streaming only write_widget's `code`
  // left every file-tool build showing nothing until the whole file had been written.
  it('streams write_file content live and names the file; skips edit_file snippets', async () => {
    const content = 'export const x = 1\n'
    const { client } = fakeClient([
      {
        text: [''],
        // The key itself split across deltas, as the API is free to do.
        events: [
          ...toolEvents(0, 'write_file', ['{"path": "lib/a.js", "con', 'tent": "export ', 'const x = 1\\n"}']),
          ...toolEvents(1, 'edit_file', ['{"path": "index.js", "old_string": "a", "new_string": "b"}'])
        ],
        content: [
          { type: 'tool_use', id: 'f1', name: 'write_file', input: { path: 'lib/a.js', content } },
          { type: 'tool_use', id: 'f2', name: 'edit_file', input: { path: 'index.js', old_string: 'a', new_string: 'b' } }
        ]
      },
      { text: ['Done.'], content: [] }
    ])
    const patches: WidgetCodePatch[] = []
    await runWidgetToolLoop({ ...chatBase, client, executeTool: async () => 'ok', onDelta: () => {}, onWidgetCodeDelta: (p) => patches.push(p) })
    expect(patches[0]).toEqual({ replace: 'export ', path: 'lib/a.js' })
    expect(reassemble(patches)).toBe(content)
  })

  // 512 chars is ~10 lines: size-only coalescing made the stage lurch every 1-2 s.
  it('flushes pending code on time, not only on size', async () => {
    const chunks = ['{"code":"a', 'b', 'c', 'd', 'e"}']
    const { client } = fakeClient([
      {
        text: [''],
        events: toolEvents(0, 'write_widget', chunks),
        content: [{ type: 'tool_use', id: 'w1', name: 'write_widget', input: { code: 'abcde' } }]
      },
      { text: ['Done.'], content: [] }
    ])
    let now = 0
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 100))
    const patches: WidgetCodePatch[] = []
    try {
      await runWidgetToolLoop({ ...chatBase, client, executeTool: async () => 'ok', onDelta: () => {}, onWidgetCodeDelta: (p) => patches.push(p) })
    } finally {
      clock.mockRestore()
    }
    // One record per delta once the flush window has passed — not one replace + one tail.
    expect(patches).toHaveLength(chunks.length)
    expect(reassemble(patches)).toBe('abcde')
  })

  it('starts each round\'s reasoning on a new paragraph', async () => {
    const { client } = fakeClient([
      { text: [''], thinking: ['Checking the API.'], content: [{ type: 'tool_use', id: 'p1', name: 'probe_url', input: { url: 'https://x.test' } }] },
      { text: ['Done.'], thinking: ['Writing it.'], content: [] }
    ])
    let thinking = ''
    await runWidgetToolLoop({ ...chatBase, client, executeTool: async () => 'ok', onDelta: () => {}, onThinking: (d) => { thinking += d } })
    expect(thinking).toBe('Checking the API.\n\nWriting it.')
  })

  // THE regression behind "the first line takes forever": the SDK's partial-JSON parser
  // DROPS an unterminated string, so its snapshot never held a file until it was finished.
  it('shows code before the string closes, across escapes split at chunk boundaries', async () => {
    const { client } = fakeClient([
      {
        text: [''],
        events: toolEvents(0, 'write_widget', ['{"code":"a\\', 'nb \\u00', 'e9 \\\\', '"}']),
        content: [{ type: 'tool_use', id: 'w1', name: 'write_widget', input: { code: 'a\nb é \\' } }]
      },
      { text: ['Done.'], content: [] }
    ])
    const seen: string[] = []
    const patches: WidgetCodePatch[] = []
    await runWidgetToolLoop({
      ...chatBase,
      client,
      executeTool: async () => 'ok',
      onDelta: () => {},
      onWidgetCodeDelta: (p) => { patches.push(p); seen.push(reassemble(patches)) }
    })
    // Line one is on the stage from the very first delta, before the string ever closes.
    expect(seen[0]).toBe('a')
    expect(reassemble(patches)).toBe('a\nb é \\')
  })

  // Eager streaming hands tool input over unvalidated, and the SDK's tolerant parser
  // turns malformed JSON into a silently TRUNCATED file. It must be answered, not run.
  it('answers an eager tool input that is not valid JSON with INVALID_JSON instead of running it', async () => {
    const raw = '{"path": "a.js", "content": "x"y"}'
    const { client, streamArgs } = fakeClient([
      {
        text: [''],
        events: toolEvents(0, 'write_file', [raw]),
        content: [{ type: 'tool_use', id: 'f1', name: 'write_file', input: { path: 'a.js', content: 'x' } }]
      },
      { text: ['Retrying.'], content: [] }
    ])
    const executeTool = vi.fn(async () => 'ok')
    await runWidgetToolLoop({ ...chatBase, client, executeTool, onDelta: () => {} })
    expect(executeTool).not.toHaveBeenCalled()
    const sent = streamArgs[1]!.messages as { content: unknown }[]
    // (toMatchObject: the loop also stamps its cache breakpoint on the last block.)
    expect(sent.at(-1)!.content).toMatchObject([
      { type: 'tool_result', tool_use_id: 'f1', is_error: true, content: JSON.stringify({ INVALID_JSON: raw }) }
    ])
  })

  it('marks only the file-body tools for eager input streaming', () => {
    const eager = WIDGET_CHAT_TOOLS.filter((t) => t.eager_input_streaming).map((t) => t.name).sort()
    expect(eager).toEqual(['edit_file', 'write_file', 'write_widget'])
  })
})

// Anthropic allows 4 cache breakpoints per request and rejects the whole request past
// that. cachedSystem() spends one, the caller's stable context block spends another,
// and this module adds the tail — so the budget has to be enforced on the way in, not
// assumed. `messages` arrives over HTTP from the browser.
describe('runWidgetToolLoop output-cap guard', () => {
  const chatBase = { model: 'm', maxTokens: 100, system: 'sys', userContent: '', tools: WIDGET_CHAT_TOOLS }
  const history = [{ role: 'user' as const, content: 'add a sparkline' }]

  it('refuses to execute a write_widget whose input was cut off by max_tokens', async () => {
    // The SDK's partial-JSON parser yields a WELL-FORMED { code } here — the module is
    // simply cut off mid-statement. Nothing downstream can tell, which is exactly why
    // the loop has to stop on stop_reason rather than on the shape of the input.
    const truncated = 'export async function render(ctx){ const rows = await ctx.data.htt'
    const { client } = fakeClient([
      {
        text: [''],
        content: [{ type: 'tool_use', id: 'w1', name: 'write_widget', input: { code: truncated } }],
        stopReason: 'max_tokens'
      }
    ])
    const executeTool = vi.fn(async () => 'saved')
    await expect(
      runWidgetToolLoop({ ...chatBase, client, history, executeTool, onDelta: () => {} })
    ).rejects.toMatchObject({ name: 'CodegenOutputTruncatedError' })
    // The half-written module never reached the executor, so no version can be committed.
    expect(executeTool).not.toHaveBeenCalled()
  })

  it('hands one cut-off file back to the model with a real budget, runs the calls before it, and goes on', async () => {
    // One oversized write_file used to end the whole slice; the next slice wrote it again.
    const big = { ...chatBase, maxTokens: 64_000 }
    const { client, streamArgs } = fakeClient([
      {
        text: [''],
        content: [
          { type: 'tool_use', id: 'r1', name: 'read_file', input: { path: 'index.js' } },
          { type: 'tool_use', id: 'w1', name: 'write_file', input: { path: 'lib/huge.js', content: 'export function a(){ const x = ' } }
        ],
        stopReason: 'max_tokens'
      },
      { text: ['Split it.'], content: [{ type: 'text', text: 'Split it.' }] }
    ])
    const executeTool = vi.fn(async () => 'ok')
    const ends: { name: string, ok: boolean, result: string }[] = []
    const out = await runWidgetToolLoop({ ...big, client, history, executeTool, onDelta: () => {}, onToolEnd: (e) => ends.push(e) })

    expect(out).toBe('Split it.')
    expect(executeTool.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['read_file'])
    expect(ends.find((e) => e.name === 'write_file')).toMatchObject({ ok: false })
    const resent = JSON.stringify(streamArgs[1]!.messages)
    expect(resent).toContain('cut off and NOT run')
    expect(resent).not.toContain('const x =') // the fragment does not ride along
  })

  it('stops on a second cut-off in the same turn', async () => {
    const cutTurn = { text: [''], content: [{ type: 'tool_use', id: 'w', name: 'write_file', input: { path: 'a.js', content: 'x' } }], stopReason: 'max_tokens' }
    const { client } = fakeClient([cutTurn, { ...cutTurn, content: [{ ...cutTurn.content[0]!, id: 'w2' }] }])
    await expect(
      runWidgetToolLoop({ ...chatBase, maxTokens: 64_000, client, history, executeTool: async () => 'ok', onDelta: () => {} })
    ).rejects.toMatchObject({ name: 'CodegenOutputTruncatedError' })
  })

  it('refuses a one-shot turn cut off by max_tokens, where the prose IS the module', async () => {
    const { client } = fakeClient([
      { text: ['export async function render(ctx){ const x = '], stopReason: 'max_tokens' }
    ])
    await expect(
      runWidgetToolLoop({
        model: 'm',
        maxTokens: 100,
        system: 'sys',
        userContent: 'make a chart',
        tools: WIDGET_DOC_TOOLS,
        client,
        executeTool: async () => 'unused',
        onDelta: () => {}
      })
    ).rejects.toMatchObject({ name: 'CodegenOutputTruncatedError' })
  })

  it('lets a chat turn with truncated PROSE and no tool call through', async () => {
    // Nothing is persisted from prose, so a short answer is a short answer — not a
    // corrupted widget. Throwing here would lose a usable reply.
    const { client } = fakeClient([{ text: ['Here is what I would change: first, '], stopReason: 'max_tokens' }])
    const out = await runWidgetToolLoop({
      ...chatBase, client, history, executeTool: async () => '', onDelta: () => {}
    })
    expect(out).toBe('Here is what I would change: first, ')
  })

  it('still resumes a paused server-tool turn (pause_turn is not a truncation)', async () => {
    const { client, streamArgs } = fakeClient([
      { text: ['searching'], content: [{ type: 'text', text: 'searching' }], stopReason: 'pause_turn' },
      { text: [' — done.'], content: [] }
    ])
    const out = await runWidgetToolLoop({
      ...chatBase, client, history, executeTool: async () => '', onDelta: () => {}
    })
    expect(streamArgs).toHaveLength(2)
    expect(out).toBe(' — done.')
  })
})

describe('withCacheBreakpoint', () => {
  const mark = { type: 'ephemeral' } as const
  const bp = (m: { content: unknown }) =>
    (Array.isArray(m.content) ? m.content : []).filter(
      (b) => !!(b as { cache_control?: unknown })?.cache_control
    ).length
  const total = (msgs: { content: unknown }[]) => msgs.reduce((n, m) => n + bp(m), 0)

  it('marks the tail of the last message', () => {
    const out = withCacheBreakpoint([{ role: 'user', content: 'hello' }] as never) as never as {
      content: { cache_control?: unknown }[]
    }[]
    expect(out[0]!.content[0]!.cache_control).toEqual(mark)
  })

  it('keeps the caller stable-context breakpoint and adds its own', () => {
    const out = withCacheBreakpoint([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'STABLE', cache_control: mark },
          { type: 'text', text: 'volatile' }
        ]
      }
    ] as never) as never as { content: { cache_control?: unknown }[] }[]
    // Both survive: the stable prefix is what later turns read back.
    expect(total(out as never)).toBe(2)
    expect(out[0]!.content[0]!.cache_control).toEqual(mark)
    expect(out[0]!.content[1]!.cache_control).toEqual(mark)
  })

  it('drops inbound breakpoints past the budget, keeping the earliest', () => {
    const flooded = Array.from({ length: 6 }, (_, i) => ({
      role: 'user' as const,
      content: [{ type: 'text', text: `m${i}`, cache_control: mark }]
    }))
    const out = withCacheBreakpoint(flooded as never) as never as { content: unknown }[]
    // 2 inbound survivors + the tail this module adds = 3, leaving room for the system
    // breakpoint inside Anthropic's limit of 4.
    expect(total(out)).toBe(3)
    expect(bp(out[0]!)).toBe(1)
    expect(bp(out[1]!)).toBe(1)
    expect(bp(out[2]!)).toBe(0)
  })

  it('leaves the caller array untouched', () => {
    const messages = [{ role: 'user', content: 'hello' }]
    withCacheBreakpoint(messages as never)
    expect(messages[0]!.content).toBe('hello')
  })

  // A 1-hour cache entry bills at 2x input on the write; the default 5-minute one at
  // 1.25x, which is the single rate creditsFor charges. `messages` comes from the
  // browser, so a body asking for the longer TTL would spend the operator's key at the
  // higher rate and bill the difference to nobody.
  it('normalizes an inbound ttl away, so what we pay matches what we charge', () => {
    const out = withCacheBreakpoint([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'STABLE', cache_control: { type: 'ephemeral', ttl: '1h' } },
          { type: 'text', text: 'volatile' }
        ]
      }
    ] as never) as never as { content: { cache_control?: Record<string, unknown> }[] }[]
    expect(out[0]!.content[0]!.cache_control).toEqual({ type: 'ephemeral' })
  })
})

/** Apply code patches the way both transports do, so a test asserts the module the
 *  build stage would actually show. */
function reassemble(patches: WidgetCodePatch[]): string {
  return patches.reduce((code, p) => ('replace' in p ? p.replace : code + p.append), '')
}

// A fake client that also records the second (options) argument, so we can assert
// the AbortSignal the server route threads in reaches messages.stream().
function fakeClientWithOpts(turns: { text: string[]; content?: unknown[] }[]) {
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

// A round's tool calls are independent reads (doc fetches, endpoint probes), so
// the loop dispatches them CONCURRENTLY — a round asking for three probes costs
// one probe's latency — while the tool_result order still mirrors the tool_use
// block order the model emitted (the API pairs them by id, but keeping order
// makes transcripts and tests deterministic).
describe('runWidgetToolLoop parallel tool execution', () => {
  const base = { model: 'm', maxTokens: 100, system: 'sys', userContent: 'go', tools: WIDGET_DOC_TOOLS }

  it('overlaps a round\'s tool calls instead of running them one after another', async () => {
    const { client } = fakeClient([
      {
        text: [''],
        content: [
          { type: 'tool_use', id: 't1', name: 'probe_url', input: { url: 'https://a.example/x' } },
          { type: 'tool_use', id: 't2', name: 'probe_url', input: { url: 'https://b.example/y' } },
          { type: 'tool_use', id: 't3', name: 'get_venue_doc', input: { path: 'oanda/x.md' } }
        ]
      },
      { text: ['code'], content: [] }
    ])
    let inFlight = 0
    let maxInFlight = 0
    await runWidgetToolLoop({
      ...base,
      client,
      executeTool: async () => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 5))
        inFlight--
        return 'HTTP 200 (JSON)\n{}'
      },
      onDelta: () => {}
    })
    expect(maxInFlight).toBe(3)
  })

  it('keeps tool_result order matching tool_use order even when the first call finishes last', async () => {
    const { client, streamArgs } = fakeClient([
      {
        text: [''],
        content: [
          { type: 'tool_use', id: 'slow', name: 'probe_url', input: { url: 'https://slow.example/x' } },
          { type: 'tool_use', id: 'fast', name: 'probe_url', input: { url: 'https://fast.example/y' } }
        ]
      },
      { text: ['code'], content: [] }
    ])
    await runWidgetToolLoop({
      ...base,
      client,
      executeTool: async (_name, input) => {
        const slow = String((input as { url?: string }).url).includes('slow')
        await new Promise((r) => setTimeout(r, slow ? 15 : 1))
        return slow ? 'slow result' : 'fast result'
      },
      onDelta: () => {}
    })
    const results = (streamArgs[1]!.messages as { content: unknown }[])[2]!.content as { tool_use_id: string; content: string }[]
    expect(results.map((r) => r.tool_use_id)).toEqual(['slow', 'fast'])
    expect(results.map((r) => r.content)).toEqual(['slow result', 'fast result'])
  })
})

// The verifier: the moment write_widget lands, the loop lints the module and
// probes its unverified ctx.data.http() endpoints — concurrently with the model's
// prose round — and real problems buy ONE automatic repair round in the same
// turn, with the probe output as evidence. writeWidgetToolResult only WARNS the
// model; this is the half that acts when the model doesn't.
describe('runWidgetToolLoop verifier', () => {
  const chatBase = { model: 'm', maxTokens: 100, system: 'sys', userContent: '', tools: WIDGET_CHAT_TOOLS }
  const badCode = "export async function render(ctx){ await ctx.data.http({ url: 'https://api.broken.example/v1/data' }) }"
  const goodCode = "export async function render(ctx){ await ctx.data.http({ url: 'https://api.fixed.example/v2/data' }) }"

  it('probes unverified endpoints, feeds failures into one automatic repair round, and re-verifies the rewrite', async () => {
    const { client, streamArgs } = fakeClient([
      // Round 1: the model writes a widget against an endpoint it never probed.
      { text: [''], content: [{ type: 'tool_use', id: 'w1', name: 'write_widget', input: { code: badCode } }] },
      // Round 2: it confirms in prose — the verifier probes meanwhile.
      { text: ['Built it.'], content: [] },
      // Round 3 (the automatic repair): it rewrites against a working endpoint.
      { text: [''], content: [{ type: 'tool_use', id: 'w2', name: 'write_widget', input: { code: goodCode } }] },
      // Round 4: the repair reads its result and is done. Stopping at round 3 would leave a
      // repair that needs a second step unfinished, with its results never seen.
      { text: [''], content: [] }
    ])
    const probedUrls: string[] = []
    let captured = ''
    const agentEvents: unknown[] = []
    const verifierTools: string[] = []
    const out = await runWidgetToolLoop({
      ...chatBase,
      client,
      verify: {},
      onAgent: (ev) => agentEvents.push(ev),
      onToolStart: ({ name, input, agent }) => {
        if (agent === 'verifier' && name === 'probe_url') verifierTools.push(String((input as { url?: string }).url))
      },
      executeTool: async (name, input) => {
        if (name === 'write_widget') { captured = String(input.code); return 'saved' }
        if (name === 'probe_url') {
          const url = String((input as { url?: string }).url)
          probedUrls.push(url)
          return url.includes('broken') ? 'HTTP 404 (JSON)\n{"error":"gone"}' : 'HTTP 200 (JSON)\n{"rows":[]}'
        }
        return 'doc'
      },
      onDelta: () => {}
    })

    // The verifier probed the unverified endpoint itself, attributed to its lane.
    expect(probedUrls).toContain('https://api.broken.example/v1/data')
    expect(verifierTools).toContain('https://api.broken.example/v1/data')
    // The repair round was fed the probe evidence as a user turn.
    const repairMsgs = streamArgs[2]!.messages as { role: string; content: unknown }[]
    const last = repairMsgs[repairMsgs.length - 1]!
    const lastText = JSON.stringify(last.content)
    expect(last.role).toBe('user')
    expect(lastText).toContain('Automatic verification')
    expect(lastText).toContain('HTTP 404')
    // The rewrite landed and was itself re-verified clean (no second repair).
    expect(captured).toBe(goodCode)
    expect(probedUrls).toContain('https://api.fixed.example/v2/data')
    expect(streamArgs).toHaveLength(4)
    // A tools-only repair keeps the settled prose.
    expect(out).toBe('Built it.')
    // The lane told the whole story: working → issues found → working → clean.
    expect(agentEvents).toEqual([
      { id: 'verifier', state: 'working', count: 1 },
      { id: 'verifier', state: 'done', issues: 1 },
      { id: 'verifier', state: 'working', count: 1 },
      { id: 'verifier', state: 'done', issues: 0 }
    ])
  })

  it('spends no repair round when verification comes back clean', async () => {
    const { client, streamArgs } = fakeClient([
      { text: [''], content: [{ type: 'tool_use', id: 'w1', name: 'write_widget', input: { code: goodCode } }] },
      { text: ['Done.'], content: [] }
    ])
    const agentEvents: unknown[] = []
    const out = await runWidgetToolLoop({
      ...chatBase,
      client,
      verify: {},
      onAgent: (ev) => agentEvents.push(ev),
      executeTool: async (name) => (name === 'probe_url' ? 'HTTP 200 (JSON)\n{}' : 'saved'),
      onDelta: () => {}
    })
    expect(out).toBe('Done.')
    expect(streamArgs).toHaveLength(2) // no extra round
    expect(agentEvents).toEqual([
      { id: 'verifier', state: 'working', count: 1 },
      { id: 'verifier', state: 'done', issues: 0 }
    ])
  })

  // The verifier used to arm ONLY off write_widget's input. With the file tools the loop
  // never sees a module in a tool input, so a build made with write_file / edit_file got no
  // lint, no probes and no repair round — the executor's draft snapshot is what arms it now.
  it('arms from the executor\'s tree snapshot when the model uses the file tools', async () => {
    const { client, streamArgs } = fakeClient([
      // Round 1: the model writes the entry with write_file against an unprobed endpoint.
      { text: [''], content: [{ type: 'tool_use', id: 'f1', name: 'write_file', input: { path: 'index.js', content: badCode } }] },
      // Round 2: prose — the verifier probes meanwhile.
      { text: ['Built it.'], content: [] },
      // Round 3 (the automatic repair): a targeted edit_file, not a rewrite.
      { text: [''], content: [{ type: 'tool_use', id: 'f2', name: 'edit_file', input: { path: 'index.js', old_string: 'api.broken.example/v1', new_string: 'api.fixed.example/v2' } }] },
      // Round 4: it reads the edit's result and is done.
      { text: [''], content: [] }
    ])
    const tree = new Map<string, string>()
    const probedUrls: string[] = []
    const agentEvents: unknown[] = []
    const out = await runWidgetToolLoop({
      ...chatBase,
      client,
      verify: {
        snapshot: () => {
          const code = tree.get('index.js')
          return code ? { code, files: [...tree].map(([path, c]) => ({ path, code: c })) } : null
        }
      },
      onAgent: (ev) => agentEvents.push(ev),
      executeTool: async (name, input) => {
        if (name === 'write_file') { tree.set(String(input.path), String(input.content)); return 'Created index.js' }
        if (name === 'edit_file') {
          const cur = tree.get(String(input.path)) ?? ''
          tree.set(String(input.path), cur.replace(String(input.old_string), String(input.new_string)))
          return 'Edited index.js'
        }
        if (name === 'probe_url') {
          const url = String((input as { url?: string }).url)
          probedUrls.push(url)
          return url.includes('broken') ? 'HTTP 404 (JSON)\n{"error":"gone"}' : 'HTTP 200 (JSON)\n{"rows":[]}'
        }
        return 'doc'
      },
      onDelta: () => {}
    })

    expect(probedUrls).toContain('https://api.broken.example/v1/data')
    const repairMsgs = streamArgs[2]!.messages as { role: string; content: unknown }[]
    expect(JSON.stringify(repairMsgs[repairMsgs.length - 1]!.content)).toContain('Automatic verification')
    // The edit landed, was re-verified against the fixed endpoint, and came back clean.
    expect(tree.get('index.js')).toBe(goodCode)
    expect(probedUrls).toContain('https://api.fixed.example/v2/data')
    expect(streamArgs).toHaveLength(4)
    expect(out).toBe('Built it.')
    expect(agentEvents).toEqual([
      { id: 'verifier', state: 'working', count: 1 },
      { id: 'verifier', state: 'done', issues: 1 },
      { id: 'verifier', state: 'working', count: 1 },
      { id: 'verifier', state: 'done', issues: 0 }
    ])
  })

  it('does not re-probe an endpoint the model already probed this turn', async () => {
    const { client } = fakeClient([
      // The model probes first, like the contract asks…
      { text: [''], content: [{ type: 'tool_use', id: 'p1', name: 'probe_url', input: { url: 'https://api.fixed.example/v2/data' } }] },
      // …then writes against the endpoint it verified.
      { text: [''], content: [{ type: 'tool_use', id: 'w1', name: 'write_widget', input: { code: goodCode } }] },
      { text: ['Done.'], content: [] }
    ])
    let probeCalls = 0
    const agentEvents: { count?: number }[] = []
    await runWidgetToolLoop({
      ...chatBase,
      client,
      maxRounds: 6,
      verify: {},
      onAgent: (ev) => agentEvents.push(ev),
      executeTool: async (name) => {
        if (name === 'probe_url') { probeCalls++; return 'HTTP 200 (JSON)\n{}' }
        return 'saved'
      },
      onDelta: () => {}
    })
    expect(probeCalls).toBe(1) // the model's own — the verifier added none
    expect(agentEvents[0]).toEqual({ id: 'verifier', state: 'working', count: 0 })
  })

  it('feeds lint findings into the repair round, and keeps the reply when the repair talks about itself', async () => {
    const { client, streamArgs } = fakeClient([
      { text: [''], content: [{ type: 'tool_use', id: 'w1', name: 'write_widget', input: { code: 'const broken = true' } }] },
      { text: ['Built it.'], content: [] },
      // The repair answers in text only (e.g. explains instead of rewriting).
      { text: ['Fixed the export.'], content: [] }
    ])
    const boundaries: number[] = []
    const logged: string[] = []
    const deltas: string[] = []
    const out = await runWidgetToolLoop({
      ...chatBase,
      client,
      verify: { lint: (code) => (code.includes('render') ? [] : ['The widget has no `render` export.']) },
      onTurnBoundary: () => boundaries.push(1),
      onAgentLog: (e) => { if (e.kind === 'text') logged.push(`${e.id}:${e.d}`) },
      executeTool: async () => 'saved',
      onDelta: (d) => { deltas.push(d) }
    })
    const repairMsgs = streamArgs[2]!.messages as { role: string; content: unknown }[]
    expect(JSON.stringify(repairMsgs[repairMsgs.length - 1]!.content)).toContain('render')
    // The user reads what was built. "Fixed the export." is the verifier's log.
    expect(out).toBe('Built it.')
    expect(deltas.join('')).not.toContain('Fixed the export.')
    expect(logged).toEqual(['verifier:Fixed the export.'])
    expect(boundaries).toHaveLength(1) // between rounds 1-2 only: nothing replaced the reply
  })

  it('lets a repair answer when no reply had settled, since there is nothing else to read', async () => {
    const { client } = fakeClient([
      { text: [''], content: [{ type: 'tool_use', id: 'w1', name: 'write_widget', input: { code: 'const broken = true' } }] },
      { text: [''], content: [] },
      { text: ['Fixed the export.'], content: [] }
    ])
    const out = await runWidgetToolLoop({
      ...chatBase,
      client,
      verify: { lint: (code) => (code.includes('render') ? [] : ['The widget has no `render` export.']) },
      executeTool: async () => 'saved',
      onDelta: () => {}
    })
    expect(out).toBe('Fixed the export.')
  })

  it('never runs without a write_widget (pure Q&A turns verify nothing)', async () => {
    const { client, streamArgs } = fakeClient([{ text: ['Which venue?'], content: [] }])
    const onAgent = vi.fn()
    const out = await runWidgetToolLoop({
      ...chatBase,
      client,
      verify: {},
      onAgent,
      executeTool: async () => 'saved',
      onDelta: () => {}
    })
    expect(out).toBe('Which venue?')
    expect(onAgent).not.toHaveBeenCalled()
    expect(streamArgs).toHaveLength(1)
  })
})

// The toolsets each mode exposes. probe_url (endpoint verification) must reach the
// model in EVERY mode — chat, one-shot with docs, and one-shot without docs — or
// the builder is back to shipping URLs it never checked. The names here are the
// wire contract between the toolsets and the three executors.
describe('toolsets', () => {
  it('chat exposes docs + probe + api search + the FILE tools + planning/delegation, with write_widget last', () => {
    // write_widget stays registered as a deprecated alias that writes the entry file: the
    // widgets:build sweep replays payloads recorded before the file tools existed, and a
    // model with a strong prior may still reach for it. Last, so the file tools read as
    // the primary way to change a widget. set_todos / run_agent live in the STATIC toolset
    // (not armed per call like write_api_spec): the tools array is part of the cache
    // prefix and the prewarm routes send WIDGET_CHAT_TOOLS, so arming them per call would
    // put the warm-up and the turn on different prefixes.
    expect(WIDGET_CHAT_TOOLS.map((t) => t.name)).toEqual([
      'get_venue_doc',
      'probe_url',
      'search_public_apis',
      'list_files',
      'read_file',
      'write_file',
      'edit_file',
      'delete_file',
      'move_file',
      'set_todos',
      'set_design',
      'run_agent',
      // A whole team of agents in one call — parallel by construction.
      'run_agents',
      // The agent's own console and inline charts (see replTool.ts) — chat-only, like the
      // planning tools above, and before the deprecated alias for the same reason.
      'run_js',
      'plot_data',
      'write_widget'
    ])
  })

  // The directory search rides with the probe in EVERY mode for the same reason the
  // probe does: the prompt carries only the 47 category names, so a mode without it
  // sends the model back to inventing endpoints.
  it('one-shot generation always carries the probe and the api search, docs only when indexed', () => {
    expect(widgetGenerationTools(false).map((t) => t.name)).toEqual(['probe_url', 'search_public_apis'])
    expect(widgetGenerationTools(true).map((t) => t.name)).toEqual([
      'get_venue_doc',
      'probe_url',
      'search_public_apis'
    ])
  })
})

// The verifier marks its probe targets as probed the instant a run starts, and a later
// tree change supersedes the run in flight. Together those used to LOSE real findings: with
// the file tools, "write a module, then wire it up" is the normal shape of a build, so a
// dead endpoint found while verifying the module vanished when the entry was edited.
describe('runWidgetToolLoop verifier — a finding survives a later edit', () => {
  const chatBase = { model: 'm', maxTokens: 100, system: 'sys', userContent: '', tools: WIDGET_CHAT_TOOLS }

  it('re-reports an endpoint an earlier round proved dead, and repairs it', async () => {
    const lib = "export async function load(){ return ctx.data.http({ url: 'https://api.broken.example/v1/data' }) }"
    const entry0 = "import { load } from './lib/net.js'\nexport async function render(ctx){ ctx.mount.textContent = 'v1' }"
    const entry1 = entry0.replace("'v1'", "'v2'")
    const { client, streamArgs } = fakeClient([
      // Round 1: write the helper that calls an unprobed endpoint → verifier arms.
      { text: [''], content: [{ type: 'tool_use', id: 'f1', name: 'write_file', input: { path: 'lib/net.js', content: lib } }] },
      // Round 2: an UNRELATED edit of the entry → the verifier re-arms and the first
      // verdict must not be lost with it.
      { text: [''], content: [{ type: 'tool_use', id: 'f2', name: 'edit_file', input: { path: 'index.js', old_string: "'v1'", new_string: "'v2'" } }] },
      // Round 3: prose.
      { text: ['Built it.'], content: [] },
      // Round 4: the automatic repair the finding must still buy.
      { text: ['Fixed the endpoint.'], content: [] }
    ])
    const tree = new Map<string, string>([['index.js', entry0]])
    const out = await runWidgetToolLoop({
      ...chatBase,
      client,
      verify: {
        snapshot: () => ({
          code: tree.get('index.js') ?? '',
          files: [...tree].map(([path, code]) => ({ path, code }))
        })
      },
      executeTool: async (name, input) => {
        if (name === 'write_file') { tree.set(String(input.path), String(input.content)); return 'Created' }
        if (name === 'edit_file') {
          tree.set(String(input.path), (tree.get(String(input.path)) ?? '').replace(String(input.old_string), String(input.new_string)))
          return 'Edited'
        }
        if (name === 'probe_url') return 'HTTP 404 (JSON)\n{"error":"gone"}'
        return 'doc'
      },
      onDelta: () => {}
    })
    expect(tree.get('index.js')).toBe(entry1)
    // The repair round ran and was told about the endpoint found two rounds earlier.
    expect(streamArgs).toHaveLength(4)
    const repair = streamArgs[3]!.messages as { role: string; content: unknown }[]
    const text = JSON.stringify(repair[repair.length - 1]!.content)
    expect(text).toContain('Automatic verification')
    expect(text).toContain('https://api.broken.example/v1/data')
    expect(out).toBe('Built it.')
  })

  it('drops a carried finding once the code stops calling that endpoint', async () => {
    const bad = "export async function render(ctx){ await ctx.data.http({ url: 'https://api.broken.example/v1/data' }) }"
    const good = "export async function render(ctx){ ctx.mount.textContent = 'static' }"
    const { client, streamArgs } = fakeClient([
      { text: [''], content: [{ type: 'tool_use', id: 'f1', name: 'write_file', input: { path: 'index.js', content: bad } }] },
      { text: [''], content: [{ type: 'tool_use', id: 'f2', name: 'write_file', input: { path: 'index.js', content: good } }] },
      { text: ['Done.'], content: [] }
    ])
    const tree = new Map<string, string>()
    const out = await runWidgetToolLoop({
      ...chatBase,
      client,
      verify: {
        snapshot: () => {
          const code = tree.get('index.js')
          return code ? { code, files: [{ path: 'index.js', code }] } : null
        }
      },
      executeTool: async (name, input) => {
        if (name === 'write_file') { tree.set(String(input.path), String(input.content)); return 'Wrote' }
        if (name === 'probe_url') return 'HTTP 404 (JSON)\n{"error":"gone"}'
        return 'doc'
      },
      onDelta: () => {}
    })
    // The dead URL is gone from the code, so no repair round is bought for it.
    expect(streamArgs).toHaveLength(3)
    expect(out).toBe('Done.')
  })
})

// A pre-warm only helps if the turn READS what it wrote, and the cache is a byte-exact
// prefix match: model, thinking, effort, system, tools, then the leading block with its
// breakpoint. So the pre-warm is pinned against the request the loop actually sends.
describe('widgetPrewarmRequest', () => {
  it('caches exactly the prefix the chat turn sends', async () => {
    const stable = 'capability cards…'
    const turn = { model: 'claude-sonnet-4-6', thinking: true, effort: 'high', system: 'sys', tools: WIDGET_CHAT_TOOLS, serverTools: [WEB_SEARCH_TOOL] }
    const { client, streamArgs } = fakeClient([{ text: ['ok'], content: [] }])
    await runWidgetToolLoop({
      ...turn,
      client,
      maxTokens: 1000,
      userContent: '',
      history: [
        { role: 'user', content: [{ type: 'text', text: stable, cache_control: { type: 'ephemeral' } }] },
        { role: 'user', content: 'build a clock' }
      ],
      executeTool: async () => '',
      onDelta: () => {}
    })
    const sent = streamArgs[0]!
    const warm = widgetPrewarmRequest(widgetRequestBase(turn), stable) as Record<string, unknown>
    for (const field of ['model', 'thinking', 'output_config', 'system', 'tools']) expect(warm[field]).toEqual(sent[field])
    expect((warm.messages as unknown[])[0]).toEqual((sent.messages as unknown[])[0])
    expect(warm.max_tokens).toBe(0)
  })
})

// Turbo: fast mode is accepted ONLY on the beta endpoint, with its flag — sent anywhere
// else, `speed`/`betas` are a 400 or a silently slow turn. And Opus 5.5 cannot switch
// thinking off, so "reasoning off" must become effort low rather than an invalid request.
describe('fast mode (Turbo)', () => {
  function betaClient() {
    const plain: unknown[] = []
    const beta: unknown[] = []
    const stream = (sink: unknown[]) => (args: unknown) => {
      sink.push(args)
      return { on() { return this }, finalMessage: async () => ({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }) }
    }
    return { client: { messages: { stream: stream(plain) }, beta: { messages: { stream: stream(beta) } } } as unknown as AnthropicLike, plain, beta }
  }
  const run = (client: AnthropicLike, extra: Record<string, unknown>) =>
    runWidgetToolLoop({ model: 'claude-opus-5-5', maxTokens: 1000, system: 'sys', userContent: 'hi', tools: [], client, executeTool: async () => '', onDelta: () => {}, ...extra })

  it('sends a fast turn to the beta endpoint with speed and the fast-mode flag', async () => {
    const { client, plain, beta } = betaClient()
    await run(client, { speed: 'fast', thinking: true })
    expect(plain).toHaveLength(0)
    expect(beta[0]).toMatchObject({ model: 'claude-opus-5-5', speed: 'fast', betas: ['fast-mode-2026-02-01'] })
  })

  it('keeps a standard turn on the plain endpoint, with no fast-mode fields', async () => {
    const { client, plain, beta } = betaClient()
    await run(client, { thinking: true })
    expect(beta).toHaveLength(0)
    expect(plain[0]).not.toHaveProperty('speed')
    expect(plain[0]).not.toHaveProperty('betas')
  })

  it('maps reasoning off to effort low where thinking cannot be disabled', () => {
    const off = widgetRequestBase({ model: 'claude-opus-5-5', thinking: false, system: 's', tools: [] })
    expect(off).not.toHaveProperty('thinking')
    expect(off.output_config).toEqual({ effort: 'low' })
    // Deep still wins, and other models keep their old meaning of "off".
    expect(widgetRequestBase({ model: 'claude-opus-5-5', thinking: false, effort: 'high', system: 's', tools: [] }).output_config).toEqual({ effort: 'high' })
    expect(widgetRequestBase({ model: 'claude-sonnet-4-6', thinking: false, system: 's', tools: [] })).not.toHaveProperty('output_config')
  })

  it('pre-warms a fast turn at fast speed — speed is part of the cache key', () => {
    const base = widgetRequestBase({ model: 'claude-opus-5-5', thinking: true, speed: 'fast', system: 's', tools: [] })
    expect(widgetPrewarmRequest(base, 'ctx')).toMatchObject({ speed: 'fast', betas: ['fast-mode-2026-02-01'], max_tokens: 0 })
  })
})

// Sonnet 5.5, the default builder model: a 400 on disabled thinking, safety classifiers that
// can decline a turn, and a server-side fallback that re-runs some declines on Sonnet 5.
describe('Sonnet 5.5 requests', () => {
  function betaClient(final: Record<string, unknown> = { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }, text: string[] = []) {
    const plain: unknown[] = []
    const beta: unknown[] = []
    const stream = (sink: unknown[]) => (args: unknown) => {
      sink.push(args)
      return {
        on(event: string, cb: (d: string) => void) {
          if (event === 'text') for (const d of text) cb(d)
          return this
        },
        finalMessage: async () => final
      }
    }
    return { client: { messages: { stream: stream(plain) }, beta: { messages: { stream: stream(beta) } } } as unknown as AnthropicLike, plain, beta }
  }
  const run = (client: AnthropicLike, onDelta: (d: string) => void = () => {}) =>
    runWidgetToolLoop({ model: 'claude-sonnet-5-5', maxTokens: 1000, system: 'sys', userContent: 'hi', tools: [], thinking: true, client, executeTool: async () => '', onDelta })

  it('asks for the refusal fallback, on the beta endpoint, and only for the model that takes it', async () => {
    const { client, plain, beta } = betaClient()
    await run(client)
    expect(plain).toHaveLength(0)
    expect(beta[0]).toMatchObject({ model: 'claude-sonnet-5-5', fallbacks: 'default', betas: ['server-side-fallback-2026-07-01'] })
    const older = widgetRequestBase({ model: 'claude-sonnet-4-6', thinking: true, system: 's', tools: [] })
    expect(older).not.toHaveProperty('fallbacks')
    expect(older).not.toHaveProperty('betas')
    // Fast mode keeps its own flag alone.
    expect(widgetRequestBase({ model: 'claude-opus-5-5', speed: 'fast', system: 's', tools: [] }).betas).toEqual(['fast-mode-2026-02-01'])
  })

  it('pre-warms with the same fields, so the turn and its pre-warm are one request shape', () => {
    const base = widgetRequestBase({ model: 'claude-sonnet-5-5', thinking: true, effort: 'medium', system: 's', tools: [] })
    expect(widgetPrewarmRequest(base, 'ctx')).toMatchObject({ fallbacks: 'default', betas: ['server-side-fallback-2026-07-01'], max_tokens: 0 })
  })

  it('maps reasoning off to effort low: leaving thinking out would still think, at the default effort', () => {
    const off = widgetRequestBase({ model: 'claude-sonnet-5-5', thinking: false, system: 's', tools: [] })
    expect(off).not.toHaveProperty('thinking')
    expect(off.output_config).toEqual({ effort: 'low' })
  })

  it('says so when every model declined and nothing was written', async () => {
    const deltas: string[] = []
    const { client } = betaClient({ content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'bio' } })
    const reply = await run(client, (d) => deltas.push(d))
    expect(deltas.join('')).toBe(REFUSAL_REPLY)
    expect(reply).toBe(REFUSAL_REPLY)
  })

  it('keeps what the model did say before declining', async () => {
    const deltas: string[] = []
    const { client } = betaClient({ content: [{ type: 'text', text: 'I can build the chart, but' }], stop_reason: 'refusal' }, ['I can build the chart, but'])
    const reply = await run(client, (d) => deltas.push(d))
    expect(deltas.join('')).toBe('I can build the chart, but')
    expect(reply).toBe('I can build the chart, but')
  })
})

// The request base adds no effort of its own: buildTurnEffort chooses it, once, for the
// route, the sweep and both pre-warms.
describe('build effort', () => {
  it('sends only the effort a turn asks for', () => {
    const base = (effort?: string) =>
      widgetRequestBase({ model: 'claude-sonnet-4-6', thinking: true, effort, system: 's', tools: [] })
    expect(base()).not.toHaveProperty('output_config')
    expect(base('medium').output_config).toEqual({ effort: 'medium' })
  })
})

// A round that only streams a large tool call (eight detailed agent specs) produces no text,
// no reasoning and no code patch — but it is NOT silent, and the caller's stall watchdog must
// see that. Measured live: without this, such a round was cut every 3 minutes, forever.
describe('runWidgetToolLoop — onActivity', () => {
  it('fires for every raw stream event, including tool-input JSON chunks', async () => {
    const chunks = Array.from({ length: 50 }, (_, i) => (i === 0 ? '{"agents":[' : '{"role":"build","task":"x"},'))
    const { client } = fakeClient([
      { text: [], events: toolEvents(0, 'run_agents', chunks), content: [{ type: 'text', text: 'ok' }] }
    ])
    let activity = 0
    await runWidgetToolLoop({
      client,
      model: 'claude-sonnet-4-6',
      maxTokens: 64_000,
      system: 's',
      userContent: 'u',
      tools: [],
      executeTool: async () => '',
      onDelta: () => {},
      onActivity: () => { activity++ }
    })
    expect(activity).toBe(51) // the block start + every input_json_delta
  })
})

// SMALL FILES, ALWAYS (see ~/codegen/granularity): a module THIS turn left past the limit is
// split before the turn ends, so the next build never has to read one big file to change one
// thing — and a module the turn never touched is left alone.
describe('runWidgetToolLoop — the split pass', () => {
  const history = [{ role: 'user' as const, content: 'a crypto punk city game' }]
  const chatBase = { model: 'm', maxTokens: 100, system: 'sys', userContent: '', tools: WIDGET_CHAT_TOOLS, history }
  const big = (n: number) => ['// the whole city in one file'].concat(Array.from({ length: n - 1 }, (_, i) => `export const v${i} = ${i}`)).join('\n')
  function repo(seed: Record<string, string> = {}) {
    const tree = new Map(Object.entries(seed))
    return {
      tree,
      verify: { snapshot: () => ({ code: tree.get('index.js') ?? '', files: [...tree].map(([path, code]) => ({ path, code })) }) },
      executeTool: async (name: string, input: Record<string, unknown>) => {
        if (name === 'write_file') { tree.set(String(input.path), String(input.content)); return 'Wrote' }
        if (name === 'edit_file') {
          tree.set(String(input.path), (tree.get(String(input.path)) ?? '').replace(String(input.old_string), String(input.new_string)))
          return 'Edited'
        }
        return ''
      }
    }
  }

  it('splits a module this turn left oversized, and keeps the reply the user already read', async () => {
    const r = repo({ 'index.js': "import './lib/world.js'\nexport function render(){}" })
    const { client, streamArgs } = fakeClient([
      { text: [''], content: [{ type: 'tool_use', id: 'w1', name: 'write_file', input: { path: 'lib/world.js', content: big(320) } }] },
      { text: ['Built the city.'], content: [] },
      // The split pass: the module goes into small files, the original down to the wiring.
      { text: [''], content: [
        { type: 'tool_use', id: 's1', name: 'write_file', input: { path: 'lib/world/streets.js', content: big(150) } },
        { type: 'tool_use', id: 's2', name: 'write_file', input: { path: 'lib/world.js', content: "export * from './world/streets.js'" } }
      ] },
      { text: ['Split lib/world.js into lib/world/.'], content: [] }
    ])
    const out = await runWidgetToolLoop({ ...chatBase, client, ...r, onDelta: () => {} })
    expect(streamArgs).toHaveLength(4)
    const asked = JSON.stringify((streamArgs[2]!.messages as { content: unknown }[]).at(-1)!.content)
    expect(asked).toContain('over the 250-line limit')
    expect(asked).toContain('lib/world.js (320 lines)')
    expect(asked).toContain('MOVE the code as-is')
    expect(r.tree.get('lib/world.js')).toBe("export * from './world/streets.js'")
    expect(out).toBe('Built the city.')
  })

  it('leaves alone a big module the turn never touched, and data files of any size', async () => {
    const r = repo({ 'index.js': 'export function render(){}', 'lib/legacy.js': big(600) })
    const { client, streamArgs } = fakeClient([
      { text: [''], content: [
        { type: 'tool_use', id: 'e1', name: 'edit_file', input: { path: 'index.js', old_string: 'render(){}', new_string: 'render(ctx){}' } },
        { type: 'tool_use', id: 'w1', name: 'write_file', input: { path: 'data/cities.json', content: big(900) } }
      ] },
      { text: ['Fixed the signature.'], content: [] }
    ])
    expect(await runWidgetToolLoop({ ...chatBase, client, ...r, onDelta: () => {} })).toBe('Fixed the signature.')
    expect(streamArgs).toHaveLength(2)
  })

  it('counts a build agent’s writes as the turn’s own', async () => {
    const r = repo({ 'index.js': 'export function render(){}' })
    const { client, streamArgs } = fakeClient([
      { text: [''], content: [{ type: 'tool_use', id: 'ta', name: 'run_agent', input: { role: 'build', task: 'write the world', files: ['lib/world.js'] } }] },
      // The agent's own round: it writes an oversized module, then reports.
      { text: [''], content: [{ type: 'tool_use', id: 'aw', name: 'write_file', input: { path: 'lib/world.js', content: big(300) } }] },
      { text: ['FILES: lib/world.js — world()'], content: [] },
      { text: ['Built.'], content: [] },
      { text: ['Split.'], content: [] }
    ])
    // A budget big enough to delegate: below it run_agent is refused and the builder writes itself.
    await runWidgetToolLoop({ ...chatBase, maxTokens: 64_000, client, ...r, agents: { deadlineAt: Date.now() + 600_000 }, onDelta: () => {} })
    // The agent ran in its own lane (its write never reached the builder's conversation)…
    const builderSaw = JSON.stringify(streamArgs[3]!.messages)
    expect(builderSaw).not.toContain('"id":"aw"')
    expect(builderSaw).toContain('FILES: lib/world.js')
    // …and its oversized module still got the split pass.
    const last = JSON.stringify((streamArgs.at(-1)!.messages as { content: unknown }[]).at(-1)!.content)
    expect(last).toContain('lib/world.js (300 lines)')
  })
})
