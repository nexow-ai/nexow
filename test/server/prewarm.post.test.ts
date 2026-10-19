// @vitest-environment node
//
// Unit tests for the cache pre-warm proxy `server/api/widgets/prewarm.post.ts`.
// Same harness as title.post.test.ts: Nitro auto-imports shimmed onto globalThis,
// runtime config and the credit gate mocked, `@anthropic-ai/sdk` faked.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { WIDGET_CHAT_SYSTEM } from '~/codegen/widgetPrompt'
import { WEB_SEARCH_TOOL, WIDGET_CHAT_TOOLS, widgetPrewarmRequest, widgetRequestBase } from '~/codegen/widgetToolLoop'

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
  cfgState.runtimeConfig = { anthropicApiKey: 'sk-test-key' }
  bodyToReturn = { stable: 'capability cards…', model: 'claude-sonnet-4-6', fast: false, deep: false, webSearch: true }
  sdkState.createArgs = undefined
  sdkState.fail = false
  gateState.finish = []
  createFn.mockClear()
  delete process.env.ANTHROPIC_API_KEY
})

describe('POST /api/widgets/prewarm', () => {
  it('sends the prefix /api/widgets/generate sends for that turn, with max_tokens 0', async () => {
    await handler({})
    const turn = widgetRequestBase({
      model: 'claude-sonnet-4-6',
      thinking: true,
      system: WIDGET_CHAT_SYSTEM,
      tools: WIDGET_CHAT_TOOLS,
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
})
