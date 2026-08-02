// @vitest-environment node
//
// Unit tests for the AI codegen proxy `server/api/widgets/generate.post.ts`.
//
// The handler is a Nitro h3 `defineEventHandler` that relies on auto-imported
// helpers (`defineEventHandler`, `useRuntimeConfig`, `readBody`, `createError`,
// `setHeader`). Nitro/Nuxt inject these via unimport at build time; in a bare
// node test they don't exist, so the module would throw at evaluation. We bridge
// the two ways Vitest sees them:
//   - `useRuntimeConfig` is rewritten by the Nuxt unimport transform into an
//     *import* from `#app/nuxt`, whose real implementation needs a live Nuxt app
//     ("[nuxt] instance unavailable"). A `globalThis` stub can't intercept an
//     imported binding, so we `vi.mock('#app/nuxt')` and feed it a mutable
//     `runtimeConfig` (via `vi.hoisted`) that tests reset per case.
//   - `defineEventHandler`, `readBody`, `createError`, `setHeader` are *not*
//     rewritten in this node env, so the handler reads them off `globalThis`. We
//     install them before importing the handler: `defineEventHandler` /
//     `createError` come straight from `h3` so error shapes (statusCode/
//     statusMessage on a real H3Error) are authentic; `readBody` / `setHeader`
//     are test-controlled stubs we reset per test to drive branches and assert
//     calls.
// `@anthropic-ai/sdk` is mocked so no API key / network is needed and we can
// assert exactly how the streaming request is built and consumed.

import { describe, it, expect, vi, beforeEach, beforeAll, afterEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { WIDGET_CONTRACT_PROMPT } from '~/codegen/widgetPrompt'
import { drainActivity } from '~/codegen/activity'

// ---- Nuxt runtime-config mock -----------------------------------------------
// `useRuntimeConfig` is auto-imported from `#app/nuxt`; replace it with a stub
// that returns a mutable config the tests control. `vi.hoisted` lets the hoisted
// `vi.mock` factory close over the same object the tests mutate per case.
const cfgState = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, unknown> }))
vi.mock('#app/nuxt', () => ({
  useRuntimeConfig: () => cfgState.runtimeConfig
}))

// Billing gate pulls in #supabase/server; stub it so node tests stay offline.
vi.mock('~~/server/utils/billing/credits', () => ({
  estimateTokens: (chars: number) => Math.ceil(Math.max(0, chars) / 3.5),
  openCreditGate: vi.fn(async (_event: unknown, opts: { maxTokens: number }) => ({
    userId: 'test-user',
    holdId: 'test-hold',
    granted: 999_999,
    cappedMaxTokens: opts.maxTokens,
    finish: vi.fn(async () => {})
  }))
}))

// ---- Anthropic SDK mock -----------------------------------------------------
// Captures the most recent constructor args and stream() call so tests can make
// assertions about how the request was built.
//
// CONTROL-FLOW NOTE: the handler's stream `start()` does, in order,
// `messages.stream(...)` -> `.on('text', cb)` -> `await finalMessage()` ->
// `controller.close()`. Because `finalMessage()` resolves and the controller
// closes immediately, deltas must be delivered *synchronously while `on('text')`
// is registering* — pushing them after `finalMessage()` resolves would enqueue
// into an already-closed controller. So the mock replays `streamState.deltas`
// during `on('text', cb)`.
const streamState: {
  ctorArgs: unknown
  streamArgs: unknown
  deltas: string[]
  finalMessage: () => Promise<unknown>
} = {
  ctorArgs: undefined,
  streamArgs: undefined,
  deltas: [],
  finalMessage: vi.fn(async () => ({ id: 'msg_1' }))
}

const streamFn = vi.fn((args: unknown) => {
  streamState.streamArgs = args
  return {
    on(event: string, cb: (delta: string) => void) {
      if (event === 'text') for (const d of streamState.deltas) cb(d)
      return this
    },
    finalMessage: () => streamState.finalMessage()
  }
})

vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    messages: { stream: typeof streamFn }
    constructor(args: unknown) {
      streamState.ctorArgs = args
      this.messages = { stream: streamFn }
    }
  }
  return { default: FakeAnthropic }
})

// ---- Nitro auto-import shims -------------------------------------------------
// These helpers are read off `globalThis` by the handler in this node env (they
// are not rewritten by the unimport transform), so we install them directly.
let bodyToReturn: unknown
const setHeaderMock = vi.fn()

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.setHeader = setHeaderMock
})

// Imported dynamically *after* the globals exist.
type Handler = (event: unknown) => Promise<ReadableStream>
let handler: Handler

