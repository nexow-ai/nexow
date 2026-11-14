// The one table that prices the web-embed ladder, read by the client to decide what
// to OFFER and by the routes to decide what to SERVE.
//
// The assertions here are about the two things that would be silently wrong rather
// than loudly broken:
//
//   * ORDERING. Entitlement is a rank, not an equality test. A Sponsor must clear a
//     Supporter gate — get that wrong and the highest-paying accounts are the ones
//     that lose access, which is exactly the bug nobody writes a test for.
//   * THE SHAPE OF THE PRODUCT. Free buys nothing here, and every paid plan (Lite and
//     up) buys the whole ladder — a blocked page opens in the cloud browser on its own
//     for any paying account. Moving a rung back up to Elite, or down to Free, changes
//     who spends our Browserbase quota, so it should be a deliberate edit to a test.

import { describe, expect, it } from 'vitest'
import { APPEARANCE_TIERS, type AppearanceTier } from '~/billing/entitlements'
import {
  WEB_EMBED_FEATURE_TIER,
  webEmbedEntitled,
  webEmbedTier,
  type WebEmbedFeature
} from '~/billing/webEmbedTiers'

const FEATURES = Object.keys(WEB_EMBED_FEATURE_TIER) as WebEmbedFeature[]

describe('webEmbedTiers', () => {
  it('puts the whole ladder on the first paid plan', () => {
    expect(WEB_EMBED_FEATURE_TIER).toEqual({
      insert: 'supporter',
      serverPreview: 'supporter',
      remoteBrowser: 'supporter'
    })
  })

  it('never gives a free account a rung', () => {
    for (const feature of FEATURES) {
      expect(webEmbedEntitled('free', feature), feature).toBe(false)
    }
  })

  it('lets a Sponsor through every gate, including the Supporter one', () => {
    for (const feature of FEATURES) {
      expect(webEmbedEntitled('sponsor', feature), feature).toBe(true)
    }
  })

  it('gives a Lite (supporter) account every rung, the cloud browser included', () => {
    expect(webEmbedEntitled('supporter', 'insert')).toBe(true)
    expect(webEmbedEntitled('supporter', 'serverPreview')).toBe(true)
    expect(webEmbedEntitled('supporter', 'remoteBrowser')).toBe(true)
  })

  it('is ordered: entitlement never regresses as the tier goes up', () => {
    for (const feature of FEATURES) {
      let seenTrue = false
      for (const tier of APPEARANCE_TIERS as readonly AppearanceTier[]) {
        const allowed = webEmbedEntitled(tier, feature)
        if (allowed) seenTrue = true
        // Once a tier is entitled, no higher tier may be refused.
        else expect(seenTrue, `${feature} regressed at ${tier}`).toBe(false)
      }
    }
  })

  it('names the required tier for every feature', () => {
    for (const feature of FEATURES) {
      expect(webEmbedTier(feature)).toBe(WEB_EMBED_FEATURE_TIER[feature])
      expect(webEmbedEntitled(webEmbedTier(feature), feature), feature).toBe(true)
    }
  })
})
