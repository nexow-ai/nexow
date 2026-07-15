// @vitest-environment node

import { describe, expect, it } from 'vitest'
import { CREDIT_PACKS, packCredits, parseCreditAmount, resolvePurchaseCredits } from '~/billing/plans'

describe('parseCreditAmount', () => {
  it('parses plain integers', () => {
    expect(parseCreditAmount('750000')).toBe(750_000)
    expect(parseCreditAmount(75_000)).toBe(75_000)
  })

  it('strips grouping separators', () => {
    expect(parseCreditAmount('750,000')).toBe(750_000)
    expect(parseCreditAmount('750 000')).toBe(750_000)
  })

  it('returns 0 for invalid values', () => {
    expect(parseCreditAmount('')).toBe(0)
    expect(parseCreditAmount('nope')).toBe(0)
    expect(parseCreditAmount(undefined)).toBe(0)
  })
})

describe('resolvePurchaseCredits', () => {
  it('honors the stamped metadata amount — the grant is locked to what checkout quoted', () => {
    // The stamp wins even for a known pack, so a later margin change can't retroactively
    // alter what a user already bought.
    expect(resolvePurchaseCredits('cr750k', '123456')).toBe(123_456)
    expect(resolvePurchaseCredits('cr20k', '99999')).toBe(99_999)
  })

  it('derives from the pack at the default margin when metadata is absent/invalid', () => {
    for (const pack of CREDIT_PACKS) {
      expect(resolvePurchaseCredits(pack.id, null)).toBe(packCredits(pack))
      expect(resolvePurchaseCredits(pack.id, '')).toBe(packCredits(pack))
      expect(resolvePurchaseCredits(pack.id, 'nope')).toBe(packCredits(pack))
    }
  })

  it('falls back to metadata for unknown (legacy) pack ids', () => {
    expect(resolvePurchaseCredits('legacy', '250000')).toBe(250_000)
  })

  it('returns 0 for an unknown pack with no usable metadata', () => {
    expect(resolvePurchaseCredits('legacy', null)).toBe(0)
  })
})