beforeAll(async () => {
  const mod = await import('~~/server/api/widgets/generate.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  cfgState.runtimeConfig = { anthropicApiKey: 'sk-test-key' }
  bodyToReturn = { prompt: 'a BTC chart' }
  streamState.ctorArgs = undefined
  streamState.streamArgs = undefined
  streamState.deltas = []
  streamState.finalMessage = vi.fn(async () => ({ id: 'msg_1' }))
  streamFn.mockClear()
  streamFn.mockImplementation((args: unknown) => {
    streamState.streamArgs = args
    return {
      on(event: string, cb: (delta: string) => void) {
        if (event === 'text') for (const d of streamState.deltas) cb(d)
        return this
      },
      finalMessage: () => streamState.finalMessage()
    }
  })
  setHeaderMock.mockClear()
  delete process.env.ANTHROPIC_API_KEY
})

afterEach(() => {
  vi.clearAllMocks()
})

// Drains a ReadableStream<Uint8Array> into a decoded string.
async function drain(stream: ReadableStream): Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let out = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) out += decoder.decode(value as Uint8Array)
  }
  return out
}

// The stream interleaves \x1e activity records (thinking / phase / tool / widget)
// with the code text; the client strips them before parsing (codegen/activity.ts).
// Mirror that here so assertions run against the code channel, not the raw wire.
// The \f turn-reset and \x1f usage trailer are NOT activity records, so they pass
// through untouched (a couple of tests still assert on them).
function codeChannel(raw: string): string {
  return drainActivity(raw).text
}

/** The other half of the wire: the activity records themselves, in order. The
 *  terminal `done` / `error` records ride here too — they are how a stream says how
 *  it ENDED, which is the only thing that distinguishes a finished turn from a
 *  connection that died before the model said a word. */
function records(raw: string) {
  return drainActivity(raw).events
}

const fakeEvent = () => ({}) as unknown

