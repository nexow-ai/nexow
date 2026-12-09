// @vitest-environment node
//
// Unit tests for the auto-naming proxy `server/api/widgets/title.post.ts`.
// Mirrors the harness in generate.post.test.ts: the handler relies on Nitro
// auto-imports we shim onto globalThis, `useRuntimeConfig` is imported from
// `#app/nuxt` (mocked), and `@anthropic-ai/sdk` is mocked so no key/network is
// needed.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { TITLE_MODEL } from '~/codegen/titleContract'

// ---- Nuxt runtime-config mock -----------------------------------------------
const cfgState = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, unknown> }))
vi.mock('#app/nuxt', () => ({
  useRuntimeConfig: () => cfgState.runtimeConfig
}))

const auth = vi.hoisted(() => ({ userId: 'user-1' as string | null }))
vi.mock('~~/server/utils/requestUser', async () =>
  (await import('./requestUserMock')).withRequireUserId({ requestUserId: async () => auth.userId }))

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
const sdkState = vi.hoisted(() => ({
  ctorArgs: undefined as unknown,
  createArgs: undefined as unknown,
  // Default reply; tests override per case.
  response: { content: [{ type: 'text', text: 'BTC Candles' }] } as unknown
}))

const createFn = vi.fn(async (args: unknown) => {
  sdkState.createArgs = args
  return sdkState.response
})

vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    messages: { create: typeof createFn }
    constructor(args: unknown) {
      sdkState.ctorArgs = args
      this.messages = { create: createFn }
    }
  }
  return { default: FakeAnthropic }
})

// ---- Nitro auto-import shims -------------------------------------------------
let bodyToReturn: unknown
beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
})

type Handler = (event: unknown) => Promise<{ title: string }>
let handler: Handler
beforeAll(async () => {
  const mod = await import('~~/server/api/widgets/title.post')
  handler = mod.default as unknown as Handler
})

beforeEach(() => {
  cfgState.runtimeConfig = { openrouterApiKey: 'sk-test-key' }
  bodyToReturn = { prompt: 'a btc candlestick chart' }
  sdkState.ctorArgs = undefined
  sdkState.createArgs = undefined
  sdkState.response = { content: [{ type: 'text', text: 'BTC Candles' }] }
  createFn.mockClear()
  delete process.env.NUXT_OPENROUTER_API_KEY
})

const fakeEvent = () => ({}) as unknown

describe('POST /api/widgets/title', () => {
  it('rejects with 500 when no API key is configured', async () => {
    cfgState.runtimeConfig = {}
    await expect(handler(fakeEvent())).rejects.toMatchObject({ statusCode: 500 })
  })

  it('rejects with 400 when the prompt is missing or blank', async () => {
    bodyToReturn = { prompt: '   ' }
    await expect(handler(fakeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Missing prompt'
    })
    expect(createFn).not.toHaveBeenCalled()
  })

  it('builds a small-model request and returns the title text', async () => {
    const result = await handler(fakeEvent())
    expect(sdkState.ctorArgs).toMatchObject({ authToken: 'sk-test-key' })
    const args = sdkState.createArgs as { model: string; messages: { role: string; content: string }[] }
    expect(args.model).toBe(TITLE_MODEL)
    expect(args.messages[0]).toMatchObject({ role: 'user', content: 'a btc candlestick chart' })
    expect(result).toEqual({ title: 'BTC Candles' })
  })

  it('turns thinking off, so the small budget is spent on the name', async () => {
    // Haiku 5.5 thinks by default; on a 64-token budget that left no text, and every
    // widget fell back to its prompt's own words ("Hazme Un Contador De Clics").
    await handler(fakeEvent())
    expect((sdkState.createArgs as { thinking?: unknown }).thinking).toEqual({ type: 'disabled' })
  })

  it('returns the camelCase token usage alongside the title when the SDK reports it', async () => {
    sdkState.response = {
      content: [{ type: 'text', text: 'BTC Candles' }],
      usage: { input_tokens: 40, output_tokens: 8, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    }
    const result = await handler(fakeEvent())
    expect(result).toEqual({
      title: 'BTC Candles',
      usage: { inputTokens: 40, outputTokens: 8, cacheReadTokens: 0, cacheWriteTokens: 0 }
    })
  })

  it('sanitizes surrounding quotes, extra lines, and trailing punctuation', async () => {
    sdkState.response = { content: [{ type: 'text', text: '"BTC Price Chart."\nignored second line' }] }
    const result = await handler(fakeEvent())
    expect(result).toEqual({ title: 'BTC Price Chart' })
  })

  it('falls back to NUXT_OPENROUTER_API_KEY env when runtimeConfig has none', async () => {
    cfgState.runtimeConfig = {}
    process.env.NUXT_OPENROUTER_API_KEY = 'sk-env-key'
    await handler(fakeEvent())
    expect(sdkState.ctorArgs).toMatchObject({ authToken: 'sk-env-key' })
  })
})
