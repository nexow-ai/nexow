// The table that prices custom panels (widgets promoted to side panels), read
// by the client to decide what to OFFER before it pays for a full widget fork.
//
// Like collabTiers, the failures worth pinning are the quiet kind:
//
//   * EVERY TIER IS A REAL NUMBER, FREE INCLUDED. A missing entry reads as
//     `undefined`, and `used < undefined` is false — which would silently
//     refuse the feature to everyone rather than gate it.
//   * THE CAP GROWS WITH THE TIER. Get the ordering wrong and the
//     highest-paying accounts are the ones locked out.
//   * THE ADVERTISED LADDER IS 1 / 4 / 12. The plans copy quotes these
//     numbers; this test is what keeps the copy honest.

import { describe, expect, it } from 'vitest'
import { APPEARANCE_TIERS, type AppearanceTier } from '~/billing/entitlements'
import { canCreateCustomPanel, CUSTOM_PANELS, customPanelLimit } from '~/billing/panelTiers'

const TIERS = APPEARANCE_TIERS as readonly AppearanceTier[]

describe('panelTiers', () => {
  it('reports a real cap for every tier, free included', () => {
    for (const tier of TIERS) {
      expect(typeof customPanelLimit(tier), tier).toBe('number')
      expect(Number.isFinite(customPanelLimit(tier)), tier).toBe(true)
    }
    expect(CUSTOM_PANELS).toEqual({ free: 1, supporter: 4, sponsor: 12 })
  })

  it('gives every plan at least one panel — the upsell is "more", never "any"', () => {
    for (const tier of TIERS) {
      expect(customPanelLimit(tier), tier).toBeGreaterThanOrEqual(1)
      expect(canCreateCustomPanel(tier, 0), tier).toBe(true)
    }
  })

  it('grows the cap monotonically with the tier', () => {
    let cap = 0
    for (const tier of TIERS) {
      expect(customPanelLimit(tier), `cap regressed at ${tier}`).toBeGreaterThan(cap)
      cap = customPanelLimit(tier)
    }
  })

  it('refuses creation exactly at the cap, not before', () => {
    for (const tier of TIERS) {
      const cap = customPanelLimit(tier)
      expect(canCreateCustomPanel(tier, cap - 1), tier).toBe(true)
      expect(canCreateCustomPanel(tier, cap), tier).toBe(false)
      expect(canCreateCustomPanel(tier, cap + 5), tier).toBe(false)
    }
  })
})
