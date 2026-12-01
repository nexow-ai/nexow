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
import { DEFAULT_CODEGEN_MODEL } from '~/codegen/config'
import { drainActivity } from '~/codegen/activity'
import { MAX_FILE_CHARS } from '~/widgets/files'
import { setDesignToolFixture } from '../fixtures/widgetDesign'
import { WIDGET_BUILD_ATTACHED_MAX_MS, WIDGET_BUILD_STALL_MS, DETACH_MAX_REMAINING_MS } from '~~/server/utils/requestGuards'

// ---- Nuxt runtime-config mock -----------------------------------------------
// `useRuntimeConfig` is auto-imported from `#app/nuxt`; replace it with a stub
// that returns a mutable config the tests control. `vi.hoisted` lets the hoisted
// `vi.mock` factory close over the same object the tests mutate per case.
// The front door has its own suite (widgetPlannedTeam); these script the builder's requests.
process.env.NEXOW_BUILD_PLANNER = 'off'

const cfgState = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, unknown> }))
vi.mock('#app/nuxt', () => ({
  useRuntimeConfig: () => cfgState.runtimeConfig
}))

// Billing gate pulls in #supabase/server; stub both so node tests stay offline.
// Auth now runs in the route BEFORE the stream opens (so anonymous callers still
// get a real HTTP 401); the gate itself is mocked and never calls serverSupabaseUser.
vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => ({ sub: 'test-user' }))
}))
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

// Durable-build bookkeeping — stubbed so the disconnect-handling tests below exercise
// ONLY the route's own dispatch logic (which branch runs, with what arguments), not
// widgetBuildJobs.ts's internals (covered by test/server/widgetBuildJobs.test.ts).
const checkpointWriter = vi.hoisted(() => ({
  saved: [] as Record<string, unknown>[],
  save: vi.fn((cp: Record<string, unknown>) => { checkpointWriter.saved.push(cp) }),
  // Resolves whether the newest checkpoint landed on the row.
  flush: vi.fn(async () => true),
  latest: vi.fn(() => null)
}))
const sliceState = vi.hoisted(() => ({ yieldAfter: Infinity, asked: 0 }))
const jobFns = vi.hoisted(() => ({
  createBuildJob: vi.fn(async () => 'job-1'),
  createCheckpointWriter: vi.fn(() => checkpointWriter),
  // The slice's clock + purse: `shouldYield` answers true once it was asked `yieldAfter` times.
  createSliceBudget: vi.fn(() => ({
    note: vi.fn(),
    shouldYield: () => ++sliceState.asked > sliceState.yieldAfter,
    outputLeft: () => Number.POSITIVE_INFINITY,
    credits: 0
  })),
  finishGenerationResult: vi.fn(async () => ({ versionId: 'v1' })),
  jobWasCancelled: vi.fn(async () => false),
  makeBuildCheckpoint: vi.fn((a: Record<string, unknown>) => ({ v: 1, at: 0, ...a })),
  markJobError: vi.fn(async () => {}),
  parkForRetry: vi.fn(async () => true),
  pushProgress: vi.fn(async () => {}),
  requeueContinuation: vi.fn(async () => true),
  requeueJob: vi.fn(async () => {}),
  resumeNoteFor: vi.fn((kind: string) => `[note:${kind}]`),
  startLeaseHeartbeat: vi.fn(() => () => {})
}))
// Partial: the side-effecting job functions are fakes; the pure helpers (the stall watch)
// stay real, so a test that moves fake time exercises the actual watchdog.
vi.mock('~~/server/utils/widgetBuildJobs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/widgetBuildJobs')>()),
  ...jobFns
}))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => ({}) }))

