// @vitest-environment node
//
// DAO voting weight: stepped by reputation LEVEL (whales capped, bronze carries
// nothing), gated by account age, and failing closed when the age is unknown.

import { describe, expect, it } from 'vitest'
import { DAO_MAX_MEMBER_WEIGHT, DAO_MIN_ACCOUNT_AGE_DAYS, DAO_PROPOSE_MIN_WEIGHT, DAO_WEIGHT_BY_LEVEL, canPropose, daoWeightFor } from '~/dao/weight'

const NOW = Date.parse('2026-11-01T00:00:00Z')
const OLD = '2026-01-01T00:00:00Z'

describe('daoWeightFor', () => {
  it('weighs each level by its step', () => {
    for (const [level, weight] of Object.entries(DAO_WEIGHT_BY_LEVEL)) {
      const result = daoWeightFor({ level, accountCreatedAt: OLD, now: NOW })
      expect(result.weight).toBe(weight)
    }
  })

  it('gives bronze no weight (no on-chain record, no rent)', () => {
    expect(daoWeightFor({ level: 'bronze', accountCreatedAt: OLD, now: NOW })).toMatchObject({ weight: 0, reason: 'bronze' })
  })

  it('withholds weight from accounts younger than the age floor, saying when it unlocks', () => {
    const created = new Date(NOW - (DAO_MIN_ACCOUNT_AGE_DAYS - 1) * 86_400_000).toISOString()
    const result = daoWeightFor({ level: 'legend', accountCreatedAt: created, now: NOW })
    expect(result.weight).toBe(0)
    expect(result.reason).toBe('too_new')
    expect(Date.parse(result.eligibleAt!)).toBe(Date.parse(created) + DAO_MIN_ACCOUNT_AGE_DAYS * 86_400_000)
  })

  it('fails closed when the creation date cannot be read', () => {
    expect(daoWeightFor({ level: 'legend', accountCreatedAt: null, now: NOW })).toMatchObject({ weight: 0, reason: 'too_new' })
    expect(daoWeightFor({ level: 'legend', accountCreatedAt: 'garbage', now: NOW }).weight).toBe(0)
  })

  it('treats an unknown level as no weight', () => {
    expect(daoWeightFor({ level: 'diamond', accountCreatedAt: OLD, now: NOW })).toMatchObject({ weight: 0, reason: 'unknown' })
  })

  it('caps the strongest voter at the legend step', () => {
    expect(DAO_MAX_MEMBER_WEIGHT).toBe(DAO_WEIGHT_BY_LEVEL.legend)
    expect(Math.max(...Object.values(DAO_WEIGHT_BY_LEVEL))).toBe(DAO_MAX_MEMBER_WEIGHT)
  })

  it('lets gold and above propose', () => {
    expect(DAO_PROPOSE_MIN_WEIGHT).toBe(DAO_WEIGHT_BY_LEVEL.gold)
    expect(canPropose(DAO_WEIGHT_BY_LEVEL.silver)).toBe(false)
    expect(canPropose(DAO_WEIGHT_BY_LEVEL.gold)).toBe(true)
  })
})