describe('POST /api/widgets/generate', () => {
  it('rejects with 500 when no API key is configured', async () => {
    cfgState.runtimeConfig = {}
    delete process.env.ANTHROPIC_API_KEY
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 500
    })
  })

  it('rejects with 400 when the prompt is missing or blank', async () => {
    bodyToReturn = { prompt: '   ' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing prompt'
    })
    expect(streamFn).not.toHaveBeenCalled()
  })

  it('rejects with 413 when a field exceeds its size cap', async () => {
    bodyToReturn = { prompt: 'x'.repeat(16_001) } // over FIELD_CAPS.prompt
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 413 })
    expect(streamFn).not.toHaveBeenCalled() // never reaches the Anthropic call
  })

  it('builds the generation request and streams Anthropic text deltas back', async () => {
    bodyToReturn = {
      prompt: 'a candlestick chart for ETH',
      providers: [{ id: 'oanda', name: 'OANDA', connected: true }]
    }
    streamState.deltas = ['export ', 'async function render(){}']

    const result = await handler(fakeEvent())
    expect(result).toBeInstanceOf(ReadableStream)

    // Plain-text streaming headers are set before returning the stream.
    expect(setHeaderMock).toHaveBeenCalledWith(
      expect.anything(),
      'content-type',
      'text/plain; charset=utf-8'
    )

    // Draining the stream is what drives the handler's start() and invokes the
    // mocked Anthropic client.
    const streamed = await drain(result)

    // Client constructed with the configured key.
    expect(streamState.ctorArgs).toMatchObject({ apiKey: 'sk-test-key' })

    // Request carries the contract as the system prompt + the built user message.
    const args = streamState.streamArgs as {
      model: string
      system: { type: string; text: string; cache_control: { type: string } }[]
      messages: { role: string; content: string }[]
    }
    expect(args.model).toBe('claude-sonnet-4-6')
    // System is a cache-controlled content block (prompt caching, #37).
    expect(args.system).toEqual([
      { type: 'text', text: WIDGET_CONTRACT_PROMPT, cache_control: { type: 'ephemeral' } }
    ])
    expect(args.messages[0]!.role).toBe('user')
    // buildGenerationPrompt output: provider capability card + the new request.
    expect(args.messages[0]!.content).toContain('oanda (OANDA) — CONNECTED')
    expect(args.messages[0]!.content).toContain('a candlestick chart for ETH')

    // The deltas emitted by the stream reached the consumer in order (once the
    // interleaved activity records — e.g. the phase:writing marker — are stripped).
    expect(codeChannel(streamed)).toBe('export async function render(){}')
    expect(streamState.finalMessage).toHaveBeenCalled()
  })

  it('exposes the get_venue_doc tool and injects the doc index when docIndex is sent', async () => {
    bodyToReturn = {
      prompt: 'an oanda order ticket',
      providers: [{ id: 'oanda', name: 'OANDA', connected: true }],
      docIndex: [{ id: 'oanda', name: 'OANDA', paths: ['oanda/v20/endpoints/Order.md'] }]
    }
    streamState.deltas = ['export async function render(){}']
    const result = await handler(fakeEvent())
    const streamed = await drain(result)

    const args = streamState.streamArgs as {
      tools?: { name: string }[]
      messages: { content: string }[]
    }
    // The retrieval tool is offered...
    expect(args.tools?.map((t) => t.name)).toContain('get_venue_doc')
    // ...and the available paths are listed in the prompt for the model to pick.
    expect(args.messages[0]!.content).toContain('Available reference docs')
    expect(args.messages[0]!.content).toContain('oanda/v20/endpoints/Order.md')
    // No tool was actually called (mock returns no tool_use), so the code streams
    // straight through with no turn-reset marker.
    expect(codeChannel(streamed)).toBe('export async function render(){}')
    expect(streamed).not.toContain('\f')
  })

  it('appends the usage trailer (\\x1f + camelCase JSON) after the final text', async () => {
    streamState.deltas = ['export async function render(){}']
    streamState.finalMessage = vi.fn(async () => ({
      id: 'msg_1',
      usage: { input_tokens: 1200, output_tokens: 640, cache_read_input_tokens: 30, cache_creation_input_tokens: 8 }
    }))

    const streamed = await drain(await handler(fakeEvent()))

    // Strip activity records first; the \x1f usage trailer is not an activity record
    // so it survives into the code channel, split off here.
    const [text, trailer, extra] = codeChannel(streamed).split('\x1f')
    expect(text).toBe('export async function render(){}')
    expect(extra).toBeUndefined() // exactly one trailer
    expect(JSON.parse(trailer!)).toEqual({
      inputTokens: 1200,
      outputTokens: 640,
      cacheReadTokens: 30,
      cacheWriteTokens: 8
    })
  })

  it('sends no trailer when the SDK reports no usage (mock/partial response)', async () => {
    streamState.deltas = ['code']
    const streamed = await drain(await handler(fakeEvent()))
    expect(codeChannel(streamed)).toBe('code')
    expect(streamed).not.toContain('\x1f')
  })

  it('runs the chat loop (chat system + write_widget) when `messages` is sent', async () => {
    bodyToReturn = {
      messages: [
        { role: 'user', content: 'a forex chart' },
        { role: 'assistant', content: 'OANDA or Binance?' },
        { role: 'user', content: 'OANDA — build it' }
      ],
      label: 'a forex chart'
    }
    // The model calls write_widget, then confirms in natural language.
    const code = 'export async function render(ctx){ ctx.mount.textContent = "fx" }'
    let round = 0
    streamFn.mockImplementation((args: unknown) => {
      streamState.streamArgs = args
      const turn = round++
      return {
        on(event: string, cb: (delta: string) => void) {
          if (event === 'text' && turn === 1) cb('Built your OANDA chart.')
          return this
        },
        finalMessage: async () =>
          turn === 0
            ? { id: 'm0', content: [{ type: 'tool_use', id: 'w1', name: 'write_widget', input: { code } }] }
            : { id: 'm1', content: [{ type: 'text', text: 'Built your OANDA chart.' }] }
      }
    })

    const streamed = await drain(await handler(fakeEvent()))

    // Chat mode uses the conversation-mode system and exposes write_widget.
    const args = streamState.streamArgs as {
      system: { text: string }[]
      tools?: { name: string }[]
      messages: { role: string; content: string }[]
    }
    expect(args.system[0]!.text).toContain('CONVERSATION MODE')
    expect(args.tools?.map((t) => t.name)).toEqual(expect.arrayContaining(['get_venue_doc', 'write_widget']))

    // The written module rides back as a `widget` activity record (not the code
    // channel), and the assistant's confirmation is the visible text.
    const events = drainActivity(streamed).events
    expect(events).toContainEqual({ t: 'widget', code })
    expect(codeChannel(streamed)).toContain('Built your OANDA chart.')
  })

  it('does NOT offer tools when no docIndex is sent', async () => {
    bodyToReturn = { prompt: 'a plain chart' }
    streamState.deltas = ['code']
    await drain(await handler(fakeEvent()))
    expect((streamState.streamArgs as { tools?: unknown }).tools).toBeUndefined()
  })

  it('falls back to ANTHROPIC_API_KEY env when runtimeConfig has none', async () => {
    cfgState.runtimeConfig = {}
    process.env.ANTHROPIC_API_KEY = 'sk-env-key'
    const result = await handler(fakeEvent())
    await drain(result)
    expect(streamState.ctorArgs).toMatchObject({ apiKey: 'sk-env-key' })
  })

  it('surfaces an Anthropic failure as a terminal error record, not a truncated stream', async () => {
    // The route answered 200 the moment it opened this stream, so its status is spent.
    // Erroring the stream here reported NOTHING to the browser — it just stopped the
    // body, and a body that stops with zero bytes is indistinguishable from a
    // successful empty generation. That is exactly how an overloaded upstream became a
    // blank assistant bubble with no error and no Retry. The failure has to be ON the
    // wire, and the stream then has to close normally so the frame is delivered.
    streamFn.mockImplementationOnce(() => ({
      on() {
        return this
      },
      finalMessage: () => Promise.reject(new Error('upstream boom'))
    }))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await handler(fakeEvent())
    const raw = await drain(result)
    spy.mockRestore()

    expect(records(raw)).toContainEqual({ t: 'error', status: 500, message: 'upstream boom' })
    // …and never the clean-finish marker, which is what tells the client it can trust
    // an empty body.
    expect(records(raw)).not.toContainEqual({ t: 'done' })
  })

  it('marks a successful stream done, so an empty one is provably a broken one', async () => {
    streamState.deltas = ['export async function render() {}']
    const raw = await drain(await handler(fakeEvent()))
    expect(records(raw).at(-1)).toEqual({ t: 'done' })
  })
})
