// @vitest-environment node
//
// The agents platform transport (server/api/agents/stream.post.ts) — the thin
// NDJSON per-round proxy behind the interactive agent loop. The properties:
//
//   * the model allow-list holds (a body can't pin an arbitrary model);
//   * raw Anthropic stream events are forwarded verbatim, then a `__final` frame;
//   * credits are gated as kind 'agent' on the agents route (not Copilot's), and
//     settled BEFORE the stream closes;
//   * client tool defs pass through to the SDK request untouched.
//
// Harness mirrors title.post.test.ts: auto-import shims on globalThis, mocked
// runtime config, credit gate and Anthropic SDK.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

const cfgState = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, unknown> }))
vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => cfgState.runtimeConfig }))

const gateState = vi.hoisted(() => ({
  opened: [] as Record<string, unknown>[],
  finished: [] as Record<string, unknown>[]
}))
vi.mock('~~/server/utils/billing/credits', () => ({
  estimateTokens: (chars: number) => Math.ceil(Math.max(0, chars) / 3.5),
  openCreditGate: vi.fn(async (_event: unknown, opts: Record<string, unknown>) => {
    gateState.opened.push(opts)
    return {
      userId: 'user-1',
      holdId: 'hold-1',
      granted: 999_999,
      cappedMaxTokens: opts.maxTokens as number,
      finish: vi.fn(async (args: Record<string, unknown>) => {
        gateState.finished.push(args)
      })
    }
  })
}))

const sdkState = vi.hoisted(() => ({
  streamArgs: undefined as Record<string, unknown> | undefined,
  events: [] as unknown[],
  final: {} as Record<string, unknown>
}))
vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    messages = {
      stream: (args: Record<string, unknown>) => {
        sdkState.streamArgs = args
        return {
          async *[Symbol.asyncIterator]() {
            for (const ev of sdkState.events) yield ev
          },
          finalMessage: async () => sdkState.final
        }
      }
    }
  }
  return { default: FakeAnthropic }
})

let bodyToReturn: unknown
beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.setHeader = vi.fn()
})

type Handler = (event: unknown) => Promise<ReadableStream<Uint8Array>>
let handler: Handler
beforeAll(async () => {
  const mod = await import('~~/server/api/agents/stream.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  cfgState.runtimeConfig = { anthropicApiKey: 'sk-test' }
  gateState.opened = []
  gateState.finished = []
  sdkState.streamArgs = undefined
  sdkState.events = [
    { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } }
  ]
  sdkState.final = {
    content: [{ type: 'text', text: 'hi' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 10, output_tokens: 2 }
  }
  bodyToReturn = { model: 'claude-sonnet-5', messages: [{ role: 'user', content: 'hello' }] }
  delete process.env.ANTHROPIC_API_KEY
})

const fakeEvent = () => ({}) as unknown

async function readNdjson(stream: ReadableStream<Uint8Array>): Promise<Record<string, unknown>[]> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
  }
  buf += decoder.decode()
  return buf.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
}

describe('POST /api/agents/stream', () => {
  it('rejects with 400 when messages are missing', async () => {
    bodyToReturn = { model: 'claude-sonnet-5' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 400 })
    expect(gateState.opened).toHaveLength(0)
  })

  it('replaces a model outside the agents allow-list with the default', async () => {
    bodyToReturn = { model: 'gpt-4', messages: [{ role: 'user', content: 'x' }] }
    await readNdjson(await handler(fakeEvent()))
    expect(sdkState.streamArgs?.model).toBe('claude-sonnet-5')
  })

  it('forwards raw events + a __final frame, gating credits as kind agent', async () => {
    const lines = await readNdjson(await handler(fakeEvent()))
    expect(lines[0]).toMatchObject({ type: 'content_block_start' })
    expect(lines[1]).toMatchObject({ type: 'content_block_delta' })
    const final = lines[lines.length - 1]!
    expect(final.type).toBe('__final')
    expect((final.message as { stop_reason: string }).stop_reason).toBe('end_turn')

    expect(gateState.opened[0]).toMatchObject({ kind: 'agent', route: '/api/agents/stream', rounds: 1 })
    // Settled with the REAL usage before the stream closed.
    expect(gateState.finished).toHaveLength(1)
    expect((gateState.finished[0]!.usage as { inputTokens: number }).inputTokens).toBe(10)
  })

  it('passes client tool defs through to the SDK request untouched', async () => {
    const tools = [
      { name: 'memory_read', description: 'd', input_schema: { type: 'object', properties: {} } },
      { type: 'web_search_20260209', name: 'web_search', max_uses: 5, allowed_callers: ['direct'] }
    ]
    bodyToReturn = { model: 'claude-sonnet-5', messages: [{ role: 'user', content: 'x' }], tools }
    await readNdjson(await handler(fakeEvent()))
    expect(sdkState.streamArgs?.tools).toEqual(tools)
  })

  it('fills in `allowed_callers: [direct]` on a bare web_search spec (stale bundle ⇒ Haiku 400 otherwise)', async () => {
    const memoryRead = { name: 'memory_read', description: 'd', input_schema: { type: 'object', properties: {} } }
    bodyToReturn = {
      model: 'claude-sonnet-5',
      messages: [{ role: 'user', content: 'x' }],
      tools: [memoryRead, { type: 'web_search_20260209', name: 'web_search', max_uses: 5 }]
    }
    await readNdjson(await handler(fakeEvent()))
    expect(sdkState.streamArgs?.tools).toEqual([
      memoryRead,
      { type: 'web_search_20260209', name: 'web_search', max_uses: 5, allowed_callers: ['direct'] }
    ])
  })

  it('rejects with 500 when no API key is configured', async () => {
    cfgState.runtimeConfig = {}
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 500 })
  })
})
