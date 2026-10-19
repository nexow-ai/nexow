// @vitest-environment node
//
// The phone plan gate and caps (~/billing/phoneTiers) and the credit pricing of a
// phone (~/billing/phonePricing). Pure tables; what matters is that the gate is
// ORDERED, that every tier has a real cap, and that a provider charge never burns
// fewer credits than it cost.

import { describe, it, expect } from 'vitest'
import { APPEARANCE_TIERS } from '~/billing/entitlements'
import { CREDIT_COST_CENTS } from '~/billing/pricing'
import { PHONE_CAPS, PHONE_TERMS_VERSION, canCreatePhone, phoneCaps, phoneEntitled, phoneTier } from '~/billing/phoneTiers'
import { creditsForCents, deviceMinutesCredits, numberRentCredits } from '~/billing/phonePricing'

describe('phoneTiers', () => {
  it('requires Sponsor to create', () => {
    expect(phoneTier('create')).toBe('sponsor')
    expect(phoneEntitled('free', 'create')).toBe(false)
    expect(phoneEntitled('supporter', 'create')).toBe(false)
    expect(phoneEntitled('sponsor', 'create')).toBe(true)
  })

  it('has caps for every tier, and none for the unentitled ones', () => {
    for (const tier of APPEARANCE_TIERS) {
      expect(PHONE_CAPS[tier]).toBeDefined()
      expect(Number.isFinite(phoneCaps(tier).maxPhones)).toBe(true)
      expect(Number.isFinite(phoneCaps(tier).maxOnline)).toBe(true)
    }
    expect(phoneCaps('free').maxPhones).toBe(0)
    expect(phoneCaps('supporter').maxPhones).toBe(0)
    expect(phoneCaps('sponsor').maxPhones).toBeGreaterThan(0)
    expect(phoneCaps('sponsor').maxOnline).toBeGreaterThan(0)
  })

  it('lets a Sponsor create up to the cap and no further', () => {
    const cap = phoneCaps('sponsor').maxPhones
    expect(canCreatePhone('sponsor', 0)).toBe(true)
    expect(canCreatePhone('sponsor', cap - 1)).toBe(true)
    expect(canCreatePhone('sponsor', cap)).toBe(false)
    expect(canCreatePhone('supporter', 0)).toBe(false)
  })

  it('pins the terms version format', () => {
    expect(PHONE_TERMS_VERSION).toMatch(/^\d{4}-\d{2}$/)
  })
})

describe('phonePricing', () => {
  it('converts provider cents to credits at the cost peg, rounding up', () => {
    expect(creditsForCents(6)).toBe(Math.ceil(6 / CREDIT_COST_CENTS))
    expect(creditsForCents(6) * CREDIT_COST_CENTS).toBeGreaterThanOrEqual(6)
    expect(creditsForCents(0)).toBe(0)
    expect(creditsForCents(-1)).toBe(0)
    expect(creditsForCents(Number.NaN)).toBe(0)
  })

  it('prices minutes and rent through the same conversion', () => {
    expect(deviceMinutesCredits(3, 6)).toBe(creditsForCents(18))
    expect(deviceMinutesCredits(2.9, 6)).toBe(creditsForCents(12))
    expect(deviceMinutesCredits(0, 6)).toBe(0)
    expect(numberRentCredits(115)).toBe(creditsForCents(115))
  })
})
