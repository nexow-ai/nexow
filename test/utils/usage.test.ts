// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  USAGE_MARKER,
  addUsage,
  answerTokens,
  coerceUsage,
  displayAnswerTokens,
  encodeUsageTrailer,
  formatDuration,
  formatTokens,
  splitUsageTrailer,
  totalTokens,
  usageForAnswerDisplay,
  usageFromMessage,
  zeroUsage,
  type TokenUsage
} from '~/codegen/usage'

const usage = (over: Partial<TokenUsage> = {}): TokenUsage => ({ ...zeroUsage(), ...over })

describe('usage arithmetic', () => {
  it('addUsage sums every bucket', () => {
    const a = usage({ inputTokens: 100, outputTokens: 50, cacheReadTokens: 5 })
    const b = usage({ inputTokens: 10, outputTokens: 5, cacheWriteTokens: 2 })
    expect(addUsage(a, b)).toEqual({ inputTokens: 110, outputTokens: 55, cacheReadTokens: 5, cacheWriteTokens: 2 })
  })

  it('totalTokens counts every bucket', () => {
    expect(totalTokens(usage({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 }))).toBe(10)
    expect(totalTokens(zeroUsage())).toBe(0)
  })
})

describe('answerTokens — the per-answer chip, not the prompt', () => {
  it('is the model-reported output, ignoring a ~120k prompt / cache prefix', () => {
    const hugePrompt = usage({
      inputTokens: 2_000,
      outputTokens: 80,
      cacheReadTokens: 118_000,
      cacheWriteTokens: 0
    })
    expect(totalTokens(hugePrompt)).toBe(120_080)
    expect(formatTokens(totalTokens(hugePrompt))).toBe('120.1k')
    expect(answerTokens(hugePrompt)).toBe(80)
    expect(displayAnswerTokens(hugePrompt, 'ok')).toBe(80)
    expect(formatTokens(answerTokens(hugePrompt))).toBe('80')
  })

  it('does not treat input or cache as the answer when output is missing', () => {
    expect(answerTokens(usage({ inputTokens: 120_000, cacheReadTokens: 80_000 }))).toBe(0)
    expect(answerTokens(null)).toBe(0)
    expect(answerTokens(undefined)).toBe(0)
  })

  it('falls back to a char-estimate of the ANSWER text, never the prompt', () => {
    const short = 'Hello — markets are quiet.'
    const promptSized = 'x'.repeat(120_000)
    expect(displayAnswerTokens(null, short)).toBeGreaterThan(0)
    expect(displayAnswerTokens(null, short)).toBeLessThan(50)
    expect(displayAnswerTokens(zeroUsage(), short)).toBeLessThan(50)
    // A 120k-char prompt must not become the fallback just because it is nearby.
    expect(displayAnswerTokens(null, short)).not.toBe(displayAnswerTokens(null, promptSized))
    expect(displayAnswerTokens(null, promptSized)).toBeGreaterThan(30_000)
  })

  it('stamps real usage when present, else an output-only estimate of the answer', () => {
    const real = usage({ inputTokens: 2_000, outputTokens: 80, cacheReadTokens: 118_000 })
    expect(usageForAnswerDisplay(real, 'ok')).toEqual(real)
    const estimated = usageForAnswerDisplay(null, 'Hello — markets are quiet.')
    expect(estimated?.inputTokens).toBe(0)
    expect(estimated?.cacheReadTokens).toBe(0)
    expect(estimated?.outputTokens).toBeGreaterThan(0)
    expect(estimated!.outputTokens).toBeLessThan(50)
    expect(usageForAnswerDisplay(null, '')).toBeUndefined()
  })
})

describe('usageFromMessage (Anthropic snake_case)', () => {
  it('maps the SDK usage fields, defaulting unknown/missing ones to 0', () => {
    expect(
      usageFromMessage({
        usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 5, cache_creation_input_tokens: 2 }
      })
    ).toEqual({ inputTokens: 100, outputTokens: 50, cacheReadTokens: 5, cacheWriteTokens: 2 })
    expect(usageFromMessage({ usage: { input_tokens: 7 } })).toEqual(usage({ inputTokens: 7 }))
  })

  it('returns null when the message carries no usage object', () => {
    expect(usageFromMessage({})).toBeNull()
    expect(usageFromMessage(null)).toBeNull()
    expect(usageFromMessage({ usage: 'nope' })).toBeNull()
  })

  it('drops negative/NaN counts to 0 instead of poisoning the totals', () => {
    expect(usageFromMessage({ usage: { input_tokens: -5, output_tokens: Number.NaN } })).toEqual(zeroUsage())
  })
})

describe('coerceUsage (our camelCase wire shape)', () => {
  it('accepts a valid non-zero shape and rejects empties/garbage', () => {
    expect(coerceUsage({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 })).toEqual(
      usage({ inputTokens: 10, outputTokens: 5 })
    )
    expect(coerceUsage({})).toBeNull() // all-zero — nothing to account
    expect(coerceUsage('x')).toBeNull()
    expect(coerceUsage(null)).toBeNull()
  })
})

describe('usage trailer protocol', () => {
  it('round-trips encode → split', () => {
    const u = usage({ inputTokens: 1200, outputTokens: 640, cacheReadTokens: 30, cacheWriteTokens: 8 })
    const buffer = `export code()${encodeUsageTrailer(u)}`
    expect(splitUsageTrailer(buffer)).toEqual({ text: 'export code()', usage: u })
  })

  it('passes trailer-less buffers through untouched', () => {
    expect(splitUsageTrailer('plain code')).toEqual({ text: 'plain code', usage: null })
  })

  it('keeps the text and drops the accounting on a garbled trailer', () => {
    expect(splitUsageTrailer(`code${USAGE_MARKER}{"inputTokens": 12`)).toEqual({ text: 'code', usage: null })
  })
})

describe('formatTokens', () => {
  it('formats compactly at each magnitude', () => {
    expect(formatTokens(0)).toBe('0')
    expect(formatTokens(850)).toBe('850')
    expect(formatTokens(12_400)).toBe('12.4k')
    expect(formatTokens(1_000)).toBe('1k') // trailing .0 trimmed
    expect(formatTokens(1_230_000)).toBe('1.2M')
  })
})

describe('formatDuration', () => {
  it('formats a turn at each magnitude', () => {
    expect(formatDuration(840)).toBe('840ms')
    expect(formatDuration(3_240)).toBe('3.2s')
    expect(formatDuration(5_000)).toBe('5s') // trailing .0 trimmed
    expect(formatDuration(65_000)).toBe('1m 05s') // seconds zero-padded
    expect(formatDuration(605_000)).toBe('10m 05s')
  })
})
