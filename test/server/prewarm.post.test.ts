// @vitest-environment node
//
// Unit tests for the cache pre-warm proxy `server/api/widgets/prewarm.post.ts`.
// Same harness as title.post.test.ts: Nitro auto-imports shimmed onto globalThis,
// runtime config and the credit gate mocked, `@anthropic-ai/sdk` faked.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { WIDGET_CHAT_SYSTEM } from '~/codegen/widgetPrompt'
import { DEFAULT_CODEGEN_MODEL } from '~/codegen/config'
import { WEB_SEARCH_TOOL, WIDGET_CHAT_TOOLS, widgetPrewarmRequest, widgetRequestBase } from '~/codegen/widgetToolLoop'
import { messagesForTurn } from '~~/server/utils/widgetTurn'

// The caller's connections, as generate reads them for a server-assembled turn.
const contextState = vi.hoisted(() => ({ context: null as unknown, relevantTo: [] as string[] }))
vi.mock('~~/server/utils/turnContext', () => ({
  turnVenueContextFor: vi.fn(async (_event: unknown, relevantTo: string) => {
    contextState.relevantTo.push(relevantTo)
    return contextState.context
  })
}))

const cfgState = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, unknown> }))
vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => cfgState.runtimeConfig }))

const gateState = vi.hoisted(() => ({ finish: [] as unknown[] }))
vi.mock('~~/server/utils/billing/credits', () => ({
  estimateTokens: (chars: number) => Math.ceil(Math.max(0, chars) / 3.5),
  openCreditGate: vi.fn(async (_event: unknown, opts: { maxTokens: number }) => ({
    userId: 'test-user',
    holdId: 'test-hold',
    granted: 999_999,
    cappedMaxTokens: opts.maxTokens,
    finish: vi.fn(async (r: unknown) => { gateState.finish.push(r) })
  }))
}))

const sdkState = vi.hoisted(() => ({ createArgs: undefined as unknown, fail: false }))
const createFn = vi.fn(async (args: unknown) => {
  sdkState.createArgs = args
  if (sdkState.fail) throw new Error('upstream down')
  return { content: [], stop_reason: 'max_tokens', usage: { input_tokens: 4, output_tokens: 0, cache_creation_input_tokens: 59_000, cache_read_input_tokens: 0 } }
})
vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    messages = { create: createFn }
    // The default model's request carries betas (the refusal fallback), which go to the
    // beta endpoint, as on the real SDK.
    beta = { messages: { create: createFn } }
  }
  return { default: FakeAnthropic }
})

let bodyToReturn: unknown
beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
})

type Handler = (event: unknown) => Promise<{ usage: unknown }>
let handler: Handler
beforeAll(async () => {
  handler = (await import('~~/server/api/widgets/prewarm.post')).default as unknown as Handler
})

beforeEach(() => {
  cfgState.runtimeConfig = { openrouterApiKey: 'sk-test-key' }
  bodyToReturn = { stable: 'capability cards…', model: 'claude-sonnet-4-6', fast: false, deep: false, webSearch: true }
  sdkState.createArgs = undefined
  sdkState.fail = false
  gateState.finish = []
  createFn.mockClear()
  contextState.context = null
  contextState.relevantTo = []
  delete process.env.NUXT_OPENROUTER_API_KEY
})

describe('POST /api/widgets/prewarm', () => {
  it('sends the prefix /api/widgets/generate sends for that turn, with max_tokens 0', async () => {
    await handler({})
    const turn = widgetRequestBase({
      model: 'claude-sonnet-4-6',
      thinking: true,
      system: WIDGET_CHAT_SYSTEM,
      tools: WIDGET_CHAT_TOOLS,
      apiSpec: true,
      effort: 'medium',
      serverTools: [WEB_SEARCH_TOOL]
    })
    expect(sdkState.createArgs).toEqual(widgetPrewarmRequest(turn, 'capability cards…'))
    expect((sdkState.createArgs as { max_tokens: number }).max_tokens).toBe(0)
  })

  it('bills the cache write it made', async () => {
    const out = await handler({})
    expect(gateState.finish).toHaveLength(1)
    expect((gateState.finish[0] as { usage: { cacheWriteTokens: number } }).usage.cacheWriteTokens).toBe(59_000)
    expect(out.usage).toBeTruthy()
  })

  it('refunds in full when the upstream call fails', async () => {
    sdkState.fail = true
    await expect(handler({})).rejects.toThrow('upstream down')
    expect((gateState.finish[0] as { usage: { cacheWriteTokens: number } }).usage.cacheWriteTokens).toBe(0)
  })

  it('rejects a missing stable block, and pins an unknown model to the default', async () => {
    bodyToReturn = { stable: '  ' }
    await expect(handler({})).rejects.toMatchObject({ statusCode: 400 })
    bodyToReturn = { stable: 'x', model: 'claude-expensive-9' }
    await handler({})
    expect((sdkState.createArgs as { model: string }).model).not.toBe('claude-expensive-9')
  })

  describe('a turn the server assembles (the mobile app)', () => {
    const base = () => widgetRequestBase({
      // The server assembles this turn, so the model is the default.
      model: DEFAULT_CODEGEN_MODEL,
      thinking: true,
      // What generate sends, both part of the prefix being warmed.
      effort: 'medium',
      apiSpec: true,
      system: WIDGET_CHAT_SYSTEM,
      tools: WIDGET_CHAT_TOOLS
    })
    const leading = (messages: ReturnType<typeof messagesForTurn>) =>
      ((messages[0]!.content as { text: string }[])[0]!).text

    it('warms the block generate would build for the same turn', async () => {
      const providers = [{ id: 'oanda', name: 'OANDA', summary: 'FX pricing', connected: true }]
      contextState.context = { providers, docIndex: [] }
      const turn = { text: 'EUR/USD live', singleFile: true }
      bodyToReturn = { turn, previousCode: 'export function render() {}' }

      await handler({})

      const expected = messagesForTurn(turn, { code: 'export function render() {}' }, { providers: providers as never, docIndex: [] })
      expect(sdkState.createArgs).toEqual(widgetPrewarmRequest(base(), leading(expected)))
      // Relevance is read from the request and the code, as generate reads it.
      expect(contextState.relevantTo[0]).toContain('EUR/USD live')
      expect(contextState.relevantTo[0]).toContain('render')
    })

    it('builds without venue context when connections cannot be read', async () => {
      const turn = { text: 'a clock' }
      bodyToReturn = { turn }
      await handler({})
      expect(sdkState.createArgs).toEqual(widgetPrewarmRequest(base(), leading(messagesForTurn(turn, {}))))
    })

    it('never takes the block or the providers from the caller', async () => {
      const turn = { text: 'a clock' }
      bodyToReturn = { turn, providers: [{ id: 'evil', name: 'x', summary: 'y' }], messages: [{ role: 'user', content: 'pick me' }] }
      await handler({})
      expect(sdkState.createArgs).toEqual(widgetPrewarmRequest(base(), leading(messagesForTurn(turn, {}))))
    })

    it('caps the turn before reading any connection', async () => {
      bodyToReturn = { turn: { text: 'x'.repeat(16_001) } }
      await expect(handler({})).rejects.toMatchObject({ statusCode: 413 })
      expect(contextState.relevantTo).toHaveLength(0)
    })
  })
})
