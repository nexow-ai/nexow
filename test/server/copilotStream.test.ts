// @vitest-environment node
//
// The Copilot platform transport — `server/api/copilot/stream.post.ts`.
//
// This route is the only place a signed-in user can spend the OPERATOR's Anthropic
// key from the Copilot panel, and it is a *streaming* route, which is what makes it
// worth pinning line by line. Four properties decide whether it is safe, and all four
// are invisible in normal use:
//
//   * MONEY IN: a credit hold is opened BEFORE the model call and the reply is capped
//     to what the hold can pay for (`gate.cappedMaxTokens`), not to the raw 16k ask.
//     Auth lives inside that gate — a 401/402 must abort the turn with the upstream
//     call never made, and must not have stamped the NDJSON content-type onto what is
//     really a JSON error envelope;
//   * MONEY OUT: the hold is settled with the REAL token usage before the stream
//     closes (post-close async work is dropped on Workers), refunded in full when the
//     provider throws, and settled exactly once when the browser disconnects mid-turn
//     — with one pinned exception, a disconnect that lands INSIDE the settle, where
//     the route fires a second identical settle and only the gate's own once-only
//     contract keeps the ledger straight. A leaked hold silently freezes a user's
//     balance until the reconcile sweep notices;
//   * THE KEY: this is a credential proxy. The operator's Anthropic key is spent on
//     the caller's behalf and must never come back out — not in a frame, not in a
//     header, and not inside the provider's own 401 body, which quotes it;
//   * THE WIRE: the browser's agent loop parses these frames as if they came from
//     Anthropic directly (see test/copilot/copilotPlatformClient.test.ts, which drives
//     the other end of exactly this format). So: one JSON object per line, raw events
//     forwarded verbatim, a terminating `__final` frame carrying content + stop_reason
//     + usage, and — the easy one to break — a newline INSIDE a text delta must stay
//     escaped, or one frame becomes two and the client's line splitter chokes;
//   * THE REQUEST: the relay is an ALLOW-LIST, not a body spread — the model list
//     holds against a hostile body and no other Messages param (`max_tokens`, which
//     would defeat the credit cap, `metadata`, `betas`) can be injected through it —
//     and the generation-specific reasoning knobs are re-checked against the model the
//     server actually resolved. Sending `output_config.effort` or adaptive thinking to Haiku
//     4.5 is a hard 400, so a stale client bundle must get a working (if unthinking)
//     turn instead of a failed one.
//     The same goes for the web_search SERVER tool: the _20260209 generation defaults
//     to code-execution callers, which Haiku 4.5 rejects with a hard 400, so the relay
//     fills in `allowed_callers: ['direct']` on a bare spec instead of forwarding it.
//
// Harness mirrors test/server/agentsStream.post.test.ts (this route's twin): Nitro
// auto-imports shimmed onto globalThis, `useRuntimeConfig` mocked at `#app/nuxt`, and
// the credit gate + Anthropic SDK replaced so nothing authenticates or leaves the box.
// The handler itself is always the real one — every assertion below drives the real
// `start()`/`cancel()` bodies through a real ReadableStream reader.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { COPILOT_MAX_TOKENS, DEFAULT_COPILOT_MODEL } from '~/copilot/copilotContract'
import { CODEGEN_TIMEOUT_MS } from '~~/server/utils/requestGuards'

// ---- Nuxt runtime-config mock ------------------------------------------------
const cfgState = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, unknown> }))
vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => cfgState.runtimeConfig }))

// ---- credit gate mock --------------------------------------------------------
// `cappedMaxTokens` is deliberately LOWER than COPILOT_MAX_TOKENS so the tests can
// tell "what the route asked for" apart from "what credits could pay for"; the
// request must carry the latter.
const CAPPED_MAX_TOKENS = 12_000

interface FinishArgs { usage: Record<string, number>; outChars?: number; label?: string }

const gateState = vi.hoisted(() => ({
  opened: [] as Record<string, unknown>[],
  /** The H3 event each open was made against — the gate reads the session off it. */
  events: [] as unknown[],
  finished: [] as { usage: Record<string, number>; outChars?: number; label?: string }[],
  /** When set, `openCreditGate` throws it (the 401/402/503 paths). */
  openError: null as unknown,
  /** When set, `finish()` waits on it — lets a test freeze the settle mid-stream. */
  finishBlocker: null as Promise<void> | null
}))

// `estimateTokens` is stubbed with the real module's arithmetic (CHARS_PER_TOKEN = 3.5,
// rounded up) — the house shape across every server-route suite; the real function's
// own edge cases are pinned in test/server/billingUtils.test.ts. What the assertions
// below own is which CHARS the route feeds it, not the divisor.
vi.mock('~~/server/utils/billing/credits', () => ({
  estimateTokens: (chars: number) => Math.ceil(Math.max(0, chars) / 3.5),
  openCreditGate: vi.fn(async (event: unknown, opts: Record<string, unknown>) => {
    if (gateState.openError) throw gateState.openError
    gateState.events.push(event)
    gateState.opened.push(opts)
    return {
      userId: 'user-1',
      holdId: 'hold-1',
      granted: 999_999,
      cappedMaxTokens: Math.min(opts.maxTokens as number, 12_000),
      finish: async (args: FinishArgs) => {
        gateState.finished.push(args)
        if (gateState.finishBlocker) await gateState.finishBlocker
      }
    }
  })
}))

// ---- Anthropic SDK mock ------------------------------------------------------
// `script` is replayed by the async iterator the route consumes. An entry that is a
// FUNCTION is a pause step: it receives the abort signal the route passed in, so a
// test can model an upstream call that is still in flight (and one that unwinds when
// the signal fires, exactly as the SDK does on a client disconnect).
type ScriptStep = (signal: AbortSignal | undefined) => Promise<void>