// The run_js round trip parks on the job row and polls it (covered by
// test/server/widgetBrowserTool.test.ts); here the wait is a fake that answers at once
// and records how many calls were parked at the same time. The queue stays real.
const browserTool = vi.hoisted(() => ({ active: 0, maxActive: 0, asks: [] as { toolUseId: string; input: unknown }[] }))
vi.mock('~~/server/utils/widgetBrowserTool', async (importOriginal) => {
  const real = await importOriginal<typeof import('~~/server/utils/widgetBrowserTool')>()
  return {
    ...real,
    waitForBrowserTool: vi.fn(async (_db: unknown, _jobId: string, ask: { toolUseId: string; input: unknown }) => {
      browserTool.asks.push({ toolUseId: ask.toolUseId, input: ask.input })
      browserTool.active++
      browserTool.maxActive = Math.max(browserTool.maxActive, browserTool.active)
      await new Promise((r) => setTimeout(r, 5))
      browserTool.active--
      return `answer for ${ask.toolUseId}`
    })
  }
})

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
    beta: { messages: { stream: typeof streamFn } }
    constructor(args: unknown) {
      streamState.ctorArgs = args
      this.messages = { stream: streamFn }
      // Same recorder: a test tells the endpoints apart by the fields fast mode adds.
      this.beta = { messages: { stream: streamFn } }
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
  cfgState.runtimeConfig = { openrouterApiKey: 'sk-test-key' }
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
  delete process.env.NUXT_OPENROUTER_API_KEY
  delete process.env.NEXOW_DETACH_WIDGET_BUILD
  delete process.env.NEXOW_WIDGET_BUILD_STALL_MS
  jobFns.createBuildJob.mockClear().mockResolvedValue('job-1')
  jobFns.finishGenerationResult.mockClear().mockResolvedValue({ versionId: 'v1' })
  jobFns.jobWasCancelled.mockClear().mockResolvedValue(false)
  jobFns.markJobError.mockClear().mockResolvedValue(undefined)
  jobFns.pushProgress.mockClear().mockResolvedValue(undefined)
  jobFns.requeueJob.mockClear().mockResolvedValue(undefined)
  jobFns.requeueContinuation.mockClear().mockResolvedValue(true)
  jobFns.startLeaseHeartbeat.mockClear()
  checkpointWriter.saved = []
  checkpointWriter.save.mockClear()
  checkpointWriter.latest.mockClear().mockReturnValue(null)
  sliceState.yieldAfter = Infinity
  sliceState.asked = 0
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
  // Turbo: the browser asks for speed 'fast'; the route — not the body — decides the
  // model, and holds credits at the fast rate under the fast billing id.
  it('runs a Turbo turn on the fast model, at fast speed, billed at the fast rate', async () => {
    bodyToReturn = { prompt: 'a clock', model: 'claude-sonnet-4-6', speed: 'fast' }
    streamState.deltas = ['export async function render(){}']
    await drain(await handler(fakeEvent()) as ReadableStream)
    // OpenRouter takes `speed` on its plain Messages endpoint; the beta flag is dropped.
    expect(streamState.streamArgs).toMatchObject({ model: 'anthropic/claude-opus-5.5', speed: 'fast' })
    expect(streamState.streamArgs).not.toHaveProperty('betas')
    const { openCreditGate } = await import('~~/server/utils/billing/credits')
    expect(vi.mocked(openCreditGate).mock.calls.at(-1)![1]).toMatchObject({ model: 'anthropic/claude-opus-5.5:fast' })
  })

  // An attached slice runs well past the default 5-minute hold; an expired hold settles
  // nothing, so the build would go unbilled.
  it('holds the credits for as long as an attached slice can run', async () => {
    bodyToReturn = { prompt: 'a clock' }
    streamState.deltas = ['export async function render(){}']
    await drain(await handler(fakeEvent()) as ReadableStream)
    const { openCreditGate } = await import('~~/server/utils/billing/credits')
    const ttl = (vi.mocked(openCreditGate).mock.calls.at(-1)![1] as { ttlSeconds?: number }).ttlSeconds
    expect(ttl).toBeGreaterThanOrEqual(30 * 60)
    expect(ttl).toBeLessThanOrEqual(3600)
  })

  it('rejects with 500 when no API key is configured', async () => {
    cfgState.runtimeConfig = {}
    delete process.env.NUXT_OPENROUTER_API_KEY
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
    expect(streamState.ctorArgs).toMatchObject({ authToken: 'sk-test-key' })

    // Request carries the contract as the system prompt + the built user message.
    const args = streamState.streamArgs as {
      model: string
      system: { type: string; text: string; cache_control: { type: string } }[]
      messages: { role: string; content: { type: string; text: string; cache_control?: unknown }[] }[]
    }
    // No model in the body: the default.
    expect(args.model).toBe(DEFAULT_CODEGEN_MODEL)
    // System is a cache-controlled content block (prompt caching, #37).
    expect(args.system).toEqual([
      { type: 'text', text: WIDGET_CONTRACT_PROMPT, cache_control: { type: 'ephemeral' } }
    ])
    expect(args.messages[0]!.role).toBe('user')
    // buildGenerationPrompt output: provider capability card + the new request. The
    // single user message is wrapped into a content-block array with a cache
    // breakpoint on its last (only) block — see withCacheBreakpoint in widgetToolLoop.ts.
    const promptText = args.messages[0]!.content[0]!.text
    expect(promptText).toContain('oanda (OANDA) — CONNECTED')
    expect(promptText).toContain('a candlestick chart for ETH')
    expect(args.messages[0]!.content[0]!.cache_control).toEqual({ type: 'ephemeral' })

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
      messages: { content: { type: string; text: string }[] }[]
    }
    // The retrieval tool is offered...
    expect(args.tools?.map((t) => t.name)).toContain('get_venue_doc')
    // ...and the available paths are listed in the prompt for the model to pick.
    const promptText = args.messages[0]!.content[0]!.text
    expect(promptText).toContain('Available reference docs')
    expect(promptText).toContain('oanda/v20/endpoints/Order.md')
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
            ? { id: 'm0', content: [setDesignToolFixture, { type: 'tool_use', id: 'w1', name: 'write_widget', input: { code } }] }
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

  // The file tools edit a DRAFT the route seeds from the request. It used to seed from
  // `previousCode`, which the chat client never sent — so every platform turn edited an
  // empty index.js: read_file showed nothing, edit_file could never match, and a widget
  // that already had lib/*.js committed a tree with them missing.
  it('seeds the file-tool draft from previousFiles, so read_file sees the real widget', async () => {
    const entry = "import { a } from './lib/a.js'\nexport async function render(ctx){ ctx.mount.textContent = a }"
    bodyToReturn = {
      messages: [{ role: 'user', content: 'rename a to b' }],
      label: 'rename',
      previousFiles: [{ path: 'index.js', code: entry }, { path: 'lib/a.js', code: 'export const a = 1' }]
    }
    const rounds: { messages: { role: string; content: unknown }[] }[] = []
    let round = 0
    streamFn.mockImplementation((args: unknown) => {
      rounds.push(args as (typeof rounds)[number])
      streamState.streamArgs = args
      const turn = round++
      return {
        on(event: string, cb: (delta: string) => void) {
          if (event === 'text' && turn === 1) cb('Looked.')
          return this
        },
        finalMessage: async () =>
          turn === 0
            ? { id: 'm0', content: [{ type: 'tool_use', id: 't1', name: 'read_file', input: { path: 'lib/a.js' } }] }
            : { id: 'm1', content: [{ type: 'text', text: 'Looked.' }] }
      }
    })

    await drain(await handler(fakeEvent()))

    // The tool_result the model read back in round 2 carries the lib's real source.
    const toolResults = rounds[1]!.messages[rounds[1]!.messages.length - 1]!
    const text = JSON.stringify(toolResults.content)
    expect(text).toContain('lib/a.js (1 lines)')
    expect(text).toContain('export const a = 1')
    expect(text).not.toContain('No file at')
  })

  // The deprecated write_widget alias writes the ENTRY file into the same draft. The wire
  // record it produced carried the module alone, so a lib the model had just created
  // with write_file vanished from the version the client committed — index.js then
  // imported a file that was never stored.
  it('write_widget after write_file puts the whole tree on the wire', async () => {
    bodyToReturn = { messages: [{ role: 'user', content: 'a two-file widget' }], label: 'two files' }
    const entry = "import { a } from './lib/a.js'\nexport async function render(ctx){ ctx.mount.textContent = a }"
    let round = 0
    streamFn.mockImplementation((args: unknown) => {
      streamState.streamArgs = args
      const turn = round++
      return {
        on(event: string, cb: (delta: string) => void) {
          if (event === 'text' && turn === 2) cb('Built it.')
          return this
        },
        finalMessage: async () => {
          if (turn === 0) return { id: 'm0', content: [setDesignToolFixture, { type: 'tool_use', id: 't1', name: 'write_file', input: { path: 'lib/a.js', content: 'export const a = 1' } }] }
          if (turn === 1) return { id: 'm1', content: [{ type: 'tool_use', id: 't2', name: 'write_widget', input: { code: entry } }] }
          return { id: 'm2', content: [{ type: 'text', text: 'Built it.' }] }
        }
      }
    })

    const streamed = await drain(await handler(fakeEvent()))
    const widgets = records(streamed).filter((e) => e.t === 'widget') as { t: 'widget'; code: string; files?: { path: string }[] }[]
    const last = widgets[widgets.length - 1]!
    expect(last.code).toBe(entry)
    expect(last.files?.map((f) => f.path)).toEqual(['index.js', 'lib/a.js'])
  })

  // The draft REFUSES an oversized module (the per-file / whole-tree caps). The alias used
  // to answer "Widget saved. It is now rendering" anyway and put the refused module on the
  // wire, so the model moved on and the client committed code the caps had just rejected.
  it('reports a refused write_widget as refused, and puts nothing on the wire', async () => {
    bodyToReturn = { messages: [{ role: 'user', content: 'make it huge' }], label: 'huge' }
    const tooBig = `export async function render(ctx){ ctx.mount.textContent = '${'x'.repeat(MAX_FILE_CHARS + 1)}' }`
    let round = 0
    const toolResults: string[] = []
    streamFn.mockImplementation((args: unknown) => {
      streamState.streamArgs = args
      const turn = round++
      const messages = (args as { messages?: { role: string; content: unknown }[] }).messages ?? []
      for (const m of messages) {
        if (m.role !== 'user' || !Array.isArray(m.content)) continue
        for (const block of m.content as { type?: string; content?: string }[]) {
          if (block.type === 'tool_result' && typeof block.content === 'string') toolResults.push(block.content)
        }
      }
      return {
        on(event: string, cb: (delta: string) => void) {
          if (event === 'text' && turn === 1) cb('It was too big.')
          return this
        },
        finalMessage: async () =>
          turn === 0
            ? { id: 'm0', content: [setDesignToolFixture, { type: 'tool_use', id: 'w1', name: 'write_widget', input: { code: tooBig } }] }
            : { id: 'm1', content: [{ type: 'text', text: 'It was too big.' }] }
      }
    })

    const streamed = await drain(await handler(fakeEvent()))

    expect(toolResults.some((r) => r.includes('over the') && r.includes('limit'))).toBe(true)
    expect(toolResults.some((r) => r.includes('Widget saved'))).toBe(false)
    expect(records(streamed).filter((e) => e.t === 'widget')).toEqual([])
  })

  it('drops the venue-doc tools when no docIndex is sent, keeping the doc-less two', async () => {
    bodyToReturn = { prompt: 'a plain chart' }
    streamState.deltas = ['code']
    await drain(await handler(fakeEvent()))
    // What goes is `get_venue_doc`: with no docs advertised there is nothing for it
    // to read. What stays is everything that does not depend on the index —
    // endpoint verification, because an unverified ctx.data.http() URL is the top
    // cause of dead widgets, and the public-APIs directory, which is its own ~700
    // entry corpus rather than a view onto docIndex and is therefore exactly as
    // useful to a doc-less generation (see widgetToolLoop: both branches carry it).
    const tools = (streamState.streamArgs as { tools?: { name: string }[] }).tools
    expect(tools?.map((t) => t.name)).toEqual(['probe_url', 'search_public_apis'])
  })

  it('falls back to NUXT_OPENROUTER_API_KEY env when runtimeConfig has none', async () => {
    cfgState.runtimeConfig = {}
    process.env.NUXT_OPENROUTER_API_KEY = 'sk-env-key'
    const result = await handler(fakeEvent())
    await drain(result)
    expect(streamState.ctorArgs).toMatchObject({ authToken: 'sk-env-key' })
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

  it('flushes a phase ping before the credit gate resolves, so headers are not blocked on the ledger', async () => {
    // The bug this locks: credit-gate + createBuildJob ran before the stream was
    // returned, so a slow reserve left the browser waiting on headers until
    // AI_STREAM_OPEN_MS fired with "the reply never arrived" and no job to rescue.
    const { openCreditGate } = await import('~~/server/utils/billing/credits')
    let releaseGate!: () => void
    const gateHeld = new Promise<void>((r) => { releaseGate = r })
    vi.mocked(openCreditGate).mockImplementationOnce(async (_event, opts: { maxTokens: number }) => {
      await gateHeld
      return {
        userId: 'test-user',
        holdId: 'test-hold',
        granted: 999_999,
        cappedMaxTokens: opts.maxTokens,
        finish: vi.fn(async () => null)
      }
    })

    streamState.deltas = ['export async function render() {}']
    const stream = await handler(fakeEvent())
    const reader = stream.getReader()
    // First chunk must arrive while the gate is still held — that's the open ping.
    const first = await reader.read()
    expect(first.done).toBe(false)
    const firstText = new TextDecoder().decode(first.value as Uint8Array)
    expect(records(firstText)).toContainEqual({ t: 'phase', phase: 'thinking' })
    // Gate has not resolved yet — the model must not have been called.
    expect(streamFn).not.toHaveBeenCalled()

    releaseGate()
    // Drain the rest so the handler settles cleanly.
    for (;;) {
      const { done } = await reader.read()
      if (done) break
    }
    expect(streamFn).toHaveBeenCalled()
  })

  it('surfaces an in-stream credit-gate 402 as an error frame (status is already spent)', async () => {
    const { openCreditGate } = await import('~~/server/utils/billing/credits')
    vi.mocked(openCreditGate).mockRejectedValueOnce(
      createError({
        statusCode: 402,
        statusMessage: 'insufficient_credits',
        data: { error: 'insufficient_credits', balance: 12 }
      })
    )
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const raw = await drain(await handler(fakeEvent()))
    spy.mockRestore()

    expect(records(raw)).toContainEqual({
      t: 'error',
      status: 402,
      code: 'insufficient_credits',
      balance: 12
    })
    expect(records(raw)).not.toContainEqual({ t: 'done' })
    // Never reached the model.
    expect(streamFn).not.toHaveBeenCalled()
  })

  it('rejects with 401 before opening the stream when there is no session', async () => {
    const { serverSupabaseUser } = await import('#supabase/server')
    vi.mocked(serverSupabaseUser).mockResolvedValueOnce(null)
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401 })
    expect(streamFn).not.toHaveBeenCalled()
  })
})

