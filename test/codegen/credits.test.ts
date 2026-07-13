// @vitest-environment node
//
// Pure-logic coverage for credit accounting: the cost→credit conversion (peg + ceil,
// so we never under-charge), model-id normalisation (dated title model, unknown-model
// fail-safe), worst-case reservation sizing, and the balance→max-tokens cap that keeps a
// low-balance generation from overspending.

import { describe, it, expect } from 'vitest'
import {
  MODEL_RATES,
  rateFor,
  creditsFor,
  reserveEstimate,
  affordableMaxTokens,
  minReserve,
  aiTransportError,
  AiUnavailableError,
  MIN_OUTPUT_TOKENS
} from '~/codegen/credits'
import { CODEGEN_MAX_TOKENS } from '~/codegen/config'
import type { TokenUsage } from '~/codegen/usage'

const u = (p: Partial<TokenUsage>): TokenUsage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  ...p
})

describe('creditsFor — the peg (1 credit = 1 Sonnet output token)', () => {
  it('prices a Sonnet output token at exactly 1 credit', () => {
    expect(creditsFor(u({ outputTokens: 1500 }), 'claude-sonnet-4-6')).toBe(1500)
  })
  it('prices Sonnet input at 0.2 credits/token', () => {
    expect(creditsFor(u({ inputTokens: 1000 }), 'claude-sonnet-4-6')).toBe(200)
  })
  it('prices Opus output ~1.667× Sonnet (cost-normalised)', () => {
    // 3 output tokens × 25e-6 × (1/15e-6) = 5.0
    expect(creditsFor(u({ outputTokens: 3 }), 'claude-opus-4-8')).toBe(5)
  })
  it('prices Haiku output ~0.333× Sonnet', () => {
    // 3 output tokens × 5e-6 × (1/15e-6) = 1.0
    expect(creditsFor(u({ outputTokens: 3 }), 'claude-haiku-4-5')).toBe(1)
  })
  it('ceils so a sub-credit generation still charges ≥ 1 (never under-charges)', () => {
    expect(creditsFor(u({ inputTokens: 1 }), 'claude-haiku-4-5')).toBe(1)
    expect(creditsFor(u({}), 'claude-sonnet-4-6')).toBe(0) // truly zero usage → 0
  })
})

describe('rateFor — model-id normalisation', () => {
  it('maps the dated title model to the Haiku rate', () => {
    expect(rateFor('claude-haiku-4-5-20251001')).toBe(MODEL_RATES['claude-haiku-4-5'])
  })
  it('falls back to the most-expensive rate for an unknown model', () => {
    expect(rateFor('some-future-model').output).toBe(MODEL_RATES['claude-opus-4-8']!.output)
  })
})

describe('reserveEstimate — worst-case hold', () => {
  const base = { model: 'claude-sonnet-4-6', maxTokens: CODEGEN_MAX_TOKENS, inputCap: 1000, rounds: 4 }
  it('soft reserve counts a single output turn (tool turns are silent)', () => {
    // 64000 output + 4000 input×0.2 + 1000 cacheWrite×0.25
    expect(reserveEstimate({ ...base, strict: false })).toBe(64000 + 800 + 250)
  })
  it('strict reserve counts every round of output and is strictly larger', () => {
    expect(reserveEstimate({ ...base, strict: true })).toBeGreaterThan(reserveEstimate({ ...base, strict: false }))
  })
})

describe('affordableMaxTokens — low-balance cap', () => {
  it('is capped at CODEGEN_MAX_TOKENS when the balance is ample', () => {
    expect(affordableMaxTokens('claude-sonnet-4-6', 10_000_000, 0)).toBe(CODEGEN_MAX_TOKENS)
  })
  it('buys ~grant output tokens on Sonnet (perTok = 1)', () => {
    expect(affordableMaxTokens('claude-sonnet-4-6', 5000, 0)).toBe(5000)
  })
  it('subtracts the reserved input portion before buying output', () => {
    expect(affordableMaxTokens('claude-sonnet-4-6', 5000, 1000)).toBe(4000)
  })
  it('never goes negative', () => {
    expect(affordableMaxTokens('claude-sonnet-4-6', 100, 1000)).toBe(0)
  })
})

describe('minReserve', () => {
  it('is a small positive floor (~MIN_OUTPUT_TOKENS of output)', () => {
    const m = minReserve('claude-sonnet-4-6', 1000)
    expect(m).toBeGreaterThanOrEqual(MIN_OUTPUT_TOKENS)
    expect(m).toBeLessThan(1000 + MIN_OUTPUT_TOKENS) // input cheap + small output
  })
})
