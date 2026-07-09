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

describe('Y — real cost of a credit (constant, at the Sonnet-output peg)', () => {
  it('is $0.000015 / credit = 0.0015 ¢', () => {
    expect(CREDIT_COST_CENTS).toBeCloseTo(0.0015, 10)
  })
})

describe('X — tokens per credit (model- and bucket-dependent)', () => {
  it('is exactly 1 Sonnet-4.6 output token', () => {
    expect(tokensPerCredit('claude-sonnet-4-6', 'output')).toBe(1)
  })
  it('buys fewer Opus output tokens (0.6) and more Haiku output tokens (3)', () => {
    expect(tokensPerCredit('claude-opus-4-8', 'output')).toBeCloseTo(0.6, 10)
    expect(tokensPerCredit('claude-haiku-4-5', 'output')).toBe(3)
  })
  it('buys 5 Sonnet input tokens per credit (input is 0.2 credits/token)', () => {
    expect(tokensPerCredit('claude-sonnet-4-6', 'input')).toBe(5)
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
    expect(niceRound(114_827)).toBe(115_000)
    expect(niceRound(804_483)).toBe(800_000)
    expect(niceRound(0)).toBe(0)
  })
})

describe('impliedMarginPct — audit today\'s catalog', () => {
  it('reports the margin a price/grant actually carries', () => {
    // 800k credits for $69.99 (6999¢): 6999 / (800000 × 0.0015) − 1 ≈ 483 %.
    expect(impliedMarginPct(6999, 800_000)).toBeCloseTo(483.25, 0)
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
    // Historical hand-set grants (pre-derivation).
    expect(planCredits('supporter', DEFAULT_CREDIT_MARGIN_PCT)).toBeGreaterThanOrEqual(50_000)
    expect(planCredits('sponsor', DEFAULT_CREDIT_MARGIN_PCT)).toBeGreaterThanOrEqual(800_000)
  })
  it('bigger packs give a real volume discount over the base pack rate', () => {
    const perCredit = (pack: (typeof CREDIT_PACKS)[number]) =>
      pack.priceCents / packCredits(pack, DEFAULT_CREDIT_MARGIN_PCT)
    const base = perCredit(CREDIT_PACKS[0]!)
    const biggest = perCredit(CREDIT_PACKS[CREDIT_PACKS.length - 1]!)
    expect(biggest).toBeLessThan(base)
  })
})