// A durable-build chat body: `messages` + `widgetId` is what makes the route open a
// widget_build_jobs row at all — one-shot generation (no widgetId) never reaches any
// of the branches below.
const chatBodyWithWidget = () => ({
  messages: [{ role: 'user', content: 'a BTC chart' }],
  widgetId: 'w1',
  userText: 'a BTC chart',
  turnId: 'turn-1',
  label: 'a BTC chart'
})

/** A fake H3Event whose waitUntil captures the detached promise(s) `cancel()` hands
 *  it, so tests can await them instead of racing real background work. */
function fakeEventCapturingWaitUntil() {
  const tasks: Promise<unknown>[] = []
  return { event: { waitUntil: (p: Promise<unknown>) => { tasks.push(p) } } as unknown, tasks }
}

/** Hold the Anthropic call open until the test decides to resolve it — lets a test
 *  fire cancel() while the generation is still genuinely in flight. */
function hangFinalMessage(): (result: unknown) => void {
  let resolve!: (result: unknown) => void
  streamState.finalMessage = vi.fn(() => new Promise((r) => { resolve = r }))
  return (result: unknown) => resolve(result)
}

/**
 * Credit gate + createBuildJob now run inside start() after the stream is returned.
 * Pull the first chunk (the phase ping) so those awaits have resolved before a test
 * fires cancel() — otherwise cancel races the insert and sees no jobId.
 */