const sdkState = vi.hoisted(() => ({
  ctorArgs: undefined as Record<string, unknown> | undefined,
  streamArgs: undefined as Record<string, unknown> | undefined,
  streamOpts: undefined as { signal?: AbortSignal } | undefined,
  script: [] as unknown[],
  final: {} as Record<string, unknown>,
  /** When set, `finalMessage()` throws it (the post-iteration failure site). */
  finalError: null as unknown
}))

vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    messages = {
      stream: (args: Record<string, unknown>, opts?: { signal?: AbortSignal }) => {
        sdkState.streamArgs = args
        sdkState.streamOpts = opts
        return {
          async *[Symbol.asyncIterator]() {
            for (const step of sdkState.script) {
              if (typeof step === 'function') await (step as ScriptStep)(opts?.signal)
              else yield step
            }
          },
          finalMessage: async () => {
            if (sdkState.finalError) throw sdkState.finalError
            return sdkState.final
          }
        }
      }
    }

    constructor(args: Record<string, unknown>) {
      sdkState.ctorArgs = args
    }
  }
  return { default: FakeAnthropic }
})

// ---- Nitro auto-import shims -------------------------------------------------
let bodyToReturn: unknown
const setHeaderMock = vi.fn((_event: unknown, _name: string, _value: string) => {})

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.setHeader = setHeaderMock
})

type Handler = (event: unknown) => Promise<ReadableStream<Uint8Array>>
let handler: Handler

beforeAll(async () => {
  handler = (await import('~~/server/api/copilot/stream.post')).default as unknown as Handler
})

// ---- fixtures + stream plumbing ----------------------------------------------

/** One text delta the route counts toward `outChars`. */
const delta = (text: string) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })

const BLOCK_START = { type: 'content_block_start', index: 0, content_block: { type: 'text' } }

const fakeEvent = () => ({}) as unknown

/**
 * The request the route actually handed the SDK.
 *
 * Every `not.toHaveProperty(...)` below MUST go through this: `expect(undefined).not
 * .toHaveProperty('thinking')` passes, so asserting straight on `sdkState.streamArgs`
 * would keep passing for a route that never called the model at all.
 */
function sentArgs(): Record<string, unknown> {
  expect(sdkState.streamArgs, 'the route never called the model').toBeDefined()
  return sdkState.streamArgs!
}

const ZERO_USAGE = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }

async function chunksOf(stream: ReadableStream<Uint8Array>): Promise<string[]> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const out: string[] = []
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    if (value) out.push(decoder.decode(value))
  }
  return out
}

/** Every NDJSON frame the route emitted, plus the stream error if it errored. */
async function collect(stream: ReadableStream<Uint8Array>): Promise<{ frames: Record<string, unknown>[]; error: unknown }> {
  let error: unknown = null
  let raw: string[] = []
  try {
    raw = await chunksOf(stream)
  } catch (e) {
    error = e
  }
  const frames = raw
    .join('')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
  return { frames, error }
}

const framesOf = async (stream: ReadableStream<Uint8Array>) => (await collect(stream)).frames

/**
 * The route's terminal failure frame.
 *
 * A streaming route answers 200 the moment it opens its stream, so by the time an
 * upstream call fails its HTTP status is spent — erroring the stream reports nothing,
 * it just truncates the body, and a truncated NDJSON stream carries no `__final`,
 * which the browser adapter used to resolve as a perfectly successful EMPTY turn. So
 * the mapped failure travels IN BAND and the stream then closes normally;
 * `collect().error` survives only for the case where even the frame can't be written.
 */
const failureOf = (frames: Record<string, unknown>[]) =>
  frames.find((f) => f.type === '__error') ?? null

const PENDING = Symbol('pending')
/** True when `p` has not settled within a macrotask — used to prove ordering. */
async function isPending(p: Promise<unknown>): Promise<boolean> {
  const winner = await Promise.race([p, new Promise((resolve) => { setTimeout(() => resolve(PENDING), 5) })])
  return winner === PENDING
}

/** Let the aborted upstream iteration unwind through the handler's catch/finally. */
const flush = () => new Promise((resolve) => { setTimeout(resolve, 0) })

/** A turn parked mid-flight that unwinds the way the SDK does when its signal fires. */
const parkUntilAborted: ScriptStep = (signal) => new Promise<void>((_resolve, reject) => {
  signal?.addEventListener('abort', () => {
    reject(Object.assign(new Error('Request was aborted.'), { name: 'AbortError' }))
  })
})

