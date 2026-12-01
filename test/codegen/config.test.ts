// @vitest-environment node
// The codegen request shape is generation-sensitive: Haiku 4.5 predates adaptive
// thinking and `output_config.effort`, and sending either is a hard 400 rather than a
// silent downgrade. Both request builders (useAnthropicStream, widgetToolLoop) route
// their tuning through these, so the matrix is locked in here.
import { describe, it, expect } from 'vitest'
import {
  CODEGEN_MAX_TOKENS,
  CODEGEN_THINKING_BUDGET,
  DEFAULT_CODEGEN_MODEL,
  SERVER_FALLBACK_BETA,
  buildJobReasoning, buildTurnEffort,
  codegenMinOutputTokens,
  isAdaptiveCodegenModel,
  turnModel,
  normalizeEffort,
  normalizeThinking,
  quietThinkingParams,
  serverFallbackParams
} from '~/codegen/config'
import { isNexowModel, nexowModels } from '~/ai/models'

const ADAPTIVE = nexowModels('text').filter((m) => isAdaptiveCodegenModel(m.id)).map((m) => m.id)

describe('normalizeThinking', () => {
  it('is off unless the flag is set, on every model', () => {
    for (const m of nexowModels('text')) {
      expect(normalizeThinking(false, m.id)).toBeUndefined()
      expect(normalizeThinking(undefined, m.id)).toBeUndefined()
    }
  })

  it.each(ADAPTIVE)('%s: adaptive + summarized, so the activity feed has text', (model) => {
    expect(normalizeThinking(true, model)).toEqual({ type: 'adaptive', display: 'summarized' })
  })

  it('Haiku 4.5: the older fixed budget, no display field', () => {
    const thinking = normalizeThinking(true, 'anthropic/claude-haiku-4.5')
    expect(thinking).toEqual({ type: 'enabled', budget_tokens: CODEGEN_THINKING_BUDGET })
    expect(thinking).not.toHaveProperty('display')
    // The API requires budget_tokens < max_tokens.
    expect(CODEGEN_THINKING_BUDGET).toBeLessThan(CODEGEN_MAX_TOKENS)
  })
})

describe('normalizeEffort', () => {
  it.each(ADAPTIVE)('%s: passes effort through', (model) => {
    expect(normalizeEffort('high', model)).toBe('high')
    expect(normalizeEffort(undefined, model)).toBeUndefined()
  })

  it('Haiku 4.5: drops effort — the model rejects it outright', () => {
    expect(normalizeEffort('high', 'anthropic/claude-haiku-4.5')).toBeUndefined()
  })
})

describe('isAdaptiveCodegenModel', () => {
  it('treats an unknown model as the current generation', () => {
    expect(isAdaptiveCodegenModel('claude-something-new')).toBe(true)
  })
})

describe('codegenMinOutputTokens — the floor a credit gate refuses below', () => {
  it.each(nexowModels('text').map((m) => m.id))('%s: leaves room for an answer past the thinking', (model) => {
    const floor = codegenMinOutputTokens(model, true)
    const thinking = normalizeThinking(true, model)
    // Pre-adaptive models carry an explicit budget; adaptive ones have none (0 headroom).
    const budget = thinking && 'budget_tokens' in thinking ? thinking.budget_tokens : 0
    expect(floor).toBeGreaterThan(budget)
    expect(floor).toBeLessThan(CODEGEN_MAX_TOKENS)
    // Thinking off needs no reasoning headroom, so the floor is lower — but never zero:
    // a gate that grants a 1-token budget produces a one-word reply, billed in full.
    const fast = codegenMinOutputTokens(model, false)
    expect(fast).toBeGreaterThan(0)
    expect(fast).toBeLessThanOrEqual(floor)
  })
})