async function awaitStreamOpen(stream: ReadableStream): Promise<void> {
  const reader = stream.getReader()
  await reader.read()
  reader.releaseLock()
}

describe('POST /api/widgets/generate — disconnect handling (durable chat builds)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  // The slice's own BACKSTOP fired mid-round. That is not a failed build any more — the old
  // answer was "did not finish inside the time limit — try asking for a smaller change". The
  // turn hands over to its next slice from the last checkpoint and the stream says so.
  async function timeOut(body: Record<string, unknown>) {
    vi.useFakeTimers()
    bodyToReturn = body
    let fail!: (e: unknown) => void
    streamState.finalMessage = vi.fn(() => new Promise((_, reject) => { fail = reject }))
    const result = await handler(fakeEvent()) as ReadableStream
    await awaitStreamOpen(result)
    // Nothing streams after the open: the STALL watchdog cuts the round (a long round that
    // keeps streaming would not be cut at all).
    vi.advanceTimersByTime(WIDGET_BUILD_STALL_MS + 30_000)
    fail(new Error('aborted'))
    vi.useRealTimers()
    return records(await drain(result))
  }
  const appBody = () => ({ ...chatBodyWithWidget(), turn: { text: 'a BTC chart' } })

  it('a slice cut off by its backstop hands over with a `continue` record — never a time-limit failure', async () => {
    const events = await timeOut(chatBodyWithWidget())
    // No round completed: a hand-over, but not progress — earlier failures still count.
    expect(jobFns.requeueContinuation).toHaveBeenCalledWith(expect.anything(), 'job-1', { progressed: false })
    expect(jobFns.markJobError).not.toHaveBeenCalled()
    expect(events).toContainEqual(expect.objectContaining({ t: 'continue', jobId: 'job-1' }))
    // No outcome on the wire: the client follows the job instead of committing partial work.
    expect(events.some((e) => e.t === 'error' || e.t === 'done')).toBe(false)
    // …and the resumed step is told it was cut off.
    const cp = checkpointWriter.saved.at(-1) as { loop: { note?: string }; idle: number }
    expect(cp.loop.note).toBe('[note:cut]')
    expect(cp.idle).toBe(1) // no round completed in this slice
  })

  // Measured live: a builder writing eight detailed agent specs spent ~10 minutes in ONE
  // round. An attached slice has no platform wall clock, so a round that keeps streaming is
  // never cut — the old fixed 12-minute backstop would have thrown it away.
  it('lets an attached round that keeps streaming run past the old 12-minute backstop', async () => {
    vi.useFakeTimers()
    bodyToReturn = chatBodyWithWidget()
    let emit!: (d: string) => void
    let finish!: (m: unknown) => void
    streamFn.mockImplementationOnce((args: unknown) => {
      streamState.streamArgs = args
      return {
        on(event: string, cb: (delta: string) => void) { if (event === 'text') emit = cb; return this },
        finalMessage: () => new Promise((resolve) => { finish = resolve })
      }
    })
    const result = await handler(fakeEvent()) as ReadableStream
    await awaitStreamOpen(result)
    for (let minute = 0; minute < 20; minute++) {
      vi.advanceTimersByTime(60_000)
      emit('more of a very long answer… ')
    }
    finish({ id: 'm1', content: [{ type: 'text', text: 'Done.' }] })
    vi.useRealTimers()
    const events = records(await drain(result))
    expect(jobFns.requeueContinuation).not.toHaveBeenCalled()
    expect(events.some((e) => e.t === 'continue' || e.t === 'error')).toBe(false)
    expect(events).toContainEqual(expect.objectContaining({ t: 'done' }))
  })

  it('an app turn is handed over the same way', async () => {
    const events = await timeOut(appBody())
    expect(jobFns.requeueContinuation).toHaveBeenCalledWith(expect.anything(), 'job-1', { progressed: false })
    expect(events).toContainEqual(expect.objectContaining({ t: 'continue' }))
  })

  it('a slice that did its share yields at a ROUND BOUNDARY with the loop checkpoint', async () => {
    bodyToReturn = chatBodyWithWidget()
    // Round 1 asks for a tool; the slice is told to yield before round 2.
    sliceState.yieldAfter = 0
    streamState.finalMessage = vi.fn(async () => ({ id: 'm0', content: [{ type: 'tool_use', id: 't1', name: 'list_files', input: {} }] }))
    const events = records(await drain(await handler(fakeEvent()) as ReadableStream))

    expect(streamFn).toHaveBeenCalledTimes(1)
    // A round completed: the build moved forward, so its failure count starts over.
    expect(jobFns.requeueContinuation).toHaveBeenCalledWith(expect.anything(), 'job-1', { progressed: true })
    expect(events).toContainEqual(expect.objectContaining({ t: 'continue', jobId: 'job-1' }))
    // The checkpoint carries round 1 — its tool_use and its result — for the next slice.
    const cp = checkpointWriter.saved.at(-1) as { loop: { rounds: number; tail: { role: string }[] }; slices: number }
    expect(cp.slices).toBe(1)
    expect(cp.loop.rounds).toBe(1)
    expect(cp.loop.tail.map((m) => m.role)).toEqual(['assistant', 'user'])
    expect(jobFns.finishGenerationResult).not.toHaveBeenCalled()
  })

  it('every completed round is checkpointed while the slice runs', async () => {
    bodyToReturn = chatBodyWithWidget()
    let turn = 0
    streamState.finalMessage = vi.fn(async () => (turn++ === 0
      ? { id: 'm0', content: [{ type: 'tool_use', id: 't1', name: 'list_files', input: {} }] }
      : { id: 'm1', content: [{ type: 'text', text: 'Done.' }] }))
    await drain(await handler(fakeEvent()) as ReadableStream)
    expect(checkpointWriter.saved.length).toBeGreaterThanOrEqual(1)
    expect((checkpointWriter.saved[0] as { loop: { rounds: number } }).loop.rounds).toBe(1)
    expect(jobFns.requeueContinuation).not.toHaveBeenCalled()
  })

  // Only the app's builds think at medium: the web keeps the API's default.
  it('an app turn thinks at medium effort and is marked as one on its job', async () => {
    bodyToReturn = appBody()
    streamState.deltas = ['Built it.']
    await drain(await handler(fakeEvent()) as ReadableStream)
    expect(streamState.streamArgs).toMatchObject({ output_config: { effort: 'medium' } })
    expect(jobFns.createBuildJob).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ payload: expect.objectContaining({ app: true }) }))
  })

  it('a web turn thinks at the build effort and is not marked as an app turn', async () => {
    bodyToReturn = chatBodyWithWidget()
    streamState.deltas = ['Built it.']
    await drain(await handler(fakeEvent()) as ReadableStream)
    expect(streamState.streamArgs).toHaveProperty('output_config', { effort: 'medium' })
    const payload = (jobFns.createBuildJob.mock.calls.at(-1) as unknown as [unknown, { payload: Record<string, unknown> }])[1].payload
    expect(payload).not.toHaveProperty('app')
  })

  it('an early disconnect with no progress still aborts and hands the job to the sweep', async () => {
    bodyToReturn = chatBodyWithWidget()
    hangFinalMessage() // never resolved — irrelevant to this branch, which doesn't await it
    const { event, tasks } = fakeEventCapturingWaitUntil()

    const result = await handler(event)
    await awaitStreamOpen(result)
    // Elapsed time since request start is near-zero here — nowhere near
    // DETACH_MAX_REMAINING_MS of WIDGET_BUILD_TIMEOUT_MS's budget, so this is the
    // ordinary "disconnected early" case.
    await result.cancel('client went away')
    await Promise.all(tasks)

    // PARKED for its next slice even with nothing done — never a plain 'queued' row that a
    // sweep still running pre-slicing code could take and re-run under the old time limit.
    expect(jobFns.requeueContinuation).toHaveBeenCalledWith(expect.anything(), 'job-1')
    expect(jobFns.requeueJob).not.toHaveBeenCalled()
    expect(jobFns.finishGenerationResult).not.toHaveBeenCalled()
  })

  it('a late disconnect within the detach window finishes and persists instead of throwing the work away', async () => {
    // Fake time crosses an hour of silence on purpose: the stall watchdog is not under test.
    process.env.NEXOW_WIDGET_BUILD_STALL_MS = '0'
    vi.useFakeTimers()
    bodyToReturn = chatBodyWithWidget()
    const resolveFinal = hangFinalMessage()
    // The loop's returned text comes from accumulated onDelta calls (registered
    // synchronously when messages.stream() is called), not from finalMessage()'s
    // content — so this must be set before handler() drives that call.
    streamState.deltas = ['Built it.']
    const { event, tasks } = fakeEventCapturingWaitUntil()

    const result = await handler(event)
    await awaitStreamOpen(result)
    // Land inside the detach-eligible window. Derived from the constants rather than
    // written out: this used to be a literal 110_000, which silently stopped meaning
    // "late" the moment the build ceiling moved.
    vi.advanceTimersByTime(WIDGET_BUILD_ATTACHED_MAX_MS - DETACH_MAX_REMAINING_MS + 1)
    await result.cancel('client went away')
    // The generation was still genuinely in flight when the disconnect happened —
    // it was NOT aborted, and resolves normally afterward.
    resolveFinal({ id: 'm1', content: [{ type: 'text', text: 'Built it.' }] })
    await Promise.all(tasks)

    expect(jobFns.finishGenerationResult).toHaveBeenCalledTimes(1)
    expect(jobFns.finishGenerationResult).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ id: 'job-1', widget_id: 'w1', turn_id: 'turn-1' }),
      expect.objectContaining({ text: 'Built it.', turnId: 'turn-1', userText: 'a BTC chart' })
    )
    expect(jobFns.requeueJob).not.toHaveBeenCalled()
    expect(jobFns.markJobError).not.toHaveBeenCalled()
  })

  it('an explicit Stop is honored even inside the detach window — nothing is persisted', async () => {
    // Fake time crosses an hour of silence on purpose: the stall watchdog is not under test.
    process.env.NEXOW_WIDGET_BUILD_STALL_MS = '0'
    vi.useFakeTimers()
    bodyToReturn = chatBodyWithWidget()
    jobFns.jobWasCancelled.mockResolvedValue(true) // the client already called /api/widgets/cancel
    const resolveFinal = hangFinalMessage()
    streamState.deltas = ['ignored']
    const { event, tasks } = fakeEventCapturingWaitUntil()

    const result = await handler(event)
    await awaitStreamOpen(result)
    vi.advanceTimersByTime(WIDGET_BUILD_ATTACHED_MAX_MS - DETACH_MAX_REMAINING_MS + 1)
    await result.cancel('client went away')
    resolveFinal({ id: 'm1', content: [{ type: 'text', text: 'ignored' }] })
    await Promise.all(tasks)

    expect(jobFns.finishGenerationResult).not.toHaveBeenCalled()
    // A deliberate Stop is retracted, not rescued — it must not go back to the sweep.
    expect(jobFns.requeueJob).not.toHaveBeenCalled()
  })

  it('falls back to requeuing for the sweep when the detached finish itself fails', async () => {
    // Fake time crosses an hour of silence on purpose: the stall watchdog is not under test.
    process.env.NEXOW_WIDGET_BUILD_STALL_MS = '0'
    vi.useFakeTimers()
    bodyToReturn = chatBodyWithWidget()
    jobFns.finishGenerationResult.mockRejectedValueOnce(new Error('persist failed'))
    const resolveFinal = hangFinalMessage()
    streamState.deltas = ['Built it.']
    const { event, tasks } = fakeEventCapturingWaitUntil()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await handler(event)
    await awaitStreamOpen(result)
    vi.advanceTimersByTime(WIDGET_BUILD_ATTACHED_MAX_MS - DETACH_MAX_REMAINING_MS + 1)
    await result.cancel('client went away')
    resolveFinal({ id: 'm1', content: [{ type: 'text', text: 'Built it.' }] })
    await Promise.all(tasks)
    spy.mockRestore()

    // Handed to the next slice, PARKED (not a plain 'queued' row).
    expect(jobFns.requeueContinuation).toHaveBeenCalledWith(expect.anything(), 'job-1')
  })

  it('the NEXOW_DETACH_WIDGET_BUILD=0 escape hatch falls back to the old abort+requeue behavior', async () => {
    // Fake time crosses an hour of silence on purpose: the stall watchdog is not under test.
    process.env.NEXOW_WIDGET_BUILD_STALL_MS = '0'
    process.env.NEXOW_DETACH_WIDGET_BUILD = '0'
    vi.useFakeTimers()
    bodyToReturn = chatBodyWithWidget()
    const resolveFinal = hangFinalMessage()
    streamState.deltas = ['ignored']
    const { event, tasks } = fakeEventCapturingWaitUntil()

    const result = await handler(event)
    await awaitStreamOpen(result)
    vi.advanceTimersByTime(WIDGET_BUILD_ATTACHED_MAX_MS - DETACH_MAX_REMAINING_MS + 1) // inside the window — the flag alone must suppress detaching
    await result.cancel('client went away')
    resolveFinal({ id: 'm1', content: [{ type: 'text', text: 'ignored' }] })
    await Promise.all(tasks)

    expect(jobFns.finishGenerationResult).not.toHaveBeenCalled()
    expect(jobFns.requeueContinuation).toHaveBeenCalledWith(expect.anything(), 'job-1')
  })
})

