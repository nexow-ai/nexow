// @vitest-environment node
//
// Two proxies that exist for one reason each — to keep something the browser must
// never hold on the server — and that fail silently when they regress.
//
// `POST /api/links/generate` spends the OPERATOR's Anthropic key on behalf of a
// signed-in user. Everything that stops that from becoming an open tap is in this
// route rather than in the model call: openCreditGate is BOTH the authorization
// check (it 401s a signed-out caller) and the meter, so the event handed to it is
// load-bearing; the per-field caps run BEFORE a credit is reserved (so a 200k-
// character paste is refused for free); the reservation is opened before the key is
// spent and its `cappedMaxTokens` — not the route's own 64k ceiling — is what
// `max_tokens` is set to; and every terminal path settles: success settles the real
// usage, a mid-stream upstream failure settles the partial spend from the streamed
// characters, a consumer that disconnects mid-generation settles the characters it
// already got, and one that disconnects having generated nothing settles zero,
// which is the ledger's full-refund signal. Miss any one of those and the meter
// simply stops matching the bill — no test fails, no error is logged, and the
// discrepancy shows up as money. The key itself is asserted absent from every
// caller-facing surface: body, trailer, headers, the upstream payload and the
// ledger row.
//
// `POST /api/marketplace/rpc` is a Solana JSON-RPC proxy whose entire justification
// is that the deployment's paid RPC endpoint (typically with the API key IN the
// URL) must never ship to a client. It USED to be deliberately unauthenticated, on
// the reasoning that checkout runs before an account exists; that stopped being true
// once the only caller became a transaction builder that needs an order id, and an
// order needs auth.uid(). A per-IP budget prices an anonymous drain at "one more IP",
// so a session is now required and the tests below hold four lines:
//   * the upstream URL never appears in ANY response — success envelope, upstream
//     RPC error, or the 502 raised when the provider itself fails;
//   * only the read methods the checkout flow actually calls get through. The
//     absence of `sendTransaction` is the point: the wallet broadcasts, we never
//     do, so this proxy can never be made to move money;
//   * the destination is ours, not the caller's. A body carrying `url`/`rpcUrl`/
//     `endpoint` must not redirect the outbound POST — otherwise this is an open
//     SSRF relay wearing a JSON-RPC costume;
//   * a signed-out caller is refused BEFORE the provider is dialled, so the 401 costs
//     the operator nothing.
//
// The Solana transport is NOT stubbed here: `solanaSettings` + `solanaRpc` run for
// real over a mocked `fetch`, because "where did it POST, and with what" is exactly
// the assertion that a stubbed `solanaRpc` would delete.

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { LINK_CONTRACT_PROMPT, buildLinkPrompt } from '~/codegen/linkContract'
import { CODEGEN_MAX_TOKENS, DEFAULT_CODEGEN_MODEL } from '~/codegen/config'
import { CODEGEN_TIMEOUT_MS, FIELD_CAPS } from '~~/server/utils/requestGuards'
import { totalTokens, type TokenUsage } from '~/codegen/usage'
import { drainActivity } from '~/codegen/activity'

// ---- shapes the mocks and the assertions share -------------------------------
interface GateOpts {
  model: string
  maxTokens: number
  inputCap: number
  rounds?: number
  kind: string
  route: string
}
interface FinishArg {
  usage: TokenUsage
  outChars?: number
  label?: string
}
interface StreamOpts {
  signal?: AbortSignal
}
interface FetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string
}

// ---- Nuxt runtime-config mock -------------------------------------------------
// `useRuntimeConfig` is rewritten by the unimport transform into an import from
// `#app/nuxt`, so a globalThis stub cannot intercept it (see generate.post.test.ts).
const cfgState = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, unknown> }))
vi.mock('#app/nuxt', () => ({
  useRuntimeConfig: () => cfgState.runtimeConfig
}))

// ---- session mock -------------------------------------------------------------
// Only `/api/marketplace/rpc` reads this directly; the links route authenticates
// through openCreditGate instead (mocked below). Signed in by default so the
// forwarding tests stay about forwarding — the 401 gets its own test.
const authState = vi.hoisted(() => ({ user: { id: 'buyer-1' } as { id: string } | null }))
vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

// ---- credit gate mock ---------------------------------------------------------
// The ledger RPCs themselves are covered by test/server/billingCredits.test.ts; what
// is under test HERE is the route's half of the contract — when it opens a gate, what
// it reserves for, which cap it honours, and that it settles exactly once on every
// exit. `hold` lets a test stall the settle to prove the stream waits for it, and
// `finishFailure` lets one prove what the route does when the ledger write blows up.
//
// `events` matters more than it looks: openCreditGate is ALSO this route's entire
// authorization check (it calls serverSupabaseUser(event) and throws 401), so the
// event the route hands it is the only thing tying the spend to an account.
const gate = vi.hoisted(() => ({
  opens: [] as GateOpts[],
  events: [] as unknown[],
  finishes: [] as FinishArg[],
  seq: [] as string[],
  cap: null as number | null,
  failure: null as unknown,
  finishFailure: null as unknown,
  hold: null as Promise<void> | null
}))

vi.mock('~~/server/utils/billing/credits', () => ({
  estimateTokens: (chars: number) => Math.ceil(Math.max(0, chars) / 3.5),
  openCreditGate: vi.fn(async (event: unknown, opts: GateOpts) => {
    if (gate.failure) throw gate.failure
    gate.opens.push(opts)
    gate.events.push(event)
    gate.seq.push('open')
    return {
      userId: 'user-1',
      holdId: 'hold-1',
      granted: 250_000,
      cappedMaxTokens: gate.cap ?? opts.maxTokens,
      finish: vi.fn(async (result: FinishArg) => {
        gate.finishes.push(result)
        gate.seq.push('finish')
        if (gate.hold) await gate.hold
        if (gate.finishFailure) throw gate.finishFailure
      })
    }
  })
}))

// ---- Anthropic SDK mock -------------------------------------------------------
// Deltas are replayed synchronously while `on('text')` registers: the handler's
// start() closes the controller as soon as finalMessage() resolves, so anything
// pushed later would enqueue into a closed stream.
const sdk = vi.hoisted(() => ({
  ctorArgs: null as unknown,
  args: null as unknown,
  opts: null as StreamOpts | null,
  deltas: [] as string[],
  final: null as (() => Promise<unknown>) | null
}))

const streamFn = vi.fn((args: unknown, opts: StreamOpts) => {
  sdk.args = args
  sdk.opts = opts
  gate.seq.push('stream')
  return {
    on(event: string, cb: (delta: string) => void) {
      if (event === 'text') for (const d of sdk.deltas) cb(d)
      return this
    },
    finalMessage: () => (sdk.final ?? (async () => ({ id: 'msg_link' })))()
  }
})

vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    messages: { stream: typeof streamFn }
    constructor(args: unknown) {
      sdk.ctorArgs = args
      this.messages = { stream: streamFn }
    }
  }
  return { default: FakeAnthropic }
})

// ---- Nitro auto-import shims --------------------------------------------------
// Neither route imports h3 helpers directly, so globalThis is where they look.
let bodyToReturn: unknown
const setHeaderMock = vi.fn((_event: unknown, _name: string, _value: string) => {})

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.setHeader = setHeaderMock
})

type LinkHandler = (event: unknown) => Promise<ReadableStream<Uint8Array>>
type RpcHandler = (event: unknown) => Promise<{ jsonrpc: string; id: unknown; result?: unknown; error?: unknown }>

let generate: LinkHandler
let rpc: RpcHandler

beforeAll(async () => {
  generate = (await import('~~/server/api/links/generate.post')).default as unknown as LinkHandler
  rpc = (await import('~~/server/api/marketplace/rpc.post')).default as unknown as RpcHandler
})

beforeEach(() => {
  cfgState.runtimeConfig = { openrouterApiKey: 'sk-test-key' }
  bodyToReturn = undefined
  gate.opens = []
  gate.events = []
  gate.finishes = []
  gate.seq = []
  gate.cap = null
  gate.failure = null
  gate.finishFailure = null
  gate.hold = null
  sdk.ctorArgs = null
  sdk.args = null
  sdk.opts = null
  sdk.deltas = []
  sdk.final = null
  streamFn.mockClear()
  setHeaderMock.mockClear()
  delete process.env.NUXT_OPENROUTER_API_KEY
  delete process.env.NUXT_OPENROUTER_API_KEY
})

afterEach(() => {
  vi.useRealTimers()
})