beforeEach(() => {
  cfgState.runtimeConfig = { anthropicApiKey: 'sk-operator-key' }
  bodyToReturn = { model: 'claude-opus-4-8', messages: [{ role: 'user', content: 'what is the BTC price?' }] }
  gateState.opened = []
  gateState.events = []
  gateState.finished = []
  gateState.openError = null
  gateState.finishBlocker = null
  sdkState.ctorArgs = undefined
  sdkState.streamArgs = undefined
  sdkState.streamOpts = undefined
  sdkState.script = [BLOCK_START, delta('hi')]
  sdkState.final = {
    content: [{ type: 'text', text: 'hi' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 1200, output_tokens: 640, cache_read_input_tokens: 30, cache_creation_input_tokens: 8 }
  }
  sdkState.finalError = null
  setHeaderMock.mockClear()
  delete process.env.ANTHROPIC_API_KEY
  delete process.env.NUXT_ANTHROPIC_API_KEY
})

// ─────────────────────────────── the operator key ───────────────────────────────

describe('POST /api/copilot/stream — the operator key', () => {
  it('rejects with 500 when no key is configured, without reserving credits or building a client', async () => {
    cfgState.runtimeConfig = {}
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 500 })
    expect(gateState.opened).toHaveLength(0)
    expect(sdkState.ctorArgs).toBeUndefined()
    expect(sdkState.streamArgs).toBeUndefined()
    // A thrown 500 is a JSON envelope; the NDJSON content-type must not be on it.
    expect(setHeaderMock).not.toHaveBeenCalled()
  })

  it('prefers the runtimeConfig key over every env source', async () => {
    // Ordering matters in production: the operator rotates the key through
    // runtimeConfig/NUXT_*, and a stale ANTHROPIC_API_KEY left in the environment
    // must never win over it.
    process.env.NUXT_ANTHROPIC_API_KEY = 'sk-process-nuxt'
    process.env.ANTHROPIC_API_KEY = 'sk-process-legacy'
    const event = { context: { cloudflare: { env: { NUXT_ANTHROPIC_API_KEY: 'sk-worker-binding' } } } }
    await framesOf(await handler(event as unknown))
    expect(sdkState.ctorArgs).toMatchObject({ apiKey: 'sk-operator-key' })
  })

  it('reads NUXT_ANTHROPIC_API_KEY off the Cloudflare env binding when runtimeConfig has none', async () => {
    // On the Workers preset the dashboard secrets arrive request-scoped and are NOT
    // mirrored onto process.env — a bare process.env read there is empty. The binding
    // also outranks anything left in process.env.
    cfgState.runtimeConfig = {}
    process.env.ANTHROPIC_API_KEY = 'sk-process-legacy'
    const event = { context: { cloudflare: { env: { NUXT_ANTHROPIC_API_KEY: 'sk-worker-binding' } } } }
    await framesOf(await handler(event as unknown))
    expect(sdkState.ctorArgs).toMatchObject({ apiKey: 'sk-worker-binding' })
  })

  it('falls back to ANTHROPIC_API_KEY in process.env last — behind NUXT_ANTHROPIC_API_KEY', async () => {
    cfgState.runtimeConfig = {}
    process.env.ANTHROPIC_API_KEY = 'sk-process-env'
    await framesOf(await handler(fakeEvent()))
    expect(sdkState.ctorArgs).toMatchObject({ apiKey: 'sk-process-env' })

    // With both present the NUXT_-prefixed one wins (readEventEnv's process.env leg),
    // so "last" is really last rather than merely "the only one set".
    process.env.NUXT_ANTHROPIC_API_KEY = 'sk-process-nuxt'
    await framesOf(await handler(fakeEvent()))
    expect(sdkState.ctorArgs).toMatchObject({ apiKey: 'sk-process-nuxt' })
  })

  it('never echoes the operator key back to the browser', async () => {
    // The whole point of the route: the browser spends this key WITHOUT holding it.
    // A frame, a header or an error string carrying it would hand every signed-in
    // user unmetered access to the operator's Anthropic account.
    sdkState.script = [BLOCK_START, delta('hi'), { type: 'message_stop', key: 'not-the-secret' }]
    const raw = (await chunksOf(await handler(fakeEvent()))).join('')

    expect(sdkState.ctorArgs).toMatchObject({ apiKey: 'sk-operator-key' }) // it really was used
    expect(raw).not.toContain('sk-operator-key')
    expect(JSON.stringify(setHeaderMock.mock.calls)).not.toContain('sk-operator-key')
  })
})

// ─────────────────────────────── auth + the hold ───────────────────────────────

describe('POST /api/copilot/stream — auth and the credit hold', () => {
  it('rejects with 400 when the body carries no usable messages', async () => {
    for (const body of [{}, { messages: [] }, { messages: 'hello' }, { model: 'claude-opus-4-8' }]) {
      bodyToReturn = body
      await expect(handler(fakeEvent()), JSON.stringify(body)).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'Missing messages'
      })
    }
    // Nothing was reserved and the operator's key was never spent.
    expect(gateState.opened).toHaveLength(0)
    expect(sdkState.streamArgs).toBeUndefined()
  })

  it('refuses an anonymous caller — the gate is the auth wall, and it runs BEFORE the model', async () => {
    // Auth for this route lives inside openCreditGate (serverSupabaseUser → 401).
    // What the ROUTE owes is ordering: the rejection must escape before a single
    // token of the operator's key is spent.
    gateState.openError = createError({ statusCode: 401, statusMessage: 'Sign in to use platform AI' })
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 401 })
    expect(sdkState.streamArgs).toBeUndefined()
    expect(gateState.finished).toHaveLength(0)
    // Same envelope rule as the 402: a JSON error must not be labelled NDJSON.
    expect(setHeaderMock).not.toHaveBeenCalled()
  })

  it('opens the gate against THIS request event — the session it authenticates comes from there', async () => {
    // openCreditGate calls serverSupabaseUser(event); handed a synthetic object
    // instead of the live event it would either 401 every caller or, worse, bill a
    // turn to whatever identity that object carried. Identity, not shape.
    const event = fakeEvent()
    await framesOf(await handler(event))
    expect(gateState.events).toHaveLength(1)
    expect(gateState.events[0]).toBe(event)
  })

  it('lets a 402 through with its balance intact, and never stamps NDJSON on the error envelope', async () => {
    // The browser adapter turns this into InsufficientCreditsError and shows the
    // balance; if the streaming content-type had already been set, the JSON error
    // body would be served as application/x-ndjson.
    gateState.openError = createError({
      statusCode: 402,
      statusMessage: 'insufficient_credits',
      data: { error: 'insufficient_credits', balance: 7 }
    })
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 402,
      data: { balance: 7 }
    })
    expect(setHeaderMock).not.toHaveBeenCalled()
  })

  it('reserves one turn sized from the payload and caps the reply to what the hold granted', async () => {
    const messages = [{ role: 'user', content: 'summarise my positions' }]
    const system = 'You are Copilot.'
    bodyToReturn = { model: 'claude-opus-4-8', messages, system }

    await framesOf(await handler(fakeEvent()))

    const expectedChars = JSON.stringify(messages).length + JSON.stringify(system).length
    expect(gateState.opened).toHaveLength(1)
    expect(gateState.opened[0]).toEqual({
      model: 'claude-opus-4-8',
      maxTokens: COPILOT_MAX_TOKENS,
      inputCap: Math.ceil(expectedChars / 3.5),
      // One POST = one assistant turn; the browser drives further rounds itself.
      rounds: 1,
      kind: 'copilot',
      route: '/api/copilot/stream',
      // No thinking requested by this body → only the bare answer floor applies.
      minOutputTokens: 256
    })

    // The request carries the AFFORDABLE cap, not the raw ask — a nearly-empty
    // balance must shorten the turn rather than overspend the hold.
    expect(COPILOT_MAX_TOKENS).toBeGreaterThan(CAPPED_MAX_TOKENS)
    expect(sentArgs().max_tokens).toBe(CAPPED_MAX_TOKENS)
  })

  it('counts the system prompt toward the input reserve even when messages are tiny', async () => {
    bodyToReturn = { messages: [{ role: 'user', content: 'hi' }], system: 'S'.repeat(7000) }
    await framesOf(await handler(fakeEvent()))
    expect(gateState.opened[0]!.inputCap as number).toBeGreaterThan(2000)
  })
})

