// @vitest-environment node
//
// The credit ⇄ token ⇄ dollar pricing engine: the sticky relationship
// (1 credit = X tokens = Y USD cost × (1 + Z margin) sale) and the derivations plans/packs
// hang off it. Locks in that the burn stays at cost (Y is constant), margin only changes
// the SALE price, grants derive consistently from price+margin, and today's catalog carries
// a healthy margin.

import { describe, expect, it } from 'vitest'
import {
  CREDIT_COST_CENTS,
  DEFAULT_CREDIT_MARGIN_PCT,
  creditSaleCents,
  creditsForUsd,
  usdCentsForCredits,
  impliedMarginPct,
  tokensPerCredit,
  resolveMarginPct,
  niceRound
} from '~/billing/pricing'
import { SUBSCRIPTION_PRICING, CREDIT_PACKS, planCredits, packCredits } from '~/billing/plans'

describe('Y — real cost of a credit (constant, at the 50-Sonnet-output-token peg)', () => {
  it('is $0.00075 / credit = 0.075 ¢', () => {
    expect(CREDIT_COST_CENTS).toBeCloseTo(0.075, 10)
  })
})

// Priced from the OpenRouter snapshot (MODEL_RATES in ~/codegen/credits, refreshed live
// on the server): the peg stays $0.00075, so a credit buys PEG_CENTS / rate tokens.
describe('X — tokens per credit (model- and bucket-dependent)', () => {
  it('buys 75 Sonnet 5.5 output tokens', () => {
    expect(tokensPerCredit('anthropic/claude-sonnet-5.5', 'output')).toBe(75)
  })
  it('buys fewer Opus output tokens (37.5) and more Haiku output tokens (1500)', () => {
    expect(tokensPerCredit('anthropic/claude-opus-5.5', 'output')).toBeCloseTo(37.5, 10)
    expect(tokensPerCredit('anthropic/claude-haiku-5.5', 'output')).toBe(1500)
  })
  it('buys 375 Sonnet input tokens per credit (input is 1/5 the output rate)', () => {
    expect(tokensPerCredit('anthropic/claude-sonnet-5.5', 'input')).toBe(375)
  })
  it("prices a retired Claude id as its family's current model", () => {
    expect(tokensPerCredit('claude-sonnet-4-6', 'output')).toBe(tokensPerCredit('anthropic/claude-sonnet-5.5', 'output'))
  })
})

describe('Z — margin only changes the SALE price, never the cost', () => {
  it('sells a credit at cost × (1 + margin)', () => {
    expect(creditSaleCents(0)).toBeCloseTo(CREDIT_COST_CENTS, 10) // 0 % margin ⇒ at cost
    expect(creditSaleCents(100)).toBeCloseTo(CREDIT_COST_CENTS * 2, 10) // 100 % ⇒ 2×
    expect(creditSaleCents(480)).toBeCloseTo(CREDIT_COST_CENTS * 5.8, 10)
  })
  it('resolveMarginPct coerces junk to the default and rejects absurd/negative values', () => {
    expect(resolveMarginPct('480')).toBe(480)
    expect(resolveMarginPct(300)).toBe(300)
    expect(resolveMarginPct(undefined)).toBe(DEFAULT_CREDIT_MARGIN_PCT)
    expect(resolveMarginPct(-5)).toBe(DEFAULT_CREDIT_MARGIN_PCT)
    expect(resolveMarginPct('nope')).toBe(DEFAULT_CREDIT_MARGIN_PCT)
    expect(resolveMarginPct(1e9)).toBe(DEFAULT_CREDIT_MARGIN_PCT)
  })
})

describe('creditsForUsd / usdCentsForCredits — the robust, invertible derivation', () => {
  it('grants more credits per dollar at a lower margin (auto-adjusts)', () => {
    const cheap = creditsForUsd(9_99, 100, false) // 100 % margin
    const dear = creditsForUsd(9_99, 1000, false) // 1000 % margin
    expect(cheap).toBeGreaterThan(dear)
  })
  it('round-trips within rounding: price → credits → price preserves the margin', () => {
    const credits = creditsForUsd(6999, 480, false)
    const back = usdCentsForCredits(credits, 480)
    expect(back).toBeCloseTo(6999, -1) // within ~a cent of the original price
  })
  it('niceRound keeps grants tidy and is deterministic', () => {
    expect(niceRound(2_296)).toBe(2_300) // the Lite plan: a 1,000 step would lose 13 %
    expect(niceRound(16_089)).toBe(16_000)
    expect(niceRound(35_859)).toBe(36_000)
    expect(niceRound(123)).toBe(120)
    expect(niceRound(0)).toBe(0)
  })
})

describe('impliedMarginPct — audit today\'s catalog', () => {
  it('reports the margin a price/grant actually carries', () => {
    // 16k credits for $69.99 (6999¢): 6999 / (16000 × 0.075) − 1 ≈ 483 %.
    expect(impliedMarginPct(6999, 16_000)).toBeCloseTo(483.25, 0)
  })

  it('every derived plan and pack clears a healthy margin floor at the default', () => {
    const FLOOR = 300 // never sell a product below cost + 300 %
    for (const plan of ['supporter', 'sponsor'] as const) {
      const credits = planCredits(plan, DEFAULT_CREDIT_MARGIN_PCT)
      expect(impliedMarginPct(SUBSCRIPTION_PRICING[plan].monthlyCents, credits)).toBeGreaterThan(FLOOR)
    }
    for (const pack of CREDIT_PACKS) {
      const credits = packCredits(pack, DEFAULT_CREDIT_MARGIN_PCT)
      expect(impliedMarginPct(pack.priceCents, credits)).toBeGreaterThan(FLOOR)
    }
  })
})

describe('derived catalog — consistent margin, Sponsor headline preserved, no grant reduced', () => {
  it('grants at least the historical amount at the default margin (nobody loses credits)', () => {
    // Historical hand-set grants (pre-derivation), ÷50 for the 50-token credit.
    expect(planCredits('supporter', DEFAULT_CREDIT_MARGIN_PCT)).toBeGreaterThanOrEqual(1_000)
    expect(planCredits('sponsor', DEFAULT_CREDIT_MARGIN_PCT)).toBeGreaterThanOrEqual(16_000)
  })
  it('states the catalog in builds: what each product buys at the default margin', () => {
    // Pinned so a re-peg or a margin change is a deliberate, visible edit here.
    expect(planCredits('supporter')).toBe(2_300) // $9.99  ≈ 2 builds
    expect(planCredits('sponsor')).toBe(16_000) // $69.99 ≈ 16 builds
    expect(CREDIT_PACKS.map((p) => packCredits(p))).toEqual([1_100, 4_000, 13_000, 36_000])
  })
  it('bigger packs give a real volume discount over the base pack rate', () => {
    const perCredit = (pack: (typeof CREDIT_PACKS)[number]) =>
      pack.priceCents / packCredits(pack, DEFAULT_CREDIT_MARGIN_PCT)
    const base = perCredit(CREDIT_PACKS[0]!)
    const biggest = perCredit(CREDIT_PACKS[CREDIT_PACKS.length - 1]!)
    expect(biggest).toBeLessThan(base)
  })
})
