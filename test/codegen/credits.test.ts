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
  reserveBreakdown,
  affordableMaxTokens,
  minReserve,
  aiTransportError,
  aiFailureDetail,
  isProviderOutOfFunds,
  AiUnavailableError,
  MIN_OUTPUT_TOKENS,
  TOKENS_PER_CREDIT,
  CREDITS_PER_WIDGET_BUILD
} from '~/codegen/credits'
import { CODEGEN_MAX_TOKENS } from '~/codegen/config'
import { SIGNUP_BONUS_CREDITS } from '~/billing/plans'
import type { TokenUsage } from '~/codegen/usage'

const u = (p: Partial<TokenUsage>): TokenUsage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  ...p
})

describe('creditsFor — the peg (1 credit = 50 Sonnet output tokens)', () => {
  it('prices 50 Sonnet output tokens at exactly 1 credit', () => {
    expect(TOKENS_PER_CREDIT).toBe(50)
    expect(creditsFor(u({ outputTokens: 50 }), 'claude-sonnet-4-6')).toBe(1)
    expect(creditsFor(u({ outputTokens: 1500 }), 'claude-sonnet-4-6')).toBe(30)
  })
  it('prices Sonnet input at 0.004 credits/token (250 tokens per credit)', () => {
    expect(creditsFor(u({ inputTokens: 1000 }), 'claude-sonnet-4-6')).toBe(4)
  })
  it('prices Opus output ~1.667× Sonnet (cost-normalised)', () => {
    // 150 output tokens × 25e-6 / (50 × 15e-6) = 5.0
    expect(creditsFor(u({ outputTokens: 150 }), 'claude-opus-4-8')).toBe(5)
  })
  it('prices Haiku output ~0.333× Sonnet', () => {
    // 150 output tokens × 5e-6 / (50 × 15e-6) = 1.0
    expect(creditsFor(u({ outputTokens: 150 }), 'claude-haiku-4-5')).toBe(1)
  })
  it('ceils so a sub-credit generation still charges ≥ 1 (never under-charges)', () => {
    expect(creditsFor(u({ inputTokens: 1 }), 'claude-haiku-4-5')).toBe(1)
    expect(creditsFor(u({}), 'claude-sonnet-4-6')).toBe(0) // truly zero usage → 0
  })
  it('lands a real widget build around a thousand credits — the scale the grant is sized on', () => {
    // A first build turn on a fresh widget: ~100k prompt tokens written to the cache,
    // re-read over a few tool rounds, ~10k tokens of thinking + code. This is the turn
    // that used to cost ~60k one-token credits and emptied the welcome grant in two
    // conversations.
    const build = u({ cacheWriteTokens: 100_000, cacheReadTokens: 300_000, inputTokens: 10_000, outputTokens: 10_000 })
    const opus = creditsFor(build, 'claude-opus-5-5')
    const sonnet = creditsFor(build, 'claude-sonnet-4-6')
    expect(opus).toBeGreaterThan(600)
    expect(opus).toBeLessThan(1_500)
    expect(sonnet).toBeLessThan(opus)
    // ~a hundred such builds from the welcome grant.
    expect(Math.floor(SIGNUP_BONUS_CREDITS / opus)).toBeGreaterThanOrEqual(80)
    expect(opus).toBeLessThanOrEqual(CREDITS_PER_WIDGET_BUILD * 1.5)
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

// Cents per million tokens, as Anthropic's pricing page lists them (checked 2026-11-09).
describe('MODEL_RATES — the Sonnet line', () => {
  it('bills Sonnet 5 at its standard $2 / $10: the rise to $3 / $15 was called off', () => {
    expect(MODEL_RATES['claude-sonnet-5']).toEqual({ input: 200, output: 1000, cacheRead: 20, cacheWrite: 250 })
  })
  it('keeps Sonnet 5.5 apart from Sonnet 5: its cache hits are 0.05x input, not 0.1x', () => {
    expect(rateFor('claude-sonnet-5-5')).toEqual({ input: 200, output: 1000, cacheRead: 10, cacheWrite: 250 })
  })
})

describe('reserveBreakdown — worst-case hold', () => {
  const base = { model: 'claude-sonnet-4-6', maxTokens: CODEGEN_MAX_TOKENS, inputCap: 1000, rounds: 4 }
  it('soft reserve counts a single output turn (tool turns are silent)', () => {
    // 64000 output × 1500 / 75000 = 1280; input = ceil((1000 input×300 + 1000 cacheWrite×375
    // + 3000 cacheRead×30) / 75000) = ceil(10.2) = 11
    expect(reserveBreakdown({ ...base, strict: false }).total).toBe(1280 + 11)
  })
  it('strict reserve counts every round of output and is strictly larger', () => {
    expect(reserveBreakdown({ ...base, strict: true }).total)
      .toBeGreaterThan(reserveBreakdown({ ...base, strict: false }).total)
  })
  it('prices repeat rounds as cache reads, so more rounds cost far less than round 1', () => {
    // Every round re-sends the same cached prefix, so rounds 2..N are billed at the
    // cache-read rate (~0.1x input). Charging them at the full input rate is what
    // over-reserved a real widget turn ~3.4x and starved its output budget.
    const one = reserveBreakdown({ ...base, rounds: 1 }).input
    const seven = reserveBreakdown({ ...base, rounds: 7 }).input
    expect(seven).toBeLessThan(one * 2)
  })
  it('splits into input + output halves that sum to the total', () => {
    const r = reserveBreakdown(base)
    expect(r.input + r.output).toBe(r.total)
  })
  it('leaves a usable output budget on a hold that is only PART of the estimate', () => {
    // The production failure this guards, with its real numbers (in one-token credits:
    // a 36,769-token Opus widget turn over 7 rounds, on a 97,419-credit balance; the
    // balance is ÷50 here for the 50-token credit). reserve_credits grants at most the
    // balance, so the hold was a fraction of the estimate — and the old input reserve,
    // which charged every round at the full input rate, came to 101,115 one-token
    // credits on its own. More than the entire hold, so nothing was left to buy output
    // with: max_tokens collapsed to 1 and the turn came back as "insufficient credits"
    // on an account with credit to spare.
    const opus = { model: 'claude-opus-4-8', maxTokens: CODEGEN_MAX_TOKENS, inputCap: 36_769, rounds: 7 }
    const granted = Math.round(97_419 / TOKENS_PER_CREDIT)
    const oldInputReserve = creditsFor(
      { inputTokens: opus.inputCap * opus.rounds, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: opus.inputCap },
      opus.model
    )
    expect(oldInputReserve).toBeGreaterThan(granted)
    expect(affordableMaxTokens(opus.model, granted, oldInputReserve)).toBe(0)

    const r = reserveBreakdown(opus)
    expect(r.input).toBeLessThan(granted)
    expect(affordableMaxTokens(opus.model, granted, r.input)).toBeGreaterThan(10_000)
  })
})

describe('affordableMaxTokens — low-balance cap', () => {
  it('is capped at CODEGEN_MAX_TOKENS when the balance is ample', () => {
    expect(affordableMaxTokens('claude-sonnet-4-6', 10_000_000, 0)).toBe(CODEGEN_MAX_TOKENS)
  })
  it('buys 50 output tokens per credit on Sonnet (perTok = 1/50)', () => {
    expect(affordableMaxTokens('claude-sonnet-4-6', 100, 0)).toBe(5000)
  })
  it('subtracts the reserved input portion before buying output', () => {
    expect(affordableMaxTokens('claude-sonnet-4-6', 100, 20)).toBe(4000)
  })
  it('never goes negative', () => {
    expect(affordableMaxTokens('claude-sonnet-4-6', 10, 1000)).toBe(0)
  })
})

describe('minReserve', () => {
  it('is a small positive floor (~MIN_OUTPUT_TOKENS of output)', () => {
    const m = minReserve('claude-sonnet-4-6', 1000)
    const outputOnly = creditsFor(u({ outputTokens: MIN_OUTPUT_TOKENS }), 'claude-sonnet-4-6')
    expect(m).toBeGreaterThanOrEqual(outputOnly)
    expect(m).toBeLessThan(outputOnly + 1000 / TOKENS_PER_CREDIT) // input cheap + small output
  })
})

// The transport used to throw `new Error(await res.text())` — dumping Nitro's whole
// error envelope (url, statusCode, stack, the provider's message) into the chat as
// "Something went wrong: {…}". Worse, an operator-side billing outage arrived worded as
// "Your credit balance is too low", which reads as if the USER's credits were gone.
describe('aiTransportError', () => {
  const errorResponse = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  it('maps a provider 503 to a typed AiUnavailableError — not a credits problem', async () => {
    const err = await aiTransportError(
      errorResponse(503, { statusCode: 503, statusMessage: 'ai_provider_unavailable' }),
      'Copilot request failed'
    )
    expect(err).toBeInstanceOf(AiUnavailableError)
    expect((err as AiUnavailableError).rateLimited).toBe(false)
  })

  it('keeps an infra 503’s own wording — a failed run insert is not “AI unavailable”', async () => {
    const err = await aiTransportError(
      errorResponse(503, { statusCode: 503, statusMessage: 'Could not record the Copilot run' }),
      'Copilot request failed'
    )
    expect(err).not.toBeInstanceOf(AiUnavailableError)
    expect(err.message).toBe('Could not record the Copilot run')
  })

  it('treats a body-less 503 as a provider outage so Retry still appears', async () => {
    const err = await aiTransportError(new Response('<html>503</html>', { status: 503 }), 'Copilot request failed')
    expect(err).toBeInstanceOf(AiUnavailableError)
  })

  it('flags a 429 as rate-limited so the UI can say "busy, try again"', async () => {
    const err = await aiTransportError(
      errorResponse(429, { statusCode: 429, statusMessage: 'ai_provider_rate_limited' }),
      'Copilot request failed'
    )
    expect(err).toBeInstanceOf(AiUnavailableError)
    expect((err as AiUnavailableError).rateLimited).toBe(true)
  })

  it('keeps a real bug’s message but drops the Nitro envelope', async () => {
    const err = await aiTransportError(
      errorResponse(400, {
        url: 'http://localhost:3000/api/copilot/stream',
        statusCode: 400,
        statusMessage: 'Server Error',
        message: '`temperature` may only be set to 1 when thinking is enabled',
        stack: ['at APIError.generate (…)']
      }),
      'Copilot request failed'
    )
    expect(err.message).toBe('`temperature` may only be set to 1 when thinking is enabled')
    expect(err.message).not.toMatch(/localhost|stack|statusCode/)
  })

  it('falls back to a clean sentence when the body is not JSON', async () => {
    const err = await aiTransportError(new Response('<html>502</html>', { status: 502 }), 'Generation failed')
    expect(err.message).toBe('Generation failed (502)')
  })
})

// BYOK mode: the browser SDK error never passes through our proxy, so the raw 400 blob
// used to reach the chat. There the provider IS talking about the user's own account.
describe('isProviderOutOfFunds', () => {
  const apiError = (status: number, message: string) => Object.assign(new Error(message), { status })

  it('recognises the provider’s out-of-funds rejection', () => {
    expect(isProviderOutOfFunds(apiError(400, 'Your credit balance is too low to access the Anthropic API.'))).toBe(true)
  })

  it('does not mistake other 400s for a billing problem', () => {
    expect(isProviderOutOfFunds(apiError(400, '`temperature` may only be set to 1'))).toBe(false)
    expect(isProviderOutOfFunds(apiError(429, 'rate_limit_error'))).toBe(false)
    expect(isProviderOutOfFunds(new Error('fetch failed'))).toBe(false)
    expect(isProviderOutOfFunds(null)).toBe(false)
  })
})

// The widget chat used to word EVERY untyped failure as "check your connection", so a
// server message that named the real problem never reached the user.
describe('aiFailureDetail', () => {
  it('stays silent for a request that never got an answer', () => {
    expect(aiFailureDetail(new TypeError('Failed to fetch'))).toBe('')
    expect(aiFailureDetail(new TypeError('NetworkError when attempting to fetch resource.'))).toBe('')
    expect(aiFailureDetail(new TypeError('Load failed'))).toBe('')
    expect(aiFailureDetail(new Error('fetch failed'))).toBe('')
    expect(aiFailureDetail(new Error('Connection error.'))).toBe('')
    expect(aiFailureDetail(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }))).toBe('')
    expect(aiFailureDetail(new Error('  '))).toBe('')
    expect(aiFailureDetail(null)).toBe('')
  })

  it('relays what a server-side failure said', () => {
    expect(aiFailureDetail(new Error('Request body too large'))).toBe('Request body too large')
    expect(aiFailureDetail(new Error('Generation failed (500)'))).toBe('Generation failed (500)')
  })

  it('prefers the provider sentence nested in an SDK error over its JSON blob', () => {
    const body = { type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long' } }
    const err = Object.assign(new Error(`400 ${JSON.stringify(body)}`), { status: 400, error: body })
    expect(aiFailureDetail(err)).toBe('prompt is too long')
  })

  it('caps a long message', () => {
    const detail = aiFailureDetail(new Error('x'.repeat(1000)))
    expect(detail.length).toBe(280)
    expect(detail.endsWith('…')).toBe(true)
  })
})

// Turbo is billed under its own id at exactly 2× Opus 5.5 — the premium must reach the
// ledger, or a fast build is sold at standard price.
describe('Turbo pricing', () => {
  it('charges a fast turn twice what the same tokens cost at standard speed', () => {
    const usage = { inputTokens: 1000, outputTokens: 3500, cacheReadTokens: 80_000, cacheWriteTokens: 6000 }
    expect(creditsFor(usage, 'claude-opus-5-5-fast')).toBe(creditsFor({ ...usage }, 'claude-opus-5-5') * 2)
  })
})