// ───────────────────────────── the relayed request ─────────────────────────────

describe('POST /api/copilot/stream — the request it builds', () => {
  it('honours a model from the allow-list', async () => {
    for (const model of ['claude-opus-4-8', 'claude-sonnet-5', 'claude-haiku-4-5', 'claude-fable-5']) {
      bodyToReturn = { model, messages: [{ role: 'user', content: 'x' }] }
      await framesOf(await handler(fakeEvent()))
      expect(sentArgs().model, model).toBe(model)
    }
  })

  it('replaces anything outside the allow-list with the default', async () => {
    // Including non-strings: the guard is `body.model && isCopilotModel(body.model)`,
    // so a body sending a number/object/array must fall through to the default rather
    // than reach the API as a coerced id.
    for (const model of ['gpt-5', 'claude-opus-4-8-20990101', '', undefined, null, 0, 42, ['claude-sonnet-5'], { id: 'claude-sonnet-5' }, 'CLAUDE-OPUS-4-8']) {
      bodyToReturn = { model, messages: [{ role: 'user', content: 'x' }] }
      await framesOf(await handler(fakeEvent()))
      expect(sentArgs().model, JSON.stringify(model)).toBe(DEFAULT_COPILOT_MODEL)
      // The hold is opened against the model actually used, so pricing matches.
      expect(gateState.opened.at(-1)?.model).toBe(DEFAULT_COPILOT_MODEL)
    }
  })

  it('relays an ALLOW-LIST of fields — a hostile body cannot inject Messages params', async () => {
    // The route builds the upstream request field by field rather than spreading the
    // body. That is the difference between a relay and an open proxy on the
    // operator's key: `max_tokens` would defeat the credit cap outright, `metadata`
    // would misattribute the spend, and `betas`/`service_tier` would silently change
    // what the operator is billed. Pin the KEY SET, not just the absentees.
    bodyToReturn = {
      model: 'claude-sonnet-5',
      messages: [{ role: 'user', content: 'x' }],
      max_tokens: 900_000,
      temperature: 1,
      top_p: 0.1,
      top_k: 5,
      stop_sequences: ['\n'],
      metadata: { user_id: 'somebody-else' },
      service_tier: 'priority',
      betas: ['context-1m-2025-08-07'],
      stream: false,
      apiKey: 'sk-attacker'
    }
    await framesOf(await handler(fakeEvent()))

    expect(Object.keys(sentArgs()).sort()).toEqual(['max_tokens', 'messages', 'model'])
    expect(sentArgs().max_tokens).toBe(CAPPED_MAX_TOKENS)
  })

  it('sends every field the client legitimately supplied, and nothing more', async () => {
    // The other end of the same pin: with all four optional knobs present the key set
    // grows by exactly those four, so a dropped `tools` or `system` is caught too.
    bodyToReturn = {
      model: 'claude-sonnet-5',
      messages: [{ role: 'user', content: 'x' }],
      system: 'You are Copilot.',
      tools: [{ name: 't', description: 'd', input_schema: { type: 'object' } }],
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: 'high' }
    }
    await framesOf(await handler(fakeEvent()))
    expect(Object.keys(sentArgs()).sort()).toEqual(
      ['max_tokens', 'messages', 'model', 'output_config', 'system', 'thinking', 'tools']
    )
  })

  it('relays adaptive thinking + effort to a model of that generation', async () => {
    bodyToReturn = {
      model: 'claude-sonnet-5',
      messages: [{ role: 'user', content: 'think hard' }],
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: 'high' }
    }
    await framesOf(await handler(fakeEvent()))
    expect(sentArgs().thinking).toEqual({ type: 'adaptive', display: 'summarized' })
    expect(sentArgs().output_config).toEqual({ effort: 'high' })
  })

  it('strips adaptive thinking AND effort for Haiku 4.5, which rejects both with a hard 400', async () => {
    // A stale client bundle still sending the newer knobs must get a working (if
    // unthinking) turn, not a failed one.
    bodyToReturn = {
      model: 'claude-haiku-4-5',
      messages: [{ role: 'user', content: 'quick one' }],
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: 'medium' }
    }
    await framesOf(await handler(fakeEvent()))
    expect(sentArgs()).not.toHaveProperty('thinking')
    expect(sentArgs()).not.toHaveProperty('output_config')
    // …and the turn still went out, capped, rather than being quietly dropped.
    expect(sentArgs()).toMatchObject({ model: 'claude-haiku-4-5', max_tokens: CAPPED_MAX_TOKENS })
  })

  it('keeps the legacy fixed budget for Haiku 4.5 — only `effort` is unsupported there', async () => {
    bodyToReturn = {
      model: 'claude-haiku-4-5',
      messages: [{ role: 'user', content: 'quick one' }],
      thinking: { type: 'enabled', budget_tokens: 4000 },
      output_config: { effort: 'medium' }
    }
    await framesOf(await handler(fakeEvent()))
    expect(sentArgs().thinking).toEqual({ type: 'enabled', budget_tokens: 4000 })
    expect(sentArgs()).not.toHaveProperty('output_config')
  })

  it('omits both knobs entirely when the body sends neither', async () => {
    await framesOf(await handler(fakeEvent()))
    expect(sentArgs()).not.toHaveProperty('thinking')
    expect(sentArgs()).not.toHaveProperty('output_config')
  })

  it('never relays `temperature` — the allowed models reject a non-default one', async () => {
    bodyToReturn = { messages: [{ role: 'user', content: 'x' }], temperature: 0.7 }
    await framesOf(await handler(fakeEvent()))
    expect(sentArgs()).not.toHaveProperty('temperature')
  })

  it('passes the system prompt and client tool defs through untouched', async () => {
    const system = [{ type: 'text', text: 'You are Copilot.', cache_control: { type: 'ephemeral' } }]
    const tools = [
      { name: 'list_connections', description: 'd', input_schema: { type: 'object', properties: {} } },
      { type: 'web_search_20260209', name: 'web_search', max_uses: 5, allowed_callers: ['direct'] }
    ]
    bodyToReturn = { messages: [{ role: 'user', content: 'x' }], system, tools }
    await framesOf(await handler(fakeEvent()))
    expect(sentArgs().system).toEqual(system)
    expect(sentArgs().tools).toEqual(tools)
  })

  it('fills in `allowed_callers: [direct]` on a bare web_search spec — a stale bundle must not 400 Haiku', async () => {
    // The _20260209 generation defaults to code-execution callers; Haiku 4.5 rejects
    // that for the WHOLE request. The deployed client sends ['direct'], but a tab
    // opened before that deploy still sends the bare spec — the relay repairs it.
    const clientDef = { name: 'list_connections', description: 'd', input_schema: { type: 'object', properties: {} } }
    bodyToReturn = {
      model: 'claude-haiku-4-5',
      messages: [{ role: 'user', content: 'x' }],
      tools: [clientDef, { type: 'web_search_20260209', name: 'web_search', max_uses: 5 }]
    }
    await framesOf(await handler(fakeEvent()))
    expect(sentArgs().tools).toEqual([
      clientDef,
      { type: 'web_search_20260209', name: 'web_search', max_uses: 5, allowed_callers: ['direct'] }
    ])
  })

  it('omits `system` when it is null and `tools` when the array is empty or not an array', async () => {
    for (const body of [
      { messages: [{ role: 'user', content: 'x' }], system: null, tools: [] },
      { messages: [{ role: 'user', content: 'x' }], system: null, tools: 'web_search' }
    ]) {
      bodyToReturn = body
      await framesOf(await handler(fakeEvent()))
      expect(sentArgs(), JSON.stringify(body)).not.toHaveProperty('system')
      expect(sentArgs(), JSON.stringify(body)).not.toHaveProperty('tools')
    }
  })

  it('keeps an EMPTY-STRING system prompt, which is not the same as no system prompt', async () => {
    // The guard is `!= null`, so '' is relayed — dropping it would silently change
    // the prompt the model sees on a client that sends one.
    bodyToReturn = { messages: [{ role: 'user', content: 'x' }], system: '' }
    await framesOf(await handler(fakeEvent()))
    expect(sentArgs()).toHaveProperty('system', '')
  })

  it('forwards the message history verbatim, including a tool_result round', async () => {
    // Each loop round is a fresh POST carrying the GROWN history; the route owns no
    // loop state, so anything it drops here is lost to the model.
    const messages = [
      { role: 'user', content: 'chart BTC' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'create_widget', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] }
    ]
    bodyToReturn = { messages }
    await framesOf(await handler(fakeEvent()))
    expect(sentArgs().messages).toEqual(messages)
  })

  it('hands the abort signal to the SDK so an abandoned turn can be cut off', async () => {
    await framesOf(await handler(fakeEvent()))
    expect(sdkState.streamOpts?.signal).toBeInstanceOf(AbortSignal)
  })
})