// The CLI transcript on the wire: every tool call is a start + end record with the
// tool_use id, bounded args, verdict, duration and meta; the todo list and each round's
// usage ride as records; the credit hold covers the subagent rounds; plan mode and the
// @-mentioned files reach the durable job so a rescue re-runs the same turn.
describe('POST /api/widgets/generate — transcript records', () => {
  it('emits tool/todo/usage records with ids and structured fields, and carries plan + mentions into the job', async () => {
    bodyToReturn = {
      messages: [{ role: 'user', content: 'plan a tide chart' }],
      widgetId: 'w1',
      turnId: 't-1',
      plan: true,
      mentionedFiles: ['index.js'],
      previousFiles: [{ path: 'index.js', code: 'export async function render(ctx) {}' }]
    }
    let round = 0
    streamFn.mockImplementation((args: unknown) => {
      streamState.streamArgs = args
      const turn = round++
      return {
        on(event: string, cb: (delta: string) => void) {
          if (event === 'text' && turn === 1) cb('Planned.')
          return this
        },
        finalMessage: async () =>
          turn === 0
            ? {
                id: 'm0',
                usage: { input_tokens: 100, output_tokens: 20 },
                content: [
                  { type: 'tool_use', id: 'tu-read', name: 'read_file', input: { path: 'index.js' } },
                  { type: 'tool_use', id: 'tu-todo', name: 'set_todos', input: { items: [{ text: 'probe', status: 'in_progress' }] } },
                  { type: 'tool_use', id: 'tu-edit', name: 'edit_file', input: { path: 'index.js', old_string: 'ctx', new_string: 'c' } }
                ]
              }
            : { id: 'm1', usage: { input_tokens: 50, output_tokens: 5 }, content: [{ type: 'text', text: 'Planned.' }] }
      }
    })

    const streamed = await drain(await handler(fakeEvent()))
    const evs = records(streamed) as Record<string, unknown>[]

    const starts = evs.filter((e) => e.t === 'tool' && !e.done)
    expect(starts.map((e) => [e.id, e.name])).toEqual([['tu-read', 'read_file'], ['tu-todo', 'set_todos'], ['tu-edit', 'edit_file']])
    expect(starts[0]!.args).toEqual({ path: 'index.js' })
    expect(starts[2]!.args).toEqual({ path: 'index.js', old_string: 'ctx', new_string: 'c' })
    const ends = Object.fromEntries(evs.filter((e) => e.t === 'tool' && e.done).map((e) => [e.id, e]))
    expect(ends['tu-read']).toMatchObject({ ok: true, meta: { lines: 1 } })
    expect(typeof ends['tu-read']!.ms).toBe('number')
    expect(String(ends['tu-read']!.result)).toContain('index.js (1 lines)')
    expect(ends['tu-todo']).toMatchObject({ ok: true, result: 'Todos: 0/1 done.' })
    // Plan mode: the edit is refused by the loop and the file is untouched (no `widget` record).
    expect(ends['tu-edit']).toMatchObject({ ok: false })
    expect(String(ends['tu-edit']!.result)).toContain('Plan mode')
    expect(evs.some((e) => e.t === 'widget')).toBe(false)
    expect(evs.filter((e) => e.t === 'todo')).toEqual([{ t: 'todo', items: [{ text: 'probe', status: 'in_progress' }] }])
    expect(evs.filter((e) => e.t === 'usage')).toEqual([
      { t: 'usage', round: 1, input: 100, output: 20, cacheRead: 0, cacheWrite: 0 },
      { t: 'usage', round: 2, input: 50, output: 5, cacheRead: 0, cacheWrite: 0 }
    ])
    expect(codeChannel(streamed)).toContain('Planned.')

    // The hold covers ONE SLICE's builder rounds, the repair round and the subagent budget
    // — a slice that spends it hands over and the next slice reserves again.
    const { openCreditGate } = await import('~~/server/utils/billing/credits')
    const { CHAT_SLICE_ROUNDS, SUBAGENT_ROUND_BUDGET } = await import('~/codegen/widgetToolLoop')
    const gateOpts = (openCreditGate as unknown as { mock: { calls: unknown[][] } }).mock.calls.at(-1)![1] as { rounds: number }
    expect(gateOpts.rounds).toBe(CHAT_SLICE_ROUNDS + 1 + SUBAGENT_ROUND_BUDGET)
    // The durable job carries what a rescue needs to re-run the same turn.
    const jobArgs = (jobFns.createBuildJob as unknown as { mock: { calls: unknown[][] } }).mock.calls.at(-1)![1] as { payload: { plan?: boolean; mentionedFiles?: string[] } }
    expect(jobArgs.payload.plan).toBe(true)
    expect(jobArgs.payload.mentionedFiles).toEqual(['index.js'])
  })
})

