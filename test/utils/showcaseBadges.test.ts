import { describe, it, expect } from 'vitest'
import {
  parseShowcaseBadges,
  showcaseBadgeViews,
  showcaseFromSummary,
  showcaseHexVariant,
  SHOWCASE_BADGES_MAX,
  refreshShowcaseFromSummary
} from '~/utils/profile/showcaseBadges'
import type { ReputationSummary } from '~/utils/reputation'

function summaryStub(over: Partial<ReputationSummary> = {}): ReputationSummary {
  return {
    points: 0,
    level: { id: 'bronze', min: 0 },
    nextLevel: null,
    levelProgress: 0,
    achievements: [],
    earnedTiers: 0,
    earnedCount: 0,
    rare: [],
    rareEarned: 0,
    legendary: [],
    legendaryEarned: 0,
    ...over
  } as ReputationSummary
}

describe('showcaseBadges', () => {
  it('parses a clean ordered list and drops junk / unknowns / dupes', () => {
    const parsed = parseShowcaseBadges([
      { id: 'storyteller', tier: 2, kind: 'achievement' },
      { id: 'not-a-badge', tier: 1 },
      { id: 'storyteller', tier: 3 },
      { id: 'oracle', tier: 1, kind: 'rare' },
      null,
      'x'
    ])
    expect(parsed).toEqual([
      { id: 'storyteller', tier: 2, kind: 'achievement' },
      { id: 'oracle', tier: 3, kind: 'rare' }
    ])
  })

  it('caps at SHOWCASE_BADGES_MAX', () => {
    const raw = Array.from({ length: SHOWCASE_BADGES_MAX + 3 }, (_, i) => ({
      id: i === 0 ? 'pioneer' : i === 1 ? 'storyteller' : i === 2 ? 'crowdPleaser' : i === 3 ? 'magnet' : i === 4 ? 'architect' : i === 5 ? 'curator' : 'automator',
      tier: 1
    }))
    expect(parseShowcaseBadges(raw)).toHaveLength(SHOWCASE_BADGES_MAX)
  })

  it('resolves icons and hex variants for the rail', () => {
    const views = showcaseBadgeViews([
      { id: 'storyteller', tier: 2 },
      { id: 'oracle', kind: 'rare' },
      { id: 'immortal', kind: 'legendary' }
    ])
    expect(views[0]?.icon).toContain('square-pen')
    expect(showcaseHexVariant(views[0]!)).toBe('silver')
    expect(showcaseHexVariant(views[1]!)).toBe('rare')
    expect(showcaseHexVariant(views[2]!)).toBe('legend')
  })

  it('builds and refreshes entries from a live reputation summary', () => {
    const summary = summaryStub({
      achievements: [
        {
          id: 'storyteller',
          icon: 'i-lucide-square-pen',
          stat: 'posts',
          tiers: [1, 10, 50],
          value: 12,
          tier: 2,
          nextThreshold: 50,
          progress: 0.2
        }
      ] as ReputationSummary['achievements'],
      rare: [
        {
          id: 'oracle',
          icon: 'i-lucide-scroll-text',
          stat: 'posts',
          threshold: 500,
          value: 12,
          earned: false,
          progress: 0
        }
      ] as ReputationSummary['rare']
    })

    expect(showcaseFromSummary(summary, 'storyteller')).toEqual({
      id: 'storyteller',
      tier: 2,
      kind: 'achievement'
    })
    expect(showcaseFromSummary(summary, 'oracle')).toBeNull()

    // Unearned entries drop on refresh; earned tiers update.
    const refreshed = refreshShowcaseFromSummary(
      [
        { id: 'storyteller', tier: 1, kind: 'achievement' },
        { id: 'oracle', tier: 3, kind: 'rare' }
      ],
      summary
    )
    expect(refreshed).toEqual([{ id: 'storyteller', tier: 2, kind: 'achievement' }])
  })
})