// ──────────────────────────────── the NDJSON wire ────────────────────────────────

describe('POST /api/copilot/stream — the frames it emits', () => {
  it('announces itself as unbuffered NDJSON', async () => {
    await framesOf(await handler(fakeEvent()))
    const headers = setHeaderMock.mock.calls.map((c) => [c[1], c[2]])
    expect(headers).toContainEqual(['content-type', 'application/x-ndjson; charset=utf-8'])
    // no-transform keeps a proxy from buffering/gzipping the turn into one blob.
    expect(headers).toContainEqual(['cache-control', 'no-cache, no-transform'])
  })

  it('forwards every raw event verbatim, then one __final frame', async () => {
    sdkState.script = [
      BLOCK_START,
      delta('Hel'),
      delta('lo'),
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 640 } }
    ]
    const frames = await framesOf(await handler(fakeEvent()))

    expect(frames.slice(0, -1)).toEqual(sdkState.script)

    const final = frames.at(-1)!
    expect(final.type).toBe('__final')
    // Exactly the three fields the client adapter resolves finalMessage() from —
    // pinned as a set so an accidental extra (or a dropped stop_reason) is caught.
    expect(Object.keys(final.message as object).sort()).toEqual(['content', 'stop_reason', 'usage'])
    expect(final.message).toEqual({
      content: [{ type: 'text', text: 'hi' }],
      stop_reason: 'end_turn',
      // snake_case, exactly as Anthropic sent it — the client reads it as an SDK message.
      usage: { input_tokens: 1200, output_tokens: 640, cache_read_input_tokens: 30, cache_creation_input_tokens: 8 }
    })
  })

  it('writes exactly one newline-terminated JSON object per chunk', async () => {
    sdkState.script = [BLOCK_START, delta('a'), delta('b')]
    const raw = await chunksOf(await handler(fakeEvent()))
    expect(raw).toHaveLength(4) // 3 events + __final
    for (const chunk of raw) {
      expect(chunk.endsWith('\n')).toBe(true)
      expect(chunk.slice(0, -1)).not.toContain('\n')
      expect(() => JSON.parse(chunk) as unknown).not.toThrow()
    }
  })

  it('keeps a newline INSIDE a text delta escaped, so one frame never becomes two', async () => {
    // Markdown answers are full of newlines. If one reached the wire raw, the
    // client's line splitter would parse half a frame and throw.
    sdkState.script = [delta('line one\nline two\n\n- bullet')]
    const frames = await framesOf(await handler(fakeEvent()))
    expect(frames).toHaveLength(2)
    expect((frames[0]!.delta as { text: string }).text).toBe('line one\nline two\n\n- bullet')
  })

  it('emits only the __final frame when the model returns no events at all', async () => {
    sdkState.script = []
    const frames = await framesOf(await handler(fakeEvent()))
    expect(frames).toHaveLength(1)
    expect(frames[0]!.type).toBe('__final')
  })
})