// The live checkpoint (widget_build_jobs.progress): while a job exists the route writes
// the transcript so far on every structural row (and a final flush), and never again
// once the attempt is cancelled — the sweep owns the row from then on.
describe('POST /api/widgets/generate — progress checkpoints', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('writes the transcript to the job on structural rows and flushes once at the end', async () => {
    bodyToReturn = { ...(chatBodyWithWidget() as object), previousFiles: [{ path: 'index.js', code: 'export async function render(ctx) {}' }] }
    let round = 0
    streamFn.mockImplementation((args: unknown) => {
      streamState.streamArgs = args
      const turn = round++
      return {
        on(event: string, cb: (delta: string) => void) {
          if (event === 'text' && turn === 1) cb('Done.')
          return this
        },
        finalMessage: async () =>
          turn === 0
            ? { id: 'm0', content: [{ type: 'tool_use', id: 'tu-read', name: 'read_file', input: { path: 'index.js' } }] }
            : { id: 'm1', content: [{ type: 'text', text: 'Done.' }] }
      }
    })
    await drain(await handler(fakeEvent()))
    const calls = jobFns.pushProgress.mock.calls as unknown as [unknown, string, { events: { type: string; name?: string; status?: string }[]; at: number }][]
    expect(calls.length).toBeGreaterThanOrEqual(2)
    for (const [, jobId, progress] of calls) {
      expect(jobId).toBe('job-1')
      expect(typeof progress.at).toBe('number')
    }
    // The first checkpoint is the tool row starting; the last carries the settled turn.
    expect(calls[0]![2].events).toEqual([expect.objectContaining({ type: 'tool', name: 'read_file', status: 'running' })])
    const last = calls[calls.length - 1]![2].events
    expect(last).toEqual([
      expect.objectContaining({ type: 'tool', name: 'read_file', status: 'done' }),
      expect.objectContaining({ type: 'text', text: 'Done.', done: true })
    ])
  })

  it('writes nothing once the attempt is cancelled, even if the model answers afterwards', async () => {
    bodyToReturn = chatBodyWithWidget()
    const resolveFinal = hangFinalMessage()
    const { event, tasks } = fakeEventCapturingWaitUntil()
    const result = await handler(event)
    await awaitStreamOpen(result)
    await result.cancel('client went away')
    await Promise.all(tasks)
    const before = jobFns.pushProgress.mock.calls.length
    // The hung round now resolves with a tool call: the recorder still runs, the pump is stopped.
    resolveFinal({ id: 'm0', content: [{ type: 'tool_use', id: 'tu1', name: 'list_files', input: {} }] })
    await new Promise((r) => setTimeout(r, 20))
    expect(jobFns.pushProgress.mock.calls.length).toBe(before)
    expect(jobFns.requeueContinuation).toHaveBeenCalledWith(expect.anything(), 'job-1')
  })
})

