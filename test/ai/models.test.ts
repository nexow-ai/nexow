// @vitest-environment node
// The shared model catalog and the OpenRouter-based credit maths: refs, legacy ids,
// the USD → credits peg, and the live-pricing conversion the server merges hourly.
import { describe, expect, it } from 'vitest'
import { DEFAULT_MODELS, normalizeModelId, parseModelRef, resolveNexowModel } from '~/ai/models'
import { creditsFor, creditsForCostUsd, rateFor } from '~/codegen/credits'
import { compatClient, BUILDER_PROVIDERS } from '~/codegen/builderProviders'
import { openrouterRates } from '~~/server/utils/platformAi'

describe('model refs', () => {
  it('splits on the first colon and treats bare ids as platform models', () => {
    expect(parseModelRef('nexow:anthropic/claude-haiku-5.5')).toEqual({ source: 'nexow', model: 'anthropic/claude-haiku-5.5' })
    expect(parseModelRef('openrouter:qwen/qwen3:free')).toEqual({ source: 'openrouter', model: 'qwen/qwen3:free' })
    expect(parseModelRef('claude-opus-5-5')).toEqual({ source: 'nexow', model: 'anthropic/claude-opus-5.5' })
  })

  it('maps legacy Claude ids to the slug, or to the same family when retired', () => {
    expect(normalizeModelId('claude-sonnet-5-5')).toBe('anthropic/claude-sonnet-5.5')
    expect(normalizeModelId('claude-haiku-4-5-20251001')).toBe('anthropic/claude-haiku-5.5')
    expect(normalizeModelId('claude-sonnet-4-6')).toBe('anthropic/claude-sonnet-5.5')
    expect(normalizeModelId('moonshotai/kimi-k2.6')).toBe('moonshotai/kimi-k2.6')
    expect(resolveNexowModel('not-a-model')).toBe(DEFAULT_MODELS.text)
    expect(resolveNexowModel('google/veo-3.1-lite', 'video')).toBe('google/veo-3.1-lite')
  })
})

describe('credits from OpenRouter accounting', () => {
  it('keeps the peg: 1 credit = $0.00075 of provider cost, rounded up', () => {
    expect(creditsForCostUsd(0.00075)).toBe(1)
    expect(creditsForCostUsd(0.075)).toBe(100)
    expect(creditsForCostUsd(0.0001)).toBe(1)
    expect(creditsForCostUsd(0)).toBe(0)
  })

  it('prices a response by its reported cost first, tokens second', () => {
    const usage = { inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 }
    expect(creditsFor({ ...usage, costUsd: 0.075 }, 'anthropic/claude-haiku-5.5')).toBe(100)
    // Haiku 5.5: $0.10 in + $0.50 out per MTok → $0.0006 → 1 credit.
    expect(creditsFor(usage, 'anthropic/claude-haiku-5.5')).toBe(1)
  })

  it('doubles the rate of a fast-mode billing id and never under-prices an unknown model', () => {
    expect(rateFor('anthropic/claude-opus-5.5:fast').output).toBe(rateFor('anthropic/claude-opus-5.5').output * 2)
    expect(rateFor('someone/unknown').output).toBeGreaterThanOrEqual(rateFor('anthropic/claude-opus-5.5').output)
  })

  it('converts /models pricing (USD per token) to cents per MTok', () => {
    const rates = openrouterRates([
      { id: 'a/with-cache', pricing: { prompt: '0.000001', completion: '0.000005', input_cache_read: '0.0000001', input_cache_write: '0.00000125' } },
      { id: 'b/no-cache', pricing: { prompt: '0.0000002', completion: '0.0000008' } },
      { id: 'c/bad', pricing: { prompt: 'x', completion: '1' } }
    ])
    expect(rates['a/with-cache']).toEqual({ input: 100, output: 500, cacheRead: 10, cacheWrite: 125 })
    expect(rates['b/no-cache']).toEqual({ input: 20, output: 80, cacheRead: 20, cacheWrite: 20 })
    expect(rates['c/bad']).toBeUndefined()
  })
})

describe('compatClient over OpenRouter', () => {
  function capture() {
    const sent: Record<string, unknown>[] = []
    const surface = { create: async (p: Record<string, unknown>) => { sent.push(p); return {} }, stream: (p: Record<string, unknown>) => { sent.push(p); return {} } }
    return { sent, inner: { messages: surface } }
  }

  it('passes Claude extensions through but drops betas and string fallbacks', async () => {
    const { sent, inner } = capture()
    await compatClient(inner, BUILDER_PROVIDERS.openrouter).messages.create({
      model: 'anthropic/claude-sonnet-5.5', max_tokens: 10, thinking: { type: 'adaptive' }, speed: 'fast', betas: ['x'], fallbacks: 'default', messages: []
    })
    expect(sent[0]).toEqual({ model: 'anthropic/claude-sonnet-5.5', max_tokens: 10, thinking: { type: 'adaptive' }, speed: 'fast', messages: [] })
  })

  it('sanitises other models and keeps each request on its own model', async () => {
    const { sent, inner } = capture()
    await compatClient(inner, BUILDER_PROVIDERS.openrouter).messages.create({ model: 'moonshotai/kimi-k2.6', max_tokens: 10, thinking: { type: 'adaptive' }, messages: [] })
    expect(sent[0]).toEqual({ model: 'moonshotai/kimi-k2.6', max_tokens: 10, messages: [] })
  })

  it("maps catalog slugs to the Claude API's own ids on a native key", async () => {
    const { sent, inner } = capture()
    await compatClient(inner, BUILDER_PROVIDERS.anthropic).messages.create({ model: 'anthropic/claude-haiku-5.5', max_tokens: 1, messages: [] })
    expect(sent[0]!.model).toBe('claude-haiku-5-5')
  })
})