// ───────────────────────────── settling the hold ─────────────────────────────

describe('POST /api/copilot/stream — settling the hold', () => {
  it('settles the real usage, in camelCase, with the streamed chars and a ledger label', async () => {
    bodyToReturn = { messages: [{ role: 'user', content: 'what is the BTC price?' }] }
    sdkState.script = [BLOCK_START, delta('12345'), delta('678')]
    await framesOf(await handler(fakeEvent()))

    expect(gateState.finished).toHaveLength(1)
    expect(gateState.finished[0]).toEqual({
      usage: { inputTokens: 1200, outputTokens: 640, cacheReadTokens: 30, cacheWriteTokens: 8 },
      outChars: 8,
      label: 'what is the BTC price?'
    })
  })

  it('settles BEFORE the __final frame reaches the client', async () => {
    // Ordering, not decoration: on Workers, async work started after the response
    // closes is dropped — a settle behind close() would leak the hold in production
    // and never in dev.
    let release = () => {}
    gateState.finishBlocker = new Promise<void>((resolve) => { release = () => { resolve() } })
    sdkState.script = [BLOCK_START, delta('hi')]

    const reader = (await handler(fakeEvent())).getReader()
    expect((JSON.parse(new TextDecoder().decode((await reader.read()).value!)) as { type: string }).type)
      .toBe('content_block_start')
    await reader.read() // the delta

    const pendingFinal = reader.read()
    expect(await isPending(pendingFinal)).toBe(true)
    expect(gateState.finished).toHaveLength(1) // settle already in flight

    release()
    const framed = JSON.parse(new TextDecoder().decode((await pendingFinal).value!)) as { type: string }
    expect(framed.type).toBe('__final')
    expect((await reader.read()).done).toBe(true)
  })

  it('still charges the streamed-char floor when the final message reports no usage', async () => {
    // A fake/partial message yields no usage object; the gate must get zero tokens
    // AND the char count, or a served turn is billed as nothing.
    sdkState.final = { content: [], stop_reason: 'end_turn' }
    sdkState.script = [delta('abcd')]
    await framesOf(await handler(fakeEvent()))
    expect(gateState.finished[0]).toMatchObject({
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      outChars: 4
    })
  })

  it('counts only text deltas toward outChars, not thinking or tool-input deltas', async () => {
    sdkState.script = [
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'a long private thought' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"symbol":"BTC"}' } },
      delta('ok')
    ]
    await framesOf(await handler(fakeEvent()))
    expect(gateState.finished[0]!.outChars).toBe(2)
  })
})

// ─────────────────────────────── the ledger label ───────────────────────────────

describe('POST /api/copilot/stream — the ledger label', () => {
  const labelFor = async (messages: unknown[]): Promise<string | undefined> => {
    // Reset per call: several cases below label more than one history, and reading a
    // stale finished[0] would make the second assertion pass on the first's result.
    gateState.finished = []
    bodyToReturn = { messages }
    await framesOf(await handler(fakeEvent()))
    expect(gateState.finished).toHaveLength(1)
    return gateState.finished[0]?.label
  }

  it('takes the LAST user turn, looking past the assistant tail', async () => {
    expect(await labelFor([
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: 'an answer' },
      { role: 'user', content: 'second question' },
      { role: 'assistant', content: 'another answer' }
    ])).toBe('second question')
  })

  it('reads the text block out of a structured user turn', async () => {
    expect(await labelFor([
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'rows' }, { type: 'text', text: 'and now chart it' }] }
    ])).toBe('and now chart it')
  })

  it('falls back to "Copilot" when the last user turn carries no text', async () => {
    expect(await labelFor([
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'rows' }] }
    ])).toBe('Copilot')
    expect(await labelFor([{ role: 'assistant', content: 'orphaned turn' }])).toBe('Copilot')
    // Neither a string nor an array — a shape the ledger must not crash on.
    expect(await labelFor([{ role: 'user', content: { text: 'nested' } }])).toBe('Copilot')
    expect(await labelFor([{ role: 'user' }])).toBe('Copilot')
    expect(await labelFor([null])).toBe('Copilot')
  })

  it('stops at the last user turn instead of walking back to an older question', async () => {
    // The tool_result rounds of one Copilot answer are separate POSTs, and each is
    // billed separately. The scan `break`s at the newest user turn: a round whose
    // user turn is a bare tool_result is labelled "Copilot", NOT re-labelled with
    // the original question (which would read as the same turn billed twice).
    expect(await labelFor([
      { role: 'user', content: 'chart BTC for me' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'create_widget', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] }
    ])).toBe('Copilot')
  })

  it('truncates a wall of text to 200 chars so one row cannot bloat the ledger', async () => {
    expect(await labelFor([{ role: 'user', content: 'x'.repeat(5000) }])).toHaveLength(200)
    // The structured path has its own slice — it has to cap too.
    expect(await labelFor([{ role: 'user', content: [{ type: 'text', text: 'y'.repeat(5000) }] }])).toHaveLength(200)
  })
})