// The agent's console and its charts: run_js is parked for the open tab (a `browser-tool`
// record names the job and the call) and parallel calls park one after another, since the
// job row has one slot; plot_data paints a `plot` record and lands in the checkpoint.
describe('POST /api/widgets/generate — run_js and plots', () => {
  beforeEach(() => {
    browserTool.active = 0
    browserTool.maxActive = 0
    browserTool.asks = []
  })

  function consoleTurn() {
    let round = 0
    streamFn.mockImplementation((args: unknown) => {
      streamState.streamArgs = args
      const turn = round++
      return {
        on(event: string, cb: (delta: string) => void) {
          if (event === 'text' && turn === 1) cb('BTC is up.')
          return this
        },
        finalMessage: async () =>
          turn === 0
            ? {
                id: 'm0',
                content: [
                  { type: 'tool_use', id: 'tu-js1', name: 'run_js', input: { code: 'return 1', note: 'price' } },
                  { type: 'tool_use', id: 'tu-js2', name: 'run_js', input: { code: 'return 2', note: 'volume' } },
                  { type: 'tool_use', id: 'tu-plot', name: 'plot_data', input: { title: 'BTC', type: 'line', series: [{ name: 'close', values: [1, 2, 3] }] } }
                ]
              }
            : { id: 'm1', content: [{ type: 'text', text: 'BTC is up.' }] }
      }
    })
  }

  it('parks each run_js for the tab in turn, returns its answer, and paints the plot', async () => {
    bodyToReturn = chatBodyWithWidget()
    consoleTurn()
    const streamed = await drain(await handler(fakeEvent()))
    const evs = records(streamed) as Record<string, unknown>[]

    expect(evs.filter((e) => e.t === 'browser-tool')).toEqual([
      { t: 'browser-tool', jobId: 'job-1', toolUseId: 'tu-js1', name: 'run_js', input: { code: 'return 1', note: 'price' } },
      { t: 'browser-tool', jobId: 'job-1', toolUseId: 'tu-js2', name: 'run_js', input: { code: 'return 2', note: 'volume' } }
    ])
    expect(browserTool.asks.map((a) => a.toolUseId)).toEqual(['tu-js1', 'tu-js2'])
    expect(browserTool.maxActive).toBe(1)
    const ends = Object.fromEntries(evs.filter((e) => e.t === 'tool' && e.done).map((e) => [e.id, e]))
    expect(ends['tu-js1']).toMatchObject({ ok: true, result: 'answer for tu-js1' })
    expect(ends['tu-js2']).toMatchObject({ ok: true, result: 'answer for tu-js2' })

    const plots = evs.filter((e) => e.t === 'plot')
    expect(plots).toHaveLength(1)
    expect(plots[0]!.spec).toMatchObject({ title: 'BTC', type: 'line', series: [{ name: 'close', values: [1, 2, 3] }] })
    expect(String(ends['tu-plot']!.result)).toContain('Plotted 1 series')
    // An answer turn: prose and a chart, no new version.
    expect(evs.some((e) => e.t === 'widget')).toBe(false)
    expect(codeChannel(streamed)).toContain('BTC is up.')

    const calls = jobFns.pushProgress.mock.calls as unknown as [unknown, string, { events: { type: string }[] }][]
    expect(calls.at(-1)![2].events.some((e) => e.type === 'plot')).toBe(true)
  })

  it('answers run_js with the no-browser error when the turn has no job to park on', async () => {
    bodyToReturn = { messages: [{ role: 'user', content: 'what is BTC at?' }] }
    consoleTurn()
    const evs = records(await drain(await handler(fakeEvent()))) as Record<string, unknown>[]
    expect(evs.some((e) => e.t === 'browser-tool')).toBe(false)
    expect(browserTool.asks).toEqual([])
    const end = evs.find((e) => e.t === 'tool' && e.done && e.id === 'tu-js1')
    expect(String(end!.result)).toContain('error')
  })
})