const fakeEvent = () => ({}) as unknown
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Drains a ReadableStream<Uint8Array> into a decoded string. */
async function drainWire(stream: ReadableStream<Uint8Array>): Promise<string> {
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

/** The CODE channel: the wire minus its \x1e activity records, which is what the
 *  client transport parses. The terminal `done` / `error` records ride on the record
 *  channel (see `recordsOf`) — they say how the stream ended, which is the only thing
 *  that separates a finished generation from a connection that died silently. The
 *  \x1f usage trailer is not a record and passes through untouched. */
const drain = async (stream: ReadableStream<Uint8Array>) => drainActivity(await drainWire(stream)).text
const recordsOf = (wire: string) => drainActivity(wire).events

/** The request the Anthropic SDK was handed, in the shape the assertions read it. */
function streamArgs() {
  return sdk.args as {
    model: string
    max_tokens: number
    thinking: unknown
    system: { type: string; text: string; cache_control: { type: string } }[]
    messages: { role: string; content: string }[]
  }
}

// ═══════════════════════════════ links/generate ═══════════════════════════════

describe('POST /api/links/generate', () => {
  describe('refusals that happen before a credit is reserved', () => {
    it('rejects with 500 when the deployment has no Anthropic key at all', async () => {
      cfgState.runtimeConfig = {}
      await expect(generate(fakeEvent())).rejects.toMatchObject({ statusCode: 500 })
      expect(gate.opens).toHaveLength(0)
    })

    it('rejects a missing or blank prompt with 400', async () => {
      for (const prompt of [undefined, '', '   \n\t ']) {
        bodyToReturn = { prompt }
        await expect(generate(fakeEvent()), String(prompt)).rejects.toMatchObject({
          statusCode: 400,
          statusMessage: 'Missing prompt'
        })
      }
      bodyToReturn = undefined // no body at all
      await expect(generate(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
      expect(gate.opens).toHaveLength(0)
      expect(streamFn).not.toHaveBeenCalled()
      expect(setHeaderMock).not.toHaveBeenCalled()
    })

    it('SOURCE GAP: a non-string prompt crashes with a TypeError instead of a 400', async () => {
      // `(body?.prompt ?? '').trim()` runs BEFORE validateLinkGenerateBody, and capString
      // ignores non-strings anyway — so a JSON body with `"prompt": 42` (or an object, or
      // an array) throws `.trim is not a function` and surfaces as an unhandled 500
      // rather than the 400 every other malformed prompt gets. Not exploitable — it
      // still refuses before the gate opens and before the key is touched — but it is a
      // 500 in the logs for a client bug. Pinned as the CURRENT behaviour.
      for (const prompt of [42, { toString: () => 'wire it' }, ['wire it'], true]) {
        bodyToReturn = { prompt }
        const err = (await generate(fakeEvent()).catch((e: unknown) => e)) as Error & { statusCode?: number }
        expect(err, String(prompt)).toBeInstanceOf(TypeError)
        expect(err.statusCode, String(prompt)).toBeUndefined()
      }
      // The invariant that actually matters still holds on this path.
      expect(gate.opens).toHaveLength(0)
      expect(streamFn).not.toHaveBeenCalled()
      expect(setHeaderMock).not.toHaveBeenCalled()
    })

    it('refuses an unauthenticated caller before anything is spent or streamed', async () => {
      vi.useFakeTimers()
      // openCreditGate IS this route's auth check — serverSupabaseUser(event) inside it
      // throws 401 for a signed-out caller. The route has no auth of its own, so the
      // only thing that keeps /api/links/generate from being an open Anthropic tap is
      // that it opens the gate before it builds the client call.
      gate.failure = createError({ statusCode: 401, statusMessage: 'Sign in to use platform AI' })
      bodyToReturn = { prompt: 'wire it' }

      await expect(generate(fakeEvent())).rejects.toMatchObject({
        statusCode: 401,
        statusMessage: 'Sign in to use platform AI'
      })
      expect(streamFn).not.toHaveBeenCalled()
      expect(setHeaderMock).not.toHaveBeenCalled()
      // No stream was returned, so nothing will ever clear an armed abort timer.
      expect(vi.getTimerCount()).toBe(0)
    })

    it('opens the gate against the REQUEST event, so the spend lands on the caller', async () => {
      // The gate resolves the user from this event (serverSupabaseUser) and bills them.
      // Hand it anything else — a synthesized event, undefined — and the route either
      // 401s every signed-in user or, worse, charges the wrong account.
      const event = { context: { marker: 'the-real-request' } } as unknown
      bodyToReturn = { prompt: 'wire it' }
      await drain(await generate(event))
      expect(gate.events).toHaveLength(1)
      expect(gate.events[0]).toBe(event)
    })

    it('rejects every oversized field with 413 without reserving or spending anything', async () => {
      const overCode = 'x'.repeat(FIELD_CAPS.code + 1)
      const overHistory = Array.from({ length: FIELD_CAPS.historyItems + 1 }, () => ({ prompt: 'p' }))
      const cases: Record<string, unknown>[] = [
        { prompt: 'p'.repeat(FIELD_CAPS.prompt + 1) },
        { prompt: 'ok', previousCode: overCode },
        { prompt: 'ok', source: { code: overCode } },
        { prompt: 'ok', target: { code: overCode } },
        { prompt: 'ok', history: overHistory },
        { prompt: 'ok', source: { code: '', history: overHistory } },
        { prompt: 'ok', target: { code: '', history: overHistory } }
      ]
      for (const body of cases) {
        bodyToReturn = body
        await expect(generate(fakeEvent()), Object.keys(body).join(',')).rejects.toMatchObject({
          statusCode: 413
        })
      }
      // The caps are the cheap gate: nothing was reserved and the operator's key was
      // never handed to Anthropic.
      expect(gate.opens).toHaveLength(0)
      expect(streamFn).not.toHaveBeenCalled()
      expect(setHeaderMock).not.toHaveBeenCalled()
    })

    it('SOURCE GAP: history PROMPTS are counted but not length-capped, unlike widget history', async () => {
      // validateWidgetGenerateBody caps each history entry's prompt at
      // FIELD_CAPS.historyPrompt; validateLinkGenerateBody caps only the ITEM COUNT, so
      // one pathological entry (or one under source/target.history) sails past the
      // per-field guard and is billed + sent upstream, bounded only by the 3MB body cap
      // the per-field caps exist to backstop. Pinned as the CURRENT behaviour.
      const huge = 'h'.repeat(FIELD_CAPS.historyPrompt + 1)
      bodyToReturn = { prompt: 'wire it', history: [{ prompt: huge }] }
      await drain(await generate(fakeEvent()))
      expect(gate.opens).toHaveLength(1)
      expect(streamArgs().messages[0]!.content).toContain(huge)
    })

    it('accepts fields sitting exactly ON their cap', async () => {
      bodyToReturn = {
        prompt: 'p'.repeat(FIELD_CAPS.prompt),
        previousCode: 'x'.repeat(FIELD_CAPS.code),
        history: Array.from({ length: FIELD_CAPS.historyItems }, () => ({ prompt: 'p' }))
      }
      await expect(drain(await generate(fakeEvent()))).resolves.toBeTypeOf('string')
      expect(gate.opens).toHaveLength(1)
    })

    it('does not touch Anthropic when the account cannot pay', async () => {
      gate.failure = createError({ statusCode: 402, statusMessage: 'insufficient_credits' })
      bodyToReturn = { prompt: 'wire A to B' }
      await expect(generate(fakeEvent())).rejects.toMatchObject({
        statusCode: 402,
        statusMessage: 'insufficient_credits'
      })
      expect(streamFn).not.toHaveBeenCalled()
      // A refused request never becomes a text/plain stream.
      expect(setHeaderMock).not.toHaveBeenCalled()
    })
  })

  describe('the reservation', () => {
    it('reserves one round of link codegen, sized from the ACTUAL payload, before the key is spent', async () => {
      const body = {
        prompt: 'forward the symbol from the table to the chart',
        bidirectional: false,
        source: { code: 'export async function render(ctx){ ctx.emit("symbol","BTCUSDT") }' },
        target: { code: 'export async function render(ctx){ ctx.on("symbol", s => {}) }' }
      }
      bodyToReturn = body
      await drain(await generate(fakeEvent()))

      // What the route reserves against has to be what it actually sends, or a user
      // pasting two large widgets is under-billed by the size of the paste.
      const userContent = buildLinkPrompt({
        prompt: body.prompt,
        bidirectional: false,
        previousCode: undefined,
        history: undefined,
        source: { code: body.source.code, history: undefined },
        target: { code: body.target.code, history: undefined }
      })
      expect(gate.opens).toHaveLength(1)
      expect(gate.opens[0]).toEqual({
        model: DEFAULT_CODEGEN_MODEL,
        maxTokens: CODEGEN_MAX_TOKENS,
        inputCap: Math.ceil((userContent.length + LINK_CONTRACT_PROMPT.length) / 3.5),
        rounds: 1,
        kind: 'link',
        route: '/api/links/generate'
      })
      // Reserve first, spend second — never the other way round.
      expect(gate.seq).toEqual(['open', 'stream', 'finish'])
    })

    it('prices the reservation against the SAME model it then calls', async () => {
      bodyToReturn = { prompt: 'wire it', model: 'anthropic/claude-opus-5.5' }
      await drain(await generate(fakeEvent()))
      expect(gate.opens[0]!.model).toBe('anthropic/claude-opus-5.5')
      expect(streamArgs().model).toBe('anthropic/claude-opus-5.5')
    })

    it('ignores a model that is not on the allow-list rather than forwarding it', async () => {
      for (const model of ['gpt-5-turbo', 'claude-opus-4-8-EVIL', '', '../../etc/passwd']) {
        gate.opens = []
        bodyToReturn = { prompt: 'wire it', model }
        await drain(await generate(fakeEvent()))
        expect(streamArgs().model, model).toBe(DEFAULT_CODEGEN_MODEL)
        expect(gate.opens[0]!.model, model).toBe(DEFAULT_CODEGEN_MODEL)
      }
    })

    it('reserves against the TRIMMED prompt that it actually sends and labels', async () => {
      // The route trims once and reuses that value three ways — prompt body, ledger
      // label, reservation size. A raw `body.prompt` slipping into any of them shows up
      // as a mis-sized reservation and a ledger row nobody can read back.
      bodyToReturn = { prompt: '   \n forward the symbol \t  ' }
      await drain(await generate(fakeEvent()))

      const content = streamArgs().messages[0]!.content
      expect(content).toContain('New request:\nforward the symbol')
      expect(content).not.toContain('New request:\n   \n forward')
      expect(gate.finishes[0]!.label).toBe('forward the symbol')
      expect(gate.opens[0]!.inputCap).toBe(
        Math.ceil((content.length + LINK_CONTRACT_PROMPT.length) / 3.5)
      )
    })

    it('asks Anthropic for no more output than the hold can pay for', async () => {
      // A nearly-empty balance grants a fraction of the route's own ceiling; the call
      // must go out at the GRANTED cap, otherwise the overspend lands on the operator.
      gate.cap = 1_500
      bodyToReturn = { prompt: 'wire it' }
      await drain(await generate(fakeEvent()))
      expect(streamArgs().max_tokens).toBe(1_500)
      expect(CODEGEN_MAX_TOKENS).toBeGreaterThan(1_500)
    })
  })

  describe('the generation itself', () => {
    it('streams the module source back as plain text and settles the real usage once', async () => {
      sdk.deltas = ['export function connect(ctx){', ' ctx.fromA("symbol", s => ctx.toB("symbol", s)) }']
      sdk.final = async () => ({
        id: 'msg_link',
        usage: {
          input_tokens: 900,
          output_tokens: 120,
          cache_read_input_tokens: 40,
          cache_creation_input_tokens: 10
        }
      })
      bodyToReturn = { prompt: 'forward the symbol' }

      const streamed = await drain(await generate(fakeEvent()))

      expect(setHeaderMock).toHaveBeenCalledWith(expect.anything(), 'content-type', 'text/plain; charset=utf-8')
      expect(setHeaderMock).toHaveBeenCalledWith(expect.anything(), 'cache-control', 'no-cache, no-transform')

      const [text, trailer, extra] = streamed.split('\x1f')
      expect(text).toBe(sdk.deltas.join(''))
      expect(extra).toBeUndefined() // exactly one usage trailer
      expect(JSON.parse(trailer!)).toEqual({
        inputTokens: 900,
        outputTokens: 120,
        cacheReadTokens: 40,
        cacheWriteTokens: 10
      })

      expect(gate.finishes).toHaveLength(1)
      expect(gate.finishes[0]).toEqual({
        usage: { inputTokens: 900, outputTokens: 120, cacheReadTokens: 40, cacheWriteTokens: 10 },
        outChars: sdk.deltas.join('').length,
        label: 'forward the symbol'
      })
    })

    it('sends the link contract as a cached system block plus the built endpoint prompt', async () => {
      bodyToReturn = {
        prompt: 'keep both in sync',
        bidirectional: true,
        previousCode: 'export function connect(){}',
        history: [{ prompt: 'first attempt' }],
        source: { code: 'SOURCE_WIDGET_CODE', history: [{ prompt: 'built the table' }] },
        target: {}
      }
      await drain(await generate(fakeEvent()))

      const args = streamArgs()
      expect(args.system).toEqual([
        { type: 'text', text: LINK_CONTRACT_PROMPT, cache_control: { type: 'ephemeral' } }
      ])
      expect(args.thinking).toEqual({ type: 'adaptive', display: 'summarized' })
      expect(args.messages).toHaveLength(1)
      const content = args.messages[0]!.content
      expect(args.messages[0]!.role).toBe('user')
      expect(content).toContain('BIDIRECTIONAL (A <-> B)')
      expect(content).toContain('SOURCE_WIDGET_CODE')
      expect(content).toContain('built the table')
      expect(content).toContain('first attempt')
      expect(content).toContain('export function connect(){}')
      // A target with no code yet is described, not omitted.
      expect(content).toContain('It has no generated code yet')
      expect(content).toContain('New request:\nkeep both in sync')
    })

    it('describes a link as ONE-WAY unless the body asks for bidirectional', async () => {
      // `!!body?.bidirectional` — the default has to be the narrow one, or every link
      // silently gets a return path the user never asked for.
      for (const bidirectional of [undefined, false, 0, '', null]) {
        bodyToReturn = { prompt: 'wire it', bidirectional }
        await drain(await generate(fakeEvent()))
        expect(streamArgs().messages[0]!.content, String(bidirectional)).toContain('ONE-WAY (A -> B)')
      }
      bodyToReturn = { prompt: 'wire it', bidirectional: true }
      await drain(await generate(fakeEvent()))
      expect(streamArgs().messages[0]!.content).toContain('BIDIRECTIONAL (A <-> B)')
    })

    it('clears the wall-clock abort timer once the generation completes', async () => {
      vi.useFakeTimers()
      sdk.deltas = ['export function connect(){}']
      bodyToReturn = { prompt: 'wire it' }

      const stream = await generate(fakeEvent())
      expect(vi.getTimerCount()).toBe(1) // armed for the duration of the call
      await drain(stream)

      // A timer left behind keeps a Worker's event loop referenced for two more
      // minutes per request and then fires ac.abort() on a controller nobody is
      // listening to — invisible until the isolate's CPU/duration budget is the bill.
      expect(vi.getTimerCount()).toBe(0)
      expect(gate.finishes).toHaveLength(1)
    })

    it('depends on gate.finish being idempotent: a throwing settle is called twice', async () => {
      // The route has no guard of its own — start()'s catch cannot tell "the model
      // failed" from "the settle failed", so it settles AGAIN and then errors a stream
      // that had already delivered a complete module. This is only safe because the
      // real CreditGate.finish latches `finalized` and swallows its own errors
      // (server/utils/billing/credits.ts). Pinned so that if credits.ts is ever made
      // to rethrow, this route's double-settle surfaces here rather than as a
      // double-charged generation in production.
      gate.finishFailure = new Error('ledger unreachable')
      sdk.deltas = ['export function connect(){}']
      bodyToReturn = { prompt: 'wire it' }

      await expect(drain(await generate(fakeEvent()))).rejects.toThrow('ledger unreachable')
      expect(gate.finishes).toHaveLength(2)
      expect(gate.finishes[0]).toEqual(gate.finishes[1]) // same settle, replayed
    })

    it('sends no usage trailer when the SDK reports none, and settles the char floor instead', async () => {
      sdk.deltas = ['export function connect(){}']
      bodyToReturn = { prompt: 'wire it' }
      const streamed = await drain(await generate(fakeEvent()))

      expect(streamed).toBe('export function connect(){}')
      expect(streamed).not.toContain('\x1f')
      // Zero usage + streamed characters is the signal credits.ts turns into a
      // conservative floor charge rather than a free generation.
      expect(totalTokens(gate.finishes[0]!.usage)).toBe(0)
      expect(gate.finishes[0]!.outChars).toBe('export function connect(){}'.length)
    })

    it('settles the ledger BEFORE closing the stream, so the Worker outlives the write', async () => {
      let release = () => {}
      gate.hold = new Promise<void>((resolve) => {
        release = resolve
      })
      sdk.deltas = ['export function connect(){}']
      bodyToReturn = { prompt: 'wire it' }

      const stream = await generate(fakeEvent())
      let closed = false
      const drained = drain(stream).then((s) => {
        closed = true
        return s
      })
      await tick()

      expect(gate.finishes).toHaveLength(1) // settle in flight...
      expect(closed).toBe(false) // ...and the response is deliberately still open
      release()
      expect(await drained).toContain('export function connect(){}')
      expect(closed).toBe(true)
    })

    it('settles the partial spend when the upstream call fails mid-stream, and says so on the wire', async () => {
      // NOT controller.error(): the route answered 200 when it opened the stream, so
      // erroring it reports nothing and merely truncates the body — which the client
      // cannot tell apart from a generation that simply produced nothing.
      sdk.deltas = ['export function connect(ctx){ /* truncated']
      sdk.final = async () => {
        throw new Error('upstream boom')
      }
      bodyToReturn = { prompt: 'wire it' }

      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const wire = await drainWire(await generate(fakeEvent()))
      spy.mockRestore()

      expect(recordsOf(wire)).toContainEqual({ t: 'error', status: 500, message: 'upstream boom' })
      expect(recordsOf(wire)).not.toContainEqual({ t: 'done' })
      expect(gate.finishes).toHaveLength(1)
      expect(gate.finishes[0]!.outChars).toBe(sdk.deltas.join('').length)
      expect(gate.finishes[0]!.label).toBe('wire it')
    })
  })

  describe('abandonment', () => {
    /** A stream whose finalMessage only settles when the abort signal fires. */
    function abortableFinal() {
      sdk.final = () =>
        new Promise((_resolve, reject) => {
          sdk.opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
    }

    it('refunds in full when the consumer disconnects before anything was generated', async () => {
      abortableFinal()
      bodyToReturn = { prompt: 'wire it' }
      const waitUntil = vi.fn((_p: Promise<unknown>) => {})
      const event = { waitUntil } as unknown

      const stream = await generate(event)
      await stream.cancel()
      await tick()

      // Zero usage AND zero characters is what tells the ledger nothing was spent —
      // the hold is released rather than settled.
      expect(gate.finishes).toHaveLength(1)
      expect(totalTokens(gate.finishes[0]!.usage)).toBe(0)
      expect(gate.finishes[0]!.outChars).toBe(0)
      // The settle is handed to the platform so the Worker isn't killed mid-write.
      expect(waitUntil).toHaveBeenCalledTimes(1)
      // ...and the upstream call is torn down rather than left burning tokens.
      expect(sdk.opts?.signal?.aborted).toBe(true)
    })

    it('settles the characters already streamed when the consumer disconnects mid-generation', async () => {
      // The counterpart to the full-refund case, and the one that costs money if it
      // regresses: `outChars` is hoisted out of start() precisely so cancel() can see
      // what was already produced. Read a stale 0 here and every abandoned generation
      // is refunded in full while Anthropic still bills the operator for the output.
      abortableFinal()
      sdk.deltas = ['export function connect(ctx){', ' ctx.fromA("symbol", s => ctx.toB(']
      bodyToReturn = { prompt: 'wire it' }
      const waitUntil = vi.fn((_p: Promise<unknown>) => {})

      const stream = await generate({ waitUntil } as unknown)
      await stream.cancel()
      await tick()

      expect(gate.finishes).toHaveLength(1)
      expect(gate.finishes[0]!.outChars).toBe(sdk.deltas.join('').length)
      expect(gate.finishes[0]!.outChars).toBeGreaterThan(0)
      // Still no usage object — a cut stream never reaches finalMessage(), so the
      // ledger charges its char-derived floor rather than a measured spend.
      expect(totalTokens(gate.finishes[0]!.usage)).toBe(0)
      expect(gate.finishes[0]!.label).toBe('wire it')
      expect(waitUntil).toHaveBeenCalledTimes(1)
    })

    it('does not double-settle when the aborted upstream call then rejects', async () => {
      abortableFinal()
      bodyToReturn = { prompt: 'wire it' }
      const event = { waitUntil: vi.fn((_p: Promise<unknown>) => {}) } as unknown

      const stream = await generate(event)
      await stream.cancel()
      await tick()
      await tick()

      // start()'s catch runs after the abort rejection lands; because cancel() already
      // settled, it must stay out of the way (and must not error an already-torn-down
      // controller).
      expect(gate.finishes).toHaveLength(1)
    })

    it('SOURCE DEFECT: a disconnect on a runtime without waitUntil settles NOTHING', async () => {
      // `event.waitUntil?.(gate.finish(...))` short-circuits the ARGUMENTS too, so on
      // any non-Workers runtime (node dev server / node preset) the settle call is
      // never even made and the hold lingers until the reconcile sweep expires it.
      // widgets/generate.post.ts and agents/run.post.ts avoid this by building the
      // promise first (`const p = gate.finish(...); event.waitUntil?.(p)`). Pinned as
      // the CURRENT behaviour so the fix has to come with a green flip of this test.
      abortableFinal()
      bodyToReturn = { prompt: 'wire it' }

      const stream = await generate(fakeEvent()) // no waitUntil on the event
      await stream.cancel()
      await tick()

      expect(gate.finishes).toHaveLength(0)
      // The upstream call IS still aborted, so no tokens keep burning — the leak is
      // the un-settled hold, not the generation.
      expect(sdk.opts?.signal?.aborted).toBe(true)
    })

    it('aborts and settles when the overall codegen budget expires', async () => {
      vi.useFakeTimers()
      abortableFinal()
      bodyToReturn = { prompt: 'wire it' }

      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const stream = await generate(fakeEvent())
      const outcome = drainWire(stream)
      expect(vi.getTimerCount()).toBe(1) // the wall-clock budget is armed

      await vi.advanceTimersByTimeAsync(CODEGEN_TIMEOUT_MS)

      expect(sdk.opts?.signal?.aborted).toBe(true)
      // Our own deadline, told to the reader in band — a timed-out turn that just
      // stopped writing looked exactly like a turn with nothing to say.
      expect(recordsOf(await outcome)).toContainEqual({ t: 'error', status: 500, message: 'aborted' })
      spy.mockRestore()
      expect(gate.finishes).toHaveLength(1) // a stalled generation still gets billed/refunded
      expect(vi.getTimerCount()).toBe(0) // ...and the timer is cleared, not leaked
    })
  })

  describe('where the key comes from', () => {
    it('prefers runtimeConfig, then the Workers env binding, then process.env', async () => {
      bodyToReturn = { prompt: 'wire it' }
      // All three present AT ONCE — otherwise this test passes for any ordering of the
      // `||` chain, including one that leaks a stale process.env key on Workers.
      cfgState.runtimeConfig = { openrouterApiKey: 'sk-config-key' }
      process.env.NUXT_OPENROUTER_API_KEY = 'sk-env-key'
      const cfEvent = { context: { cloudflare: { env: { NUXT_OPENROUTER_API_KEY: 'sk-cf-key' } } } } as unknown

      await drain(await generate(cfEvent))
      expect(sdk.ctorArgs).toMatchObject({ authToken: 'sk-config-key' })

      // Cloudflare delivers vars as a request-scoped binding, not on process.env — so
      // with runtimeConfig empty the binding still has to beat the process fallback.
      cfgState.runtimeConfig = {}
      await drain(await generate(cfEvent))
      expect(sdk.ctorArgs).toMatchObject({ authToken: 'sk-cf-key' })

      // No binding on this runtime: process.env is the last resort, not the first.
      await drain(await generate(fakeEvent()))
      expect(sdk.ctorArgs).toMatchObject({ authToken: 'sk-env-key' })
    })

    it('treats an empty configured key as no key at all rather than authing with ""', async () => {
      bodyToReturn = { prompt: 'wire it' }
      // An operator who sets the var to an empty string in the dashboard must fall
      // through, not send `Authorization: Bearer ` and get an opaque 401 from upstream.
      cfgState.runtimeConfig = { openrouterApiKey: '' }
      process.env.NUXT_OPENROUTER_API_KEY = 'sk-env-key'
      const blankBinding = { context: { cloudflare: { env: { NUXT_OPENROUTER_API_KEY: '' } } } } as unknown
      await drain(await generate(blankBinding))
      expect(sdk.ctorArgs).toMatchObject({ authToken: 'sk-env-key' })

      // ...and with nothing anywhere it is a 500 before the gate opens, not a call.
      delete process.env.NUXT_OPENROUTER_API_KEY
      await expect(generate(blankBinding)).rejects.toMatchObject({ statusCode: 500 })
      expect(gate.opens).toHaveLength(1) // only the successful first request
    })

    it('hands the operator key to the SDK constructor and to no caller-facing surface', async () => {
      // The whole reason this route exists. `sk-test-key` is the deployment's key: it
      // may appear in exactly one place — the Anthropic client — and in none of the
      // four things a caller or the ledger can read back.
      const KEY = 'sk-ant-operator-DO-NOT-LEAK'
      cfgState.runtimeConfig = { openrouterApiKey: KEY }
      sdk.deltas = ['export function connect(){}']
      sdk.final = async () => ({ id: 'msg_link', usage: { input_tokens: 9, output_tokens: 3 } })
      bodyToReturn = { prompt: 'wire it', model: DEFAULT_CODEGEN_MODEL }

      const streamed = await drain(await generate(fakeEvent()))

      expect(sdk.ctorArgs).toMatchObject({ authToken: KEY })
      expect(streamed).not.toContain(KEY) // not in the module source, not in the trailer
      expect(streamed).toContain('\x1f') // (and a trailer really was written)
      expect(JSON.stringify(setHeaderMock.mock.calls)).not.toContain(KEY) // no response header
      expect(JSON.stringify(sdk.args)).not.toContain(KEY) // never inlined into the prompt
      expect(JSON.stringify(gate.opens)).not.toContain(KEY) // nor into the reservation
      expect(JSON.stringify(gate.finishes)).not.toContain(KEY) // nor the persisted label
    })
  })
})

// ═════════════════════════════ marketplace/rpc ════════════════════════════════

const RPC_URL = 'https://paid-provider.example/v2/SECRET-RPC-KEY-9f3a'
const ALLOWED_METHODS = [
  'getLatestBlockhash',
  'getAccountInfo',
  'getMultipleAccounts',
  'getTokenAccountBalance',
  'getBalance',
  'getMinimumBalanceForRentExemption',
  'getSignatureStatuses',
  'getFeeForMessage',
  'getEpochInfo',
  'getVersion'
]

describe('POST /api/marketplace/rpc', () => {
  let rpcResponse: unknown
  let rpcOk = true
  let rpcStatus = 200

  // Separate spy so a test can assert the provider's body was never even READ — a
  // rate-limited or unauthorized provider is exactly where the key shows up again,
  // in the error body it sends back.
  const jsonMock = vi.fn(async () => rpcResponse)
  const fetchMock = vi.fn(async (_url: unknown, _init?: FetchInit) => ({
    ok: rpcOk,
    status: rpcStatus,
    json: jsonMock
  }))

  let realFetch: unknown

  beforeEach(() => {
    rpcResponse = { jsonrpc: '2.0', id: 1, result: { value: 42 } }
    rpcOk = true
    rpcStatus = 200
    authState.user = { id: 'buyer-1' }
    fetchMock.mockClear()
    jsonMock.mockClear()
    const g = globalThis as Record<string, unknown>
    realFetch = g.fetch
    g.fetch = fetchMock
    process.env.NEXOW_SOLANA_RPC_URL = RPC_URL
    delete process.env.NEXOW_SOLANA_CLUSTER
    delete process.env.NEXOW_USDC_MINT
  })

  afterEach(() => {
    ;(globalThis as Record<string, unknown>).fetch = realFetch
    delete process.env.NEXOW_SOLANA_RPC_URL
  })

  /** The outbound request the proxy actually made. */
  function sentRequest() {
    const call = fetchMock.mock.calls[0]!
    return { url: call[0], init: call[1]!, body: JSON.parse(call[1]!.body!) as Record<string, unknown> }
  }

  describe('what it forwards', () => {
    it('relays an allow-listed read method to the deployment endpoint and returns the envelope', async () => {
      bodyToReturn = { method: 'getLatestBlockhash', params: [{ commitment: 'confirmed' }], id: 77 }
      rpcResponse = { result: { value: { blockhash: 'H4sh', lastValidBlockHeight: 9 } } }

      const res = await rpc(fakeEvent())

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const sent = sentRequest()
      expect(sent.url).toBe(RPC_URL)
      expect(sent.init.method).toBe('POST')
      expect(sent.init.headers).toEqual({ 'content-type': 'application/json' })
      expect(sent.body).toEqual({
        jsonrpc: '2.0',
        id: 1,
        method: 'getLatestBlockhash',
        params: [{ commitment: 'confirmed' }]
      })
      expect(res).toMatchObject({ jsonrpc: '2.0', result: { value: { blockhash: 'H4sh' } } })
    })

    // A real upstream reply carries the id WE sent it (1). web3.js's Connection only
    // accepts a reply whose id is the string it sent, so the caller's id must win —
    // spreading the upstream envelope last broke every browser read through the proxy.
    it('answers with the caller’s id, never the one it used upstream', async () => {
      bodyToReturn = { method: 'getLatestBlockhash', params: [], id: '3f1c9a2e-web3-request' }
      rpcResponse = { jsonrpc: '2.0', id: 1, result: { context: { slot: 5 }, value: { blockhash: 'H4sh', lastValidBlockHeight: 9 } } }

      const res = await rpc(fakeEvent())

      expect(res.id).toBe('3f1c9a2e-web3-request')
      expect(res).toMatchObject({ jsonrpc: '2.0', result: { value: { blockhash: 'H4sh' } } })
    })

    it('passes every method the checkout flow needs — and nothing else', async () => {
      for (const method of ALLOWED_METHODS) {
        fetchMock.mockClear()
        bodyToReturn = { method, params: [] }
        await expect(rpc(fakeEvent()), method).resolves.toMatchObject({ jsonrpc: '2.0' })
        expect(fetchMock, method).toHaveBeenCalledTimes(1)
        // The method that goes out is the one that was checked — no rewriting, no
        // aliasing, nothing that would let the allow-list and the wire disagree.
        expect(sentRequest().body.method, method).toBe(method)
        expect(sentRequest().url, method).toBe(RPC_URL)
      }

      const refused = [
        'requestAirdrop',
        'simulateTransaction',
        'getProgramAccounts', // an unbounded scan — a cheap way to burn the quota
        'getBlock',
        'getTransaction',
        'getbalance', // casing is not normalised
        'getBalance ', // nor is whitespace
        ' getBalance',
        'getBalance;getProgramAccounts',
        // Set.has, not a plain object lookup: prototype keys must not slip through.
        '__proto__',
        'constructor',
        'hasOwnProperty',
        'toString'
      ]
      for (const method of refused) {
        fetchMock.mockClear()
        bodyToReturn = { method, params: [] }
        await expect(rpc(fakeEvent()), method).rejects.toMatchObject({
          statusCode: 400,
          statusMessage: `Method not allowed: ${method}`
        })
        expect(fetchMock, method).not.toHaveBeenCalled()
      }
    })

    it('refuses sendTransaction — the wallet broadcasts, this proxy never does', async () => {
      bodyToReturn = { method: 'sendTransaction', params: ['<signed-tx-base64>'] }
      await expect(rpc(fakeEvent())).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'Method not allowed: sendTransaction'
      })
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('treats a non-string method as no method at all', async () => {
      for (const method of [undefined, null, 42, { toString: () => 'getBalance' }, ['getBalance']]) {
        bodyToReturn = { method }
        await expect(rpc(fakeEvent()), String(method)).rejects.toMatchObject({
          statusCode: 400,
          statusMessage: 'Method not allowed: none'
        })
      }
      bodyToReturn = undefined // no body at all
      await expect(rpc(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('bounds the parameter list', async () => {
      bodyToReturn = { method: 'getMultipleAccounts', params: Array.from({ length: 9 }, (_, i) => `p${i}`) }
      await expect(rpc(fakeEvent())).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'Too many parameters'
      })
      expect(fetchMock).not.toHaveBeenCalled()

      bodyToReturn = { method: 'getMultipleAccounts', params: Array.from({ length: 8 }, (_, i) => `p${i}`) }
      await expect(rpc(fakeEvent())).resolves.toMatchObject({ jsonrpc: '2.0' })
      expect(sentRequest().body.params).toHaveLength(8)
    })

    it('drops params that are not an array rather than forwarding them', async () => {
      for (const params of [{ commitment: 'finalized' }, 'finalized', 42, null, undefined]) {
        fetchMock.mockClear()
        bodyToReturn = { method: 'getEpochInfo', params }
        await rpc(fakeEvent())
        expect(sentRequest().body.params, String(params)).toEqual([])
      }
    })
  })

  describe('who may call it', () => {
    it('refuses a signed-out caller without dialling the provider', async () => {
      authState.user = null
      bodyToReturn = { method: 'getLatestBlockhash', params: [] }

      await expect(rpc(fakeEvent())).rejects.toMatchObject({ statusCode: 401 })
      // The point of the 401 is that it is free: an anonymous flood must not reach
      // the operator's metered endpoint at all, so the refusal comes before the
      // allow-list check and before any outbound request.
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('refuses a signed-out caller even for an allow-listed method', async () => {
      authState.user = null
      for (const method of ALLOWED_METHODS) {
        bodyToReturn = { method, params: [] }
        await expect(rpc(fakeEvent()), method).rejects.toMatchObject({ statusCode: 401 })
      }
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  describe('it is a proxy, not an open relay', () => {
    it('POSTs to the configured endpoint no matter what destination the body carries', async () => {
      bodyToReturn = {
        method: 'getBalance',
        params: ['7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'],
        // Every field a caller might hope gets honoured.
        url: 'https://evil.test/steal',
        rpcUrl: 'https://evil.test/steal',
        endpoint: 'http://169.254.169.254/latest/meta-data/',
        host: 'evil.test',
        headers: { authorization: 'Bearer stolen' }
      }
      await rpc(fakeEvent())

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const sent = sentRequest()
      expect(sent.url).toBe(RPC_URL)
      // The outbound request is built from scratch: method + params only, no header
      // or destination smuggled across from the caller.
      expect(Object.keys(sent.body).sort()).toEqual(['id', 'jsonrpc', 'method', 'params'])
      expect(sent.init.headers).toEqual({ 'content-type': 'application/json' })
      expect(JSON.stringify(sent.init.headers)).not.toContain('stolen')
    })

    it('falls back to the public cluster endpoint when the operator configured none', async () => {
      delete process.env.NEXOW_SOLANA_RPC_URL
      bodyToReturn = { method: 'getVersion', params: [] }
      await rpc(fakeEvent())
      expect(sentRequest().url).toBe('https://api.mainnet-beta.solana.com')

      fetchMock.mockClear()
      process.env.NEXOW_SOLANA_CLUSTER = 'devnet'
      await rpc(fakeEvent())
      expect(sentRequest().url).toBe('https://api.devnet.solana.com')
    })

    it('takes the endpoint from the Workers binding, where the paid key actually lives', async () => {
      // On the Cloudflare preset NEXOW_SOLANA_RPC_URL arrives as a request-scoped
      // binding and process.env reads empty. Miss that and every deployment silently
      // downgrades to the public endpoint — which CORS-blocks and rate-limits, so
      // checkout starts failing for reasons that look nothing like a config bug.
      const CF_RPC = 'https://cf-provider.example/v9/CF-SECRET-KEY'
      process.env.NEXOW_SOLANA_RPC_URL = RPC_URL // the binding must WIN over this
      const cfEvent = { context: { cloudflare: { env: { NEXOW_SOLANA_RPC_URL: CF_RPC } } } } as unknown
      bodyToReturn = { method: 'getVersion', params: [] }

      const res = await rpc(cfEvent)
      expect(sentRequest().url).toBe(CF_RPC)
      expect(JSON.stringify(res)).not.toContain('CF-SECRET-KEY')
    })
  })

  describe('the upstream URL never reaches the caller', () => {
    it('keeps it out of a successful response', async () => {
      bodyToReturn = { method: 'getBalance', params: ['wallet'], id: 'abc' }
      rpcResponse = { result: { context: { slot: 1 }, value: 1_000_000 } }
      const res = await rpc(fakeEvent())
      const serialised = JSON.stringify(res)
      expect(serialised).not.toContain('paid-provider')
      expect(serialised).not.toContain('SECRET-RPC-KEY-9f3a')
      expect(res).not.toHaveProperty('rpcUrl')
    })

    it('keeps it out of an upstream JSON-RPC error', async () => {
      bodyToReturn = { method: 'getAccountInfo', params: ['nonsense'], id: 5 }
      rpcResponse = { error: { code: -32602, message: 'Invalid param: WrongSize' } }
      const res = await rpc(fakeEvent())
      expect(res.error).toEqual({ code: -32602, message: 'Invalid param: WrongSize' })
      expect(JSON.stringify(res)).not.toContain('paid-provider')
    })

    it('keeps it out of the 502 raised when the provider itself fails', async () => {
      rpcOk = false
      rpcStatus = 429 // the provider rate-limited US, with our key in the URL
      // What a paid provider actually puts in a 4xx body — the credential, echoed back.
      rpcResponse = { error: `Unauthorized for key SECRET-RPC-KEY-9f3a on paid-provider.example` }
      bodyToReturn = { method: 'getBalance', params: ['wallet'] }

      const err = (await rpc(fakeEvent()).catch((e: unknown) => e)) as {
        statusCode?: number
        statusMessage?: string
        message?: string
        data?: unknown
        cause?: unknown
      }
      expect(err.statusCode).toBe(502)
      expect(err.statusMessage).toBe('Solana RPC 429')
      // The status code is synthesised from response.status alone; the provider's body
      // is never parsed, so there is nothing to accidentally forward.
      expect(jsonMock).not.toHaveBeenCalled()
      const surfaced = `${err.statusMessage} ${err.message} ${JSON.stringify(err.data ?? null)} ${String(err.cause ?? '')}`
      expect(surfaced).not.toContain('paid-provider')
      expect(surfaced).not.toContain('SECRET-RPC-KEY-9f3a')
    })

    it('SOURCE GAP: a transport failure is re-thrown raw instead of becoming a 502', async () => {
      // solanaRpc only translates a non-ok RESPONSE. When fetch itself rejects (DNS,
      // TLS, the provider dropping the connection) the error travels up untouched — no
      // statusCode, so Nitro renders a generic 500. That is the saving grace here:
      // undici puts the failing host on `cause`, and Nitro logs the cause rather than
      // sending it, so the endpoint does not reach the client. Pinned because a
      // well-meaning `createError({ statusCode: 502, message: String(err) })` wrapper
      // added later WOULD ship it. Also asserts the route never retries a paid
      // endpoint that just failed.
      const boom = new TypeError('fetch failed', {
        cause: new Error(`getaddrinfo ENOTFOUND paid-provider.example`)
      })
      fetchMock.mockImplementationOnce(async () => {
        throw boom
      })
      bodyToReturn = { method: 'getBalance', params: ['wallet'] }

      const err = (await rpc(fakeEvent()).catch((e: unknown) => e)) as Error & { statusCode?: number }
      expect(err).toBe(boom) // the SAME object — nothing wrapped, nothing scrubbed
      expect(err.statusCode).toBeUndefined() // NOT the 502 the non-ok path produces
      expect(jsonMock).not.toHaveBeenCalled()
      expect(fetchMock).toHaveBeenCalledTimes(1) // no in-request retry against a sick provider
    })
  })

  describe('the JSON-RPC envelope it hands back', () => {
    it('echoes the caller id when the upstream reply carries none', async () => {
      rpcResponse = { result: 5 }
      bodyToReturn = { method: 'getBalance', params: ['w'], id: 'req-77' }
      expect(await rpc(fakeEvent())).toEqual({ jsonrpc: '2.0', id: 'req-77', result: 5 })

      // `?? 1`, not `|| 1`: a falsy-but-present id survives.
      bodyToReturn = { method: 'getBalance', params: ['w'], id: 0 }
      expect(await rpc(fakeEvent())).toMatchObject({ id: 0 })

      bodyToReturn = { method: 'getBalance', params: ['w'] }
      expect(await rpc(fakeEvent())).toMatchObject({ id: 1 })
    })

    it('echoes the request id even though a real upstream envelope carries its own', async () => {
      // solanaRpc returns the parsed body verbatim, which from a real Solana endpoint
      // always includes `id: 1` (the id solanaRpc hardcodes outbound). The route used to
      // spread that LAST, so the client always saw 1 — and web3.js, which matches the
      // string id it sent, rejected every reply ("union of type | type"), breaking the
      // DAO join's memo proof and checkout's reads. Fixed: the caller's id wins.
      rpcResponse = { jsonrpc: '2.0', id: 1, result: 5 }
      bodyToReturn = { method: 'getBalance', params: ['w'], id: 'req-77' }
      expect(await rpc(fakeEvent())).toEqual({ jsonrpc: '2.0', id: 'req-77', result: 5 })
    })

    it('cannot be talked into a different protocol version by the caller', async () => {
      rpcResponse = { result: 5 }
      bodyToReturn = { method: 'getVersion', params: [], jsonrpc: '1.0' }
      expect(await rpc(fakeEvent())).toMatchObject({ jsonrpc: '2.0' })
      expect(sentRequest().body.jsonrpc).toBe('2.0')
    })

    it('builds the envelope from the upstream reply only — the caller cannot forge one', async () => {
      // The body is read for three fields (method, params, id) and spread nowhere. A
      // caller who could paste `result` into the response would be able to hand the
      // checkout dialog a blockhash or a balance the chain never returned.
      rpcResponse = { result: 'from-upstream' }
      bodyToReturn = {
        method: 'getBalance',
        params: ['w'],
        id: 3,
        result: 'FORGED',
        error: { code: -1, message: 'FORGED' },
        rpcUrl: 'https://evil.test'
      }
      const res = await rpc(fakeEvent())
      expect(res).toEqual({ jsonrpc: '2.0', id: 3, result: 'from-upstream' })
      // Exactly the envelope, nothing more: no settings object, no echoed request.
      expect(Object.keys(res).sort()).toEqual(['id', 'jsonrpc', 'result'])
      expect(res.error).toBeUndefined()
    })
  })
})