// ───────────────────────────── upstream failures ─────────────────────────────

describe('POST /api/copilot/stream — upstream failures', () => {
  it('refunds the hold and reports an operator outage as 503, never as the user being broke', async () => {
    // Anthropic's own wording for an out-of-funds OPERATOR account is "your credit
    // balance is too low" — relayed verbatim it reads as the USER's Nexow credits.
    const boom = Object.assign(new Error('Your credit balance is too low to access the Anthropic API'), { status: 400 })
    sdkState.script = [delta('partial'), () => Promise.reject(boom)]
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { frames } = await collect(await handler(fakeEvent()))
    spy.mockRestore()

    expect(failureOf(frames)).toMatchObject({ status: 503, code: 'ai_provider_unavailable' })
    expect(JSON.stringify(failureOf(frames))).not.toMatch(/credit balance/i)
    expect(frames.some((f) => f.type === '__final')).toBe(false)

    // Settled once, with zero tokens: the hold is released in full. `outChars` still
    // carries what was actually served, so the gate can charge the floor instead.
    expect(gateState.finished).toHaveLength(1)
    expect(gateState.finished[0]).toEqual({
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      outChars: 7,
      label: 'what is the BTC price?'
    })
  })

  it('swallows a key rejection whole — the provider quotes the key back, the browser must not see it', async () => {
    // Anthropic's 401/403 body echoes the offending `x-api-key`. Relayed verbatim
    // that is the operator's key, printed into a browser console, for any signed-in
    // user to read. It must be replaced by the opaque outage status.
    const err = Object.assign(new Error('invalid x-api-key: sk-operator-key'), { status: 401 })
    sdkState.script = [delta('partial'), () => Promise.reject(err)]
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { frames } = await collect(await handler(fakeEvent()))
    // Read the calls BEFORE restoring — mockRestore() also resets the call log.
    const logged = spy.mock.calls.map((c) => String(c[0])).join(' ')
    spy.mockRestore()

    expect(failureOf(frames)).toMatchObject({ status: 503, code: 'ai_provider_unavailable' })
    const surfaced = JSON.stringify(frames)
    expect(surfaced).not.toContain('sk-operator-key')
    expect(surfaced).not.toContain('x-api-key')
    // The operator IS told, on the server, where they can act on it.
    expect(logged).toMatch(/api key/i)
    // Nothing billed for a turn the key could not buy.
    expect(gateState.finished).toHaveLength(1)
    expect(gateState.finished[0]!.usage).toEqual(ZERO_USAGE)
  })

  it('maps a provider 5xx to 503 and a 429 to a rate-limit status', async () => {
    for (const [status, expected] of [[503, 503], [529, 503], [429, 429]] as const) {
      gateState.finished = []
      sdkState.script = [() => Promise.reject(Object.assign(new Error('upstream'), { status }))]
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { frames } = await collect(await handler(fakeEvent()))
      spy.mockRestore()
      expect(failureOf(frames), String(status)).toMatchObject({ status: expected })
      expect(gateState.finished, String(status)).toHaveLength(1)
    }
  })

  it('keeps the provider message for a request WE built wrong', async () => {
    // A non-billing 400 is our bug (a rejected knob, a malformed block) and the
    // detail is what makes it fixable, so it must survive to the client.
    sdkState.finalError = Object.assign(new Error('messages.0.content: unexpected field'), { status: 400 })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { frames } = await collect(await handler(fakeEvent()))
    spy.mockRestore()
    expect(failureOf(frames)).toMatchObject({ status: 400, message: 'messages.0.content: unexpected field' })
    expect(gateState.finished).toHaveLength(1)
  })

  it('settles once when finalMessage() fails after the events already streamed', async () => {
    sdkState.script = [BLOCK_START, delta('half an answer')]
    sdkState.finalError = new Error('socket hang up')
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { frames } = await collect(await handler(fakeEvent()))
    spy.mockRestore()
    expect(failureOf(frames)).toMatchObject({ message: 'socket hang up' })
    expect(gateState.finished).toHaveLength(1)
    expect(gateState.finished[0]!.outChars).toBe(14)
  })

  it('cuts off a turn that outruns the overall timeout, and settles what it served', async () => {
    // A wedged upstream call would otherwise stream the operator's key indefinitely
    // with a hold pinned open behind it.
    vi.useFakeTimers()
    try {
      sdkState.script = [delta('half'), parkUntilAborted]
      const collecting = collect(await handler(fakeEvent()))
      // One tick short of the deadline the turn is still alive — otherwise this test
      // would pass against a route that aborted immediately.
      await vi.advanceTimersByTimeAsync(CODEGEN_TIMEOUT_MS - 1)
      expect(sdkState.streamOpts?.signal?.aborted).toBe(false)
      expect(gateState.finished).toHaveLength(0)

      await vi.advanceTimersByTimeAsync(1)
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { frames } = await collecting
      spy.mockRestore()

      expect(sdkState.streamOpts?.signal?.aborted).toBe(true)
      // NOT a client cancel, so the consumer is told rather than silently closed on.
      expect(failureOf(frames)).toMatchObject({ message: 'Request was aborted.' })
      // A cut-off turn must not look like a completed one to the client adapter.
      expect(frames.some((f) => f.type === '__final')).toBe(false)
      expect(gateState.finished).toHaveLength(1)
      expect(gateState.finished[0]!.outChars).toBe(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears the deadline once the turn completes, so a finished stream is never aborted later', async () => {
    // The timeout is armed before the call and disarmed in `finally`. Leaked, it
    // fires minutes later against a controller that is already closed — harmless in
    // dev, a stray abort against a REUSED signal (and a Workers timer kept alive
    // past the response) in production.
    vi.useFakeTimers()
    try {
      const frames = await framesOf(await handler(fakeEvent()))
      expect(frames.at(-1)!.type).toBe('__final')

      await vi.advanceTimersByTimeAsync(CODEGEN_TIMEOUT_MS * 2)
      expect(sdkState.streamOpts?.signal?.aborted).toBe(false)
      expect(gateState.finished).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

// ──────────────────────────── the client disconnect ────────────────────────────

describe('POST /api/copilot/stream — client disconnect', () => {
  it('aborts the upstream call and settles the hold exactly once', async () => {
    sdkState.script = [BLOCK_START, delta('half'), parkUntilAborted]
    const event = { waitUntil: vi.fn((_p: Promise<unknown>) => {}) }

    const reader = (await handler(event as unknown)).getReader()
    await reader.read() // content_block_start
    await reader.read() // the delta

    await reader.cancel() // the browser closed the tab / hit stop
    await flush()

    // The operator's key stops burning...
    expect(sdkState.streamOpts?.signal?.aborted).toBe(true)
    // ...and the hold is settled — ONCE. Zero settles freezes the user's balance
    // until the reconcile sweep; two would double-charge a cancelled turn.
    expect(gateState.finished).toHaveLength(1)
    expect(gateState.finished[0]).toMatchObject({ outChars: 4, label: 'what is the BTC price?' })
    // On Workers the settle must be handed to the runtime, or it is dropped the
    // moment the response is torn down.
    expect(event.waitUntil).toHaveBeenCalledTimes(1)
    expect(event.waitUntil.mock.calls[0]![0]).toBeInstanceOf(Promise)
  })

  it('hands waitUntil the SETTLE ITSELF, not an already-resolved placeholder', async () => {
    // `waitUntil(Promise.resolve())` would satisfy the assertion in the test above
    // while the real ledger write still died with the response. Pin that the promise
    // the runtime is asked to keep alive is the one that is still in flight.
    let release = () => {}
    gateState.finishBlocker = new Promise<void>((resolve) => { release = () => { resolve() } })
    sdkState.script = [delta('half'), parkUntilAborted]
    const event = { waitUntil: vi.fn((_p: Promise<unknown>) => {}) }

    const reader = (await handler(event as unknown)).getReader()
    await reader.read()
    await reader.cancel()

    const kept = event.waitUntil.mock.calls[0]![0]
    expect(await isPending(kept)).toBe(true) // the settle has NOT finished yet
    release()
    await expect(kept).resolves.toBeUndefined()
    expect(gateState.finished).toHaveLength(1)
  })

  it('settles a turn the browser abandoned before reading a single byte', async () => {
    // Tab closed while the response was still being negotiated: nothing was served,
    // so the hold must be released in full rather than left pinned.
    sdkState.script = [parkUntilAborted]
    const stream = await handler(fakeEvent())
    await stream.cancel()
    await flush()

    expect(sdkState.streamOpts?.signal?.aborted).toBe(true)
    expect(gateState.finished).toEqual([
      { usage: ZERO_USAGE, outChars: 0, label: 'what is the BTC price?' }
    ])
  })

  it('does not surface a stream error for a cancel the client asked for', async () => {
    sdkState.script = [delta('half'), parkUntilAborted]
    const reader = (await handler(fakeEvent())).getReader()
    await reader.read()
    await expect(reader.cancel()).resolves.toBeUndefined()
    await flush()
    // The abort unwound through the catch and was swallowed (cancelled === true);
    // calling controller.error() on a cancelled stream would be the bug here.
    expect(gateState.finished).toHaveLength(1)
  })

  it('still settles on a runtime with no waitUntil (node / dev server)', async () => {
    sdkState.script = [delta('half'), parkUntilAborted]
    const reader = (await handler(fakeEvent())).getReader()
    await reader.read()
    await reader.cancel()
    await flush()
    expect(gateState.finished).toHaveLength(1)
  })

  it('does not re-settle when the consumer cancels a stream that already finished', async () => {
    // Reading to completion settles; a late cancel() from the client must not add a
    // second ledger write. (The real gate is idempotent — this pins that the route
    // does not depend on that for the ordinary success path.)
    const event = { waitUntil: vi.fn((_p: Promise<unknown>) => {}) }
    const stream = await handler(event as unknown)
    const reader = stream.getReader()
    for (;;) {
      const { done } = await reader.read()
      if (done) break
    }
    await reader.cancel()
    await flush()
    // No second settle was even scheduled: cancel() never runs on a closed stream.
    expect(event.waitUntil).not.toHaveBeenCalled()
    expect(gateState.finished).toHaveLength(1)
  })

  it('DOES settle twice when the disconnect lands INSIDE the settle — the gate absorbs it', async () => {
    // The one window the route cannot close by itself: the success path is awaiting
    // gate.finish() when the browser gives up, and cancel() fires its own settle
    // immediately. Exactly-once here is the GATE's guarantee ("terminal, once-only" —
    // server/utils/billing/credits.ts), not the route's; both calls carry the same
    // real usage, so an idempotent ledger still records one row.
    //
    // Pinned deliberately as the counter-example to "settled exactly once on
    // disconnect". If the route ever grows a `settled` flag, this is the test that
    // should be rewritten to demand ONE.
    let release = () => {}
    gateState.finishBlocker = new Promise<void>((resolve) => { release = () => { resolve() } })
    sdkState.script = [BLOCK_START, delta('hi')]

    const reader = (await handler(fakeEvent())).getReader()
    await reader.read() // content_block_start
    await reader.read() // the delta
    await flush() // …the iterator drains and start() parks on gate.finish
    expect(gateState.finished).toHaveLength(1)

    await reader.cancel() // …and the tab closes mid-settle
    release()
    await flush()

    expect(gateState.finished).toHaveLength(2)
    // Identical numbers both times — a non-idempotent ledger would double-bill the
    // same turn, never over-bill it.
    expect(gateState.finished[1]).toEqual(gateState.finished[0])
    expect(gateState.finished[0]!.outChars).toBe(2)
  })
})