describe('turnModel', () => {
  it('runs Turbo on the fast model, billed under its own id, whatever was picked', () => {
    expect(turnModel('anthropic/claude-sonnet-4.6', 'fast')).toEqual({ model: 'anthropic/claude-opus-5.5', billingModel: 'anthropic/claude-opus-5.5:fast', speed: 'fast' })
    expect(turnModel('anthropic/claude-sonnet-4.6', undefined)).toEqual({ model: 'anthropic/claude-sonnet-4.6', billingModel: 'anthropic/claude-sonnet-4.6' })
    // Anything but the exact word is standard speed — the body comes from the browser.
    expect(turnModel('anthropic/claude-sonnet-4.6', 'FAST').speed).toBeUndefined()
  })

  it('never treats an always-thinking model as able to run without reasoning room', () => {
    expect(codegenMinOutputTokens('anthropic/claude-opus-5.5', false)).toBeGreaterThanOrEqual(1024)
  })
})

describe('buildTurnEffort', () => {
  it('runs a balanced turn at medium, a deep one at high, and a fast one at nothing', () => {
    expect(buildTurnEffort({})).toBe('medium')
    expect(buildTurnEffort({ deep: true })).toBe('high')
    expect(buildTurnEffort({ fast: true })).toBeUndefined()
  })
})

describe('buildJobReasoning', () => {
  it('thinks at the same effort the generate route and the pre-warms use', () => {
    expect(buildJobReasoning({}, 'anthropic/claude-sonnet-4.6')).toEqual({ thinking: true, effort: 'medium' })
    expect(buildJobReasoning({ deep: true }, 'anthropic/claude-sonnet-4.6')).toEqual({ thinking: true, effort: 'high' })
  })

  it('runs the lighter retry without thinking — effort low alone still overran the clock', () => {
    expect(buildJobReasoning({ lite: true }, 'anthropic/claude-sonnet-4.6')).toEqual({ thinking: false, effort: 'low' })
  })

  it('keeps thinking on a model that cannot switch it off, at effort low', () => {
    expect(buildJobReasoning({ lite: true }, 'anthropic/claude-opus-5.5')).toEqual({ thinking: true, effort: 'low' })
    expect(buildJobReasoning({ lite: true }, 'anthropic/claude-sonnet-5.5')).toEqual({ thinking: true, effort: 'low' })
  })

  it('never thinks on a fast turn', () => {
    expect(buildJobReasoning({ fast: true }, 'anthropic/claude-sonnet-4.6')).toEqual({ thinking: false, effort: undefined })
  })
})

// Sonnet 5.5: disabled thinking is a 400 on it, leaving `thinking` out still thinks,
// and it can decline a turn.
describe('the default model', () => {
  it('is one the picker offers, so a saved pick and the default validate the same way', () => {
    expect(DEFAULT_CODEGEN_MODEL).toBe('anthropic/claude-haiku-5.5')
    expect(isNexowModel(DEFAULT_CODEGEN_MODEL)).toBe(true)
  })

  it('runs a no-thinking call at effort low where thinking cannot be switched off', () => {
    expect(quietThinkingParams('anthropic/claude-sonnet-5.5')).toEqual({ output_config: { effort: 'low' } })
    expect(quietThinkingParams('anthropic/claude-opus-5.5')).toEqual({ output_config: { effort: 'low' } })
    // Leaving thinking out IS off on the older models: nothing to add.
    expect(quietThinkingParams('anthropic/claude-sonnet-4.6')).toEqual({})
    expect(quietThinkingParams('anthropic/claude-haiku-4.5')).toEqual({})
  })

  it('asks for the server-side refusal fallback only on the model that takes the default form', () => {
    expect(serverFallbackParams('anthropic/claude-sonnet-5.5')).toEqual({ fallbacks: 'default', betas: [SERVER_FALLBACK_BETA] })
    expect(SERVER_FALLBACK_BETA).toBe('server-side-fallback-2026-07-01')
    expect(serverFallbackParams('anthropic/claude-sonnet-4.6')).toEqual({})
  })

  it('reserves room for thinking in the smallest turn it will start', () => {
    expect(codegenMinOutputTokens('anthropic/claude-sonnet-5.5', false)).toBeGreaterThanOrEqual(1024)
  })
})
