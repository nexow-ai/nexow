// @vitest-environment node
// The codegen request shape is generation-sensitive: Haiku 4.5 predates adaptive
// thinking and `output_config.effort`, and sending either is a hard 400 rather than a
// silent downgrade. Both request builders (useAnthropicStream, widgetToolLoop) route
// their tuning through these, so the matrix is locked in here.
import { describe, it, expect } from 'vitest'
import {
  CODEGEN_MAX_TOKENS,
  CODEGEN_MODELS,
  CODEGEN_THINKING_BUDGET,
  isAdaptiveCodegenModel,
  normalizeEffort,
  normalizeThinking
} from '~/codegen/config'

const ADAPTIVE = CODEGEN_MODELS.filter((m) => isAdaptiveCodegenModel(m.id)).map((m) => m.id)

describe('normalizeThinking', () => {
  it('is off unless the flag is set, on every model', () => {
    for (const m of CODEGEN_MODELS) {
      expect(normalizeThinking(false, m.id)).toBeUndefined()
      expect(normalizeThinking(undefined, m.id)).toBeUndefined()
    }
  })

  it.each(ADAPTIVE)('%s: adaptive + summarized, so the activity feed has text', (model) => {
    expect(normalizeThinking(true, model)).toEqual({ type: 'adaptive', display: 'summarized' })
  })

  it('Haiku 4.5: the older fixed budget, no display field', () => {
    const thinking = normalizeThinking(true, 'claude-haiku-4-5')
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
    expect(normalizeEffort('high', 'claude-haiku-4-5')).toBeUndefined()
  })
})

describe('isAdaptiveCodegenModel', () => {
  it('treats an unknown model as the current generation', () => {
    expect(isAdaptiveCodegenModel('claude-something-new')).toBe(true)
  })
})
