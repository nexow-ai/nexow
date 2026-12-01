// The Copilot request shape is generation-sensitive: the adaptive models (Opus 4.8,
// Sonnet 5, Fable 5) and Haiku 4.5 disagree on every reasoning knob, and sending the
// wrong one is a hard 400 rather than a silent downgrade. These lock the matrix in.
import { describe, expect, it } from 'vitest'
import {
  COPILOT_MAX_TOKENS,
  copilotContextLimit,
  copilotTuningFor,
  buildCopilotSystemPrompt,
  isAdaptiveCopilotModel,
  type CopilotReasoningLevel
} from '../../app/copilot/copilotContract'
import { nexowModels } from '../../app/ai/models'

const LEVELS: CopilotReasoningLevel[] = ['fast', 'balanced', 'deep']
const ADAPTIVE = nexowModels('text').filter((m) => isAdaptiveCopilotModel(m.id)).map((m) => m.id)

describe('widget view guidance', () => {
  it('teaches explicit tile states separately from title-only collapse and minimizing', () => {
    const prompt = buildCopilotSystemPrompt({ app: true })
    expect(prompt).toContain('collapse_to_tile parks a canvas widget as an icon square')
    expect(prompt).toContain('expand_from_tile restores its previous size')
    expect(prompt).toContain('collapse / expand instead hide or show the body as a title-only strip')
    expect(prompt).toContain('minimize shrinks the window')
    expect(prompt).toContain('never require rewriting widget code')
    expect(buildCopilotSystemPrompt({ app: false })).not.toContain('collapse_to_tile')
  })
})

describe('copilotTuningFor', () => {
  it('never sends temperature — the models reject a non-default one', () => {
    for (const m of nexowModels('text')) {
      for (const level of LEVELS) {
        expect(copilotTuningFor(m.id, level)).not.toHaveProperty('temperature')
      }
    }
  })

  describe('adaptive models', () => {
    it.each(ADAPTIVE)('%s: adaptive thinking + effort, summarized so it streams', (model) => {
      expect(copilotTuningFor(model, 'balanced')).toEqual({
        thinking: { type: 'adaptive', display: 'summarized' },
        outputConfig: { effort: 'medium' }
      })
      expect(copilotTuningFor(model, 'deep').outputConfig).toEqual({ effort: 'high' })
    })

    it.each(ADAPTIVE)('%s: fast drops thinking but keeps low effort', (model) => {
      expect(copilotTuningFor(model, 'fast')).toEqual({ outputConfig: { effort: 'low' } })
    })
  })

  describe('Haiku 4.5 (pre-adaptive)', () => {
    it('never sends effort — the model rejects it outright', () => {
      for (const level of LEVELS) {
        expect(copilotTuningFor('claude-haiku-4-5', level).outputConfig).toBeUndefined()
      }
    })

    it('uses the older fixed budget, under max_tokens and with no display field', () => {
      const balanced = copilotTuningFor('claude-haiku-4-5', 'balanced').thinking!
      const deep = copilotTuningFor('claude-haiku-4-5', 'deep').thinking!

      expect(balanced.type).toBe('enabled')
      expect(balanced).not.toHaveProperty('display')
      expect(deep.budget_tokens as number).toBeGreaterThan(balanced.budget_tokens as number)
      // The API requires budget_tokens < max_tokens.
      expect(deep.budget_tokens as number).toBeLessThan(COPILOT_MAX_TOKENS)
    })

    it('sends nothing at all on fast', () => {
      expect(copilotTuningFor('claude-haiku-4-5', 'fast')).toEqual({})
    })
  })

  it('treats an unknown model as the current generation', () => {
    expect(isAdaptiveCopilotModel('claude-something-new')).toBe(true)
  })
})

describe('copilot context helpers', () => {
  it('maps every offered model to a context limit', () => {
    for (const m of nexowModels('text')) {
      expect(copilotContextLimit(m.id)).toBeGreaterThan(0)
    }
  })

  it('falls back for unknown models', () => {
    expect(copilotContextLimit('claude-unknown')).toBe(200_000)
  })
})
