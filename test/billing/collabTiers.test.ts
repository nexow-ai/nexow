// The table that prices live screen collaboration, read by the client to decide
// what to OFFER and by the routes to decide what to ALLOW.
//
// Three things are asserted, and all three are the quiet kind of wrong rather
// than the loud kind:
//
//   * ORDERING. Entitlement is a rank. A Sponsor must clear the Supporter `host`
//     gate — get that wrong and the highest-paying accounts are the ones locked
//     out, which is the bug nobody thinks to check.
//   * FREE HOSTS NOTHING, BUT JOINING IS NOWHERE IN THE TABLE. Absence from the
//     table is what makes joining free, so a test that only checked `free` can't
//     host would still pass if someone added a `join: 'supporter'` rung and broke
//     the whole social promise of the feature.
//   * SEATS ARE NUMBERS AT EVERY TIER, INCLUDING FREE. A missing entry reads as
//     `undefined`, and `members >= undefined` is false — which would silently let
//     an unlimited number of people into a lapsed account's session.

import { describe, expect, it } from 'vitest'
import { APPEARANCE_TIERS, type AppearanceTier } from '~/billing/entitlements'
import {
  COLLAB_CONCURRENT_SESSIONS,
  COLLAB_FEATURE_TIER,
  COLLAB_SEATS,
  collabEntitled,
  collabSeats,
  collabSessionLimit,
  collabTier,
  type CollabFeature
} from '~/billing/collabTiers'

const FEATURES = Object.keys(COLLAB_FEATURE_TIER) as CollabFeature[]
const TIERS = APPEARANCE_TIERS as readonly AppearanceTier[]

describe('collabTiers', () => {
  it('puts hosting at Supporter and the scale rungs at Sponsor', () => {
    expect(COLLAB_FEATURE_TIER).toEqual({
      host: 'supporter',
      multiSession: 'sponsor',
      presenter: 'sponsor'
    })
  })

  it('never gives a free account a rung', () => {
    for (const feature of FEATURES) {
      expect(collabEntitled('free', feature), feature).toBe(false)
    }
  })

  it('lets a Sponsor through every gate, including the Supporter one', () => {
    for (const feature of FEATURES) {
      expect(collabEntitled('sponsor', feature), feature).toBe(true)
    }
  })

  it('gives a Supporter hosting and nothing that scales', () => {
    expect(collabEntitled('supporter', 'host')).toBe(true)
    expect(collabEntitled('supporter', 'multiSession')).toBe(false)
    expect(collabEntitled('supporter', 'presenter')).toBe(false)
  })

  it('is ordered: entitlement never regresses as the tier goes up', () => {
    for (const feature of FEATURES) {
      let entitled = false
      for (const tier of TIERS) {
        const allowed = collabEntitled(tier, feature)
        if (allowed) entitled = true
        else expect(entitled, `${feature} regressed at ${tier}`).toBe(false)
      }
    }
  })

  it('prices no rung for JOINING — that is what keeps guests free', () => {
    // If this ever fails, someone has started charging invited collaborators, and
    // the copy in collab.gate.guestFree ("You never need a plan to join") is a lie.
    expect(FEATURES).not.toContain('join')
    expect(FEATURES).not.toContain('guest')
  })

  it('reports a real seat count for every tier, free included', () => {
    for (const tier of TIERS) {
      expect(typeof collabSeats(tier), tier).toBe('number')
      expect(Number.isFinite(collabSeats(tier)), tier).toBe(true)
      expect(typeof collabSessionLimit(tier), tier).toBe('number')
    }
    expect(COLLAB_SEATS).toEqual({ free: 0, supporter: 3, sponsor: 15 })
    expect(COLLAB_CONCURRENT_SESSIONS).toEqual({ free: 0, supporter: 1, sponsor: 5 })
  })

  it('grows the seat count monotonically with the tier', () => {
    let seats = -1
    let sessions = -1
    for (const tier of TIERS) {
      expect(collabSeats(tier), `seats regressed at ${tier}`).toBeGreaterThan(seats)
      expect(collabSessionLimit(tier), `sessions regressed at ${tier}`).toBeGreaterThanOrEqual(sessions)
      seats = collabSeats(tier)
      sessions = collabSessionLimit(tier)
    }
  })

  it('names the tier that unlocks each feature', () => {
    expect(collabTier('host')).toBe('supporter')
    expect(collabTier('presenter')).toBe('sponsor')
  })
})
