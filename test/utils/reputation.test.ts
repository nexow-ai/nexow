// @vitest-environment node
// Reputation math: tier boundaries are inclusive, progress tracks the current
// band, points combine weighted activity + tier bonuses, and levels bucket
// points with progress toward the next.

import { describe, it, expect } from 'vitest'
import {
  ACHIEVEMENTS,
  LEGENDARY_ACHIEVEMENTS,
  LEGENDARY_REWARD_CREDITS,
  RARE_ACHIEVEMENTS,
  RARE_REWARD_CREDITS,
  REPUTATION_LEVELS,
  TAG_PRESTIGE_REWARD_CREDITS,
  TAG_TIER_REWARD_CREDITS,
  TIER_REWARD_CREDITS,
  advanceSeenTiers,
  badgeRewardCredits,
  badgeRewardKey,
  badgeRewardTotal,
  computeReputation,
  earnedBadgeRewards,
  friendTagBadgeId,
  friendTagStatKey,
  diffTierUnlocks,
  seenTiersFrom,
  type FriendTagStats,
  type ReputationStats
} from '~/utils/reputation'
import { SIGNUP_BONUS_CREDITS } from '~/billing/plans'
import { FRIEND_TAGS, friendTagStyle } from '~/utils/community/friendTags'

/** Every friend-tag count at zero, built from the registry so adding a tag
 *  doesn't mean hand-editing this factory. */
function zeroTagStats(): FriendTagStats {
  const zeroed = {} as FriendTagStats
  for (const tag of FRIEND_TAGS) zeroed[friendTagStatKey(tag)] = 0
  return zeroed
}

function stats(over: Partial<ReputationStats> = {}): ReputationStats {
  return {
    ...zeroTagStats(),
    tagKindsUsed: 0,
    posts: 0,
    likesReceived: 0,
    commentsReceived: 0,
    commentsWritten: 0,
    followers: 0,
    following: 0,
    friends: 0,
    widgetsBuilt: 0,
    assetsPublished: 0,
    installsReceived: 0,
    boards: 0,
    backends: 0,
    likesGiven: 0,
    reactionsGiven: 0,
    reportsFiled: 0,
    buildLikesGiven: 0,
    buildReportsFiled: 0,
    nightPosts: 0,
    dmThreads: 0,
    accountAgeDays: 0,
    ...over
  }
}

function achievement(summary: ReturnType<typeof computeReputation>, id: string) {
  const found = summary.achievements.find((a) => a.id === id)
  if (!found) throw new Error(`achievement ${id} missing`)
  return found
}

function rare(summary: ReturnType<typeof computeReputation>, id: string) {
  const found = summary.rare.find((medal) => medal.id === id)
  if (!found) throw new Error(`rare ${id} missing`)
  return found
}

function legendary(summary: ReturnType<typeof computeReputation>, id: string) {
  const found = summary.legendary.find((medal) => medal.id === id)
  if (!found) throw new Error(`legendary ${id} missing`)
  return found
}

describe('computeReputation', () => {
  it('a blank account earns nothing and sits at bronze', () => {
    const summary = computeReputation(stats())
    expect(summary.points).toBe(0)
    expect(summary.level.id).toBe('bronze')
    expect(summary.earnedCount).toBe(0)
    expect(summary.achievements).toHaveLength(ACHIEVEMENTS.length)
    expect(summary.achievements.every((a) => a.tier === 0)).toBe(true)
  })

  it('tier thresholds are inclusive and progress tracks the current band', () => {
    // storyteller tiers: [1, 10, 50]
    let s = computeReputation(stats({ posts: 1 }))
    expect(achievement(s, 'storyteller').tier).toBe(1)
    expect(achievement(s, 'storyteller').nextThreshold).toBe(10)

    s = computeReputation(stats({ posts: 9 }))
    // 9 posts: tier 1, progress (9-1)/(10-1) through the silver band.
    const a = achievement(s, 'storyteller')
    expect(a.tier).toBe(1)
    expect(a.progress).toBeCloseTo(8 / 9)

    s = computeReputation(stats({ posts: 50 }))
    const gold = achievement(s, 'storyteller')
    expect(gold.tier).toBe(3)
    expect(gold.nextThreshold).toBeNull()
    expect(gold.progress).toBe(1)
  })

  it('points combine weighted activity and per-tier bonuses', () => {
    // 10 posts → tier 2 storyteller (2 tiers × 20 bonus) + 10 × 5 weight = 90.
    const summary = computeReputation(stats({ posts: 10 }))
    expect(summary.points).toBe(10 * 5 + 2 * 20)
    expect(summary.earnedTiers).toBe(2)
    expect(summary.earnedCount).toBe(1)
  })

  it('levels bucket points and expose progress to the next level', () => {
    // 40 posts = 200 activity + storyteller tier 2 (40 pts) = 240 → bronze,
    // 96% of the way to silver (250).
    const bronze = computeReputation(stats({ posts: 40 }))
    expect(bronze.level.id).toBe('bronze')
    expect(bronze.nextLevel?.id).toBe('silver')
    expect(bronze.levelProgress).toBeCloseTo(240 / 250)

    const silver = computeReputation(stats({ posts: 50 }))
    expect(silver.points).toBe(50 * 5 + 3 * 20)
    expect(silver.level.id).toBe('silver')
  })

  it('the top level reports full progress and no next level', () => {
    const summary = computeReputation(stats({ installsReceived: 5000 }))
    expect(summary.points).toBeGreaterThanOrEqual(REPUTATION_LEVELS.at(-1)!.min)
    expect(summary.level.id).toBe('legend')
    expect(summary.nextLevel).toBeNull()
    expect(summary.levelProgress).toBe(1)
  })

  it('account age drives the pioneer badge', () => {
    const summary = computeReputation(stats({ accountAgeDays: 30 }))
    expect(achievement(summary, 'pioneer').tier).toBe(2)
  })

  it('bug hunter tiers off filed community reports', () => {
    const bronze = computeReputation(stats({ reportsFiled: 1 }))
    expect(achievement(bronze, 'bugHunter').tier).toBe(1)
    const gold = computeReputation(stats({ reportsFiled: 25 }))
    expect(achievement(gold, 'bugHunter').tier).toBe(3)
  })

  it('green light tiers off widget build likes (Went well)', () => {
    // Separate from Cheerleader — feed likes must not unlock build QA badges.
    expect(achievement(computeReputation(stats({ likesGiven: 1000 })), 'greenLight').tier).toBe(0)
    expect(achievement(computeReputation(stats({ buildLikesGiven: 1 })), 'greenLight').tier).toBe(1)
    expect(achievement(computeReputation(stats({ buildLikesGiven: 50 })), 'greenLight').tier).toBe(3)
  })

  it('build flagger tiers off widget build reports', () => {
    expect(achievement(computeReputation(stats({ reportsFiled: 25 })), 'buildFlagger').tier).toBe(0)
    expect(achievement(computeReputation(stats({ buildReportsFiled: 1 })), 'buildFlagger').tier).toBe(1)
    expect(achievement(computeReputation(stats({ buildReportsFiled: 25 })), 'buildFlagger').tier).toBe(3)
  })

  it('night owl ignores daytime posts', () => {
    const summary = computeReputation(stats({ posts: 50, nightPosts: 1 }))
    expect(achievement(summary, 'nightOwl').tier).toBe(1)
    expect(achievement(summary, 'storyteller').tier).toBe(3)
  })
})

describe('legendary medals', () => {
  it('are all locked on a blank account', () => {
    const summary = computeReputation(stats())
    expect(summary.legendary).toHaveLength(LEGENDARY_ACHIEVEMENTS.length)
    expect(summary.legendaryEarned).toBe(0)
    expect(summary.legendary.every((medal) => !medal.earned && medal.progress === 0)).toBe(true)
  })

  it('track progress toward the single threshold', () => {
    // overmind threshold: 50 backends.
    const summary = computeReputation(stats({ backends: 25 }))
    const overmind = legendary(summary, 'overmind')
    expect(overmind.earned).toBe(false)
    expect(overmind.progress).toBeCloseTo(0.5)
  })

  it('earning one adds the flat legendary bonus', () => {
    // 50 backends: 50 × 15 activity + automator gold (3 × 20) + 250 legendary.
    const summary = computeReputation(stats({ backends: 50 }))
    const overmind = legendary(summary, 'overmind')
    expect(overmind.earned).toBe(true)
    expect(overmind.progress).toBe(1)
    expect(summary.legendaryEarned).toBe(1)
    expect(summary.points).toBe(50 * 15 + 3 * 20 + 250)
  })

  it('gold on the same stat does not earn the medal', () => {
    const summary = computeReputation(stats({ widgetsBuilt: 50 }))
    expect(achievement(summary, 'architect').tier).toBe(3)
    expect(legendary(summary, 'grandArchitect').earned).toBe(false)
  })

})

describe('rare medals', () => {
  it('are all locked on a blank account', () => {
    const summary = computeReputation(stats())
    expect(summary.rare).toHaveLength(RARE_ACHIEVEMENTS.length)
    expect(summary.rareEarned).toBe(0)
    expect(summary.rare.every((medal) => !medal.earned && medal.progress === 0)).toBe(true)
  })

  it('sit far past their gold tiers and award the rare bonus', () => {
    // Gold storyteller is 50 posts; oracle needs 500.
    const atGold = computeReputation(stats({ posts: 50 }))
    expect(achievement(atGold, 'storyteller').tier).toBe(3)
    expect(rare(atGold, 'oracle').earned).toBe(false)

    // 500 posts: activity + storyteller gold + rare bonus (not legendary).
    const atRare = computeReputation(stats({ posts: 500 }))
    expect(rare(atRare, 'oracle').earned).toBe(true)
    expect(rare(atRare, 'oracle').progress).toBe(1)
    expect(atRare.rareEarned).toBe(1)
    expect(atRare.legendaryEarned).toBe(0)
    expect(atRare.points).toBe(500 * 5 + 3 * 20 + 100)
  })

  it('rare crossings announce once, flagged rare', () => {
    const before = computeReputation(stats({ posts: 100 }))
    const seen = seenTiersFrom(before)
    const after = computeReputation(stats({ posts: 500 }))
    const unlocks = diffTierUnlocks(seen, after)
    expect(unlocks).toHaveLength(1)
    expect(unlocks[0]).toMatchObject({ id: 'oracle', rare: true })
    expect(seenTiersFrom(after)).toMatchObject({ storyteller: 3, oracle: 3 })
  })
})

describe('tier unlock announcements', () => {
  it('a null snapshot baselines silently — no unlocks announced', () => {
    const summary = computeReputation(stats({ posts: 50, followers: 30 }))
    expect(diffTierUnlocks(null, summary)).toEqual([])
    // …but the snapshot to store carries every earned tier.
    expect(seenTiersFrom(summary)).toMatchObject({ storyteller: 3, magnet: 2 })
  })

  it('announces only tiers crossed since the snapshot', () => {
    const before = computeReputation(stats({ posts: 9 }))
    const seen = seenTiersFrom(before) // storyteller bronze
    const after = computeReputation(stats({ posts: 10, followers: 5 }))
    const unlocks = diffTierUnlocks(seen, after)
    expect(unlocks.map((u) => `${u.id}:${u.tier}`).sort()).toEqual(['magnet:1', 'storyteller:2'])
  })

  it('never announces already-seen or regressed tiers', () => {
    const high = computeReputation(stats({ posts: 50 }))
    const seen = seenTiersFrom(high) // storyteller gold
    const lower = computeReputation(stats({ posts: 10 }))
    expect(diffTierUnlocks(seen, lower)).toEqual([])
    expect(diffTierUnlocks(seen, high)).toEqual([])
  })

  it('advancing with a regressed snapshot keeps seen tiers — no re-announce later', () => {
    const earned = computeReputation(stats({ widgetsBuilt: 10 }))
    const seen = seenTiersFrom(earned) // architect silver
    // A transient zero (library not hydrated yet, failed count) must not erase
    // history: persisting seenTiersFrom(empty) here is exactly the bug that
    // made the architect toast reappear on every page load.
    const empty = computeReputation(stats())
    const advanced = advanceSeenTiers(seen, empty)
    expect(advanced).toMatchObject({ architect: 2 })
    expect(diffTierUnlocks(advanced, earned)).toEqual([])
  })

  it('advancing raises tiers on new crossings and starts from the baseline when null', () => {
    const bronze = computeReputation(stats({ widgetsBuilt: 1 }))
    const silver = computeReputation(stats({ widgetsBuilt: 10 }))
    expect(advanceSeenTiers(seenTiersFrom(bronze), silver)).toMatchObject({ architect: 2 })
    expect(advanceSeenTiers(null, silver)).toEqual(seenTiersFrom(silver))
  })

  it('legendary crossings announce once, flagged legendary', () => {
    const before = computeReputation(stats({ backends: 25 }))
    const seen = seenTiersFrom(before) // automator gold, overmind unearned
    const after = computeReputation(stats({ backends: 50 }))
    const unlocks = diffTierUnlocks(seen, after)
    expect(unlocks).toHaveLength(1)
    expect(unlocks[0]).toMatchObject({ id: 'overmind', legendary: true })
    // Persisting the new snapshot silences the medal on the next look.
    expect(seenTiersFrom(after)).toMatchObject({ automator: 3, overmind: 3 })
    expect(diffTierUnlocks(seenTiersFrom(after), after)).toEqual([])
  })
})

// Friend-tag badges: one per tag, earned by filing that many friends under it.
//
// The design decision worth pinning is which tags get a LADDER and which get a
// single medal. "Partner" is one person, so a three-tier badge there would be
// drawing a ladder this app should not draw — it is a rare medal at one instead.
// The rest are tiered, and each wears its tag's own icon so a gold Work badge
// and a Work chip on a friend are visibly the same thing.
describe('friend tag badges', () => {
  it('gives every tiered tag a badge that wears the tag\'s own icon', () => {
    const summary = computeReputation(stats())

    for (const tag of ['close', 'family', 'work', 'team', 'school', 'mentor', 'favorite'] as const) {
      const badge = achievement(summary, friendTagBadgeId(tag))
      expect(badge.icon).toBe(friendTagStyle(tag).icon)
      expect(badge.stat).toBe(friendTagStatKey(tag))
      // Thresholds strictly increase, as AchievementDef requires.
      expect(badge.tiers[0]).toBeLessThan(badge.tiers[1])
      expect(badge.tiers[1]).toBeLessThan(badge.tiers[2])
    }
  })

  it('keeps Partner and Love off the ladder and gives each a single medal instead', () => {
    expect(ACHIEVEMENTS.some((a) => a.id === friendTagBadgeId('partner'))).toBe(false)
    expect(ACHIEVEMENTS.some((a) => a.id === friendTagBadgeId('love'))).toBe(false)

    expect(rare(computeReputation(stats()), 'tagPartner').earned).toBe(false)
    expect(rare(computeReputation(stats({ partnerTags: 1 })), 'tagPartner').earned).toBe(true)
    expect(rare(computeReputation(stats()), 'tagLove').earned).toBe(false)
    expect(rare(computeReputation(stats({ loveTags: 1 })), 'tagLove').earned).toBe(true)
  })

  it('tiers a tag badge off its own count and nobody else\'s', () => {
    const summary = computeReputation(stats({ closeTags: 10, workTags: 1 }))

    expect(achievement(summary, friendTagBadgeId('close')).tier).toBe(2)
    expect(achievement(summary, friendTagBadgeId('work')).tier).toBe(1)
    expect(achievement(summary, friendTagBadgeId('family')).tier).toBe(0)
    expect(achievement(summary, friendTagBadgeId('close')).value).toBe(10)
  })

  it('awards Rolodex for breadth across the tag set', () => {
    expect(rare(computeReputation(stats({ tagKindsUsed: 7 })), 'rolodex').earned).toBe(false)
    expect(rare(computeReputation(stats({ tagKindsUsed: 8 })), 'rolodex').earned).toBe(true)
  })

  it('never un-earns Rolodex when a ninth tag ships', () => {
    // The threshold is a literal, not FRIEND_TAGS.length — someone who used
    // eight tags keeps the medal the day a ninth is added to the registry.
    const rolodex = RARE_ACHIEVEMENTS.find((m) => m.id === 'rolodex')!
    expect(rolodex.threshold).toBeLessThanOrEqual(FRIEND_TAGS.length)
    expect(rare(computeReputation(stats({ tagKindsUsed: 8 })), 'rolodex').earned).toBe(true)
  })

  it('pays no raw points for tagging — only the tier bonus', () => {
    // Tags are private labels applied for free. Paying per unit would turn
    // points into a reward for relabelling your own address book.
    const base = computeReputation(stats()).points
    const tagged = computeReputation(stats({ closeTags: 1 })).points

    // Exactly one bronze tier's worth, no per-unit weight on top.
    expect(tagged - base).toBe(20)

    // Ten more friends is still only the silver crossing, not ten units of pay.
    const silver = computeReputation(stats({ closeTags: 10 })).points
    expect(silver - base).toBe(40)
  })

  it('announces a tag badge once, like any other', () => {
    const before = computeReputation(stats({ closeTags: 1 }))
    const seen = seenTiersFrom(before)
    const after = computeReputation(stats({ closeTags: 10 }))

    const unlocks = diffTierUnlocks(seen, after)
    expect(unlocks).toEqual([{
      id: friendTagBadgeId('close'),
      icon: friendTagStyle('close').icon,
      tier: 2,
      // Silver only (bronze was seen), at the token tag rate.
      credits: TAG_TIER_REWARD_CREDITS[1]
    }])
    expect(diffTierUnlocks(seenTiersFrom(after), after)).toEqual([])
  })
})

describe('badge credit rewards', () => {
  const tagBadgeIds = new Set(FRIEND_TAGS.map(friendTagBadgeId))
  const tagMedalIds = new Set(['tagPartner', 'tagLove', 'rolodex'])

  it('prices every badge — no tier or medal pays nothing', () => {
    for (const def of ACHIEVEMENTS) {
      for (const tier of [1, 2, 3] as const) expect(badgeRewardCredits(def.id, tier), `${def.id}@${tier}`).toBeGreaterThan(0)
      // Ladders pay more the higher the bar.
      expect(badgeRewardCredits(def.id, 1)).toBeLessThan(badgeRewardCredits(def.id, 2))
      expect(badgeRewardCredits(def.id, 2)).toBeLessThan(badgeRewardCredits(def.id, 3))
    }
    for (const def of [...RARE_ACHIEVEMENTS, ...LEGENDARY_ACHIEVEMENTS]) {
      expect(badgeRewardCredits(def.id, 3), def.id).toBeGreaterThan(0)
    }
  })

  it('pays the family schedule: regular tiers, rare and legendary medals', () => {
    expect(badgeRewardCredits('storyteller', 1)).toBe(TIER_REWARD_CREDITS[0])
    expect(badgeRewardCredits('storyteller', 2)).toBe(TIER_REWARD_CREDITS[1])
    expect(badgeRewardCredits('storyteller', 3)).toBe(TIER_REWARD_CREDITS[2])
    expect(badgeRewardCredits('oracle', 3)).toBe(RARE_REWARD_CREDITS)
    expect(badgeRewardCredits('immortal', 3)).toBe(LEGENDARY_REWARD_CREDITS)
    expect(RARE_REWARD_CREDITS).toBeGreaterThan(TIER_REWARD_CREDITS[2])
    expect(LEGENDARY_REWARD_CREDITS).toBeGreaterThan(RARE_REWARD_CREDITS)
  })

  it('pays nothing for a locked tier or a badge it does not know', () => {
    expect(badgeRewardCredits('storyteller', 0)).toBe(0)
    expect(badgeRewardCredits('notABadge', 3)).toBe(0)
  })

  it('pays friend-tag badges a token amount — the address book cannot mint credits', () => {
    for (const tag of FRIEND_TAGS) {
      const id = friendTagBadgeId(tag)
      if (!ACHIEVEMENTS.some((def) => def.id === id)) continue
      expect(badgeRewardCredits(id, 1), id).toBe(TAG_TIER_REWARD_CREDITS[0])
      expect(badgeRewardCredits(id, 3), id).toBe(TAG_TIER_REWARD_CREDITS[2])
      expect(badgeRewardCredits(id, 3)).toBeLessThan(TIER_REWARD_CREDITS[0] * 3)
    }
    for (const id of tagMedalIds) {
      expect(badgeRewardCredits(id, 3), id).toBe(TAG_PRESTIGE_REWARD_CREDITS)
      expect(badgeRewardCredits(id, 3)).toBeLessThan(RARE_REWARD_CREDITS)
    }
    // Everything a single tag per relationship (+ partner, love, all eight kinds)
    // unlocks at once stays a small fraction of the signup grant.
    let oneTagEach = 0
    for (const def of ACHIEVEMENTS) if (tagBadgeIds.has(def.id)) oneTagEach += badgeRewardCredits(def.id, 1)
    for (const id of tagMedalIds) oneTagEach += badgeRewardCredits(id, 3)
    expect(oneTagEach).toBeLessThan(SIGNUP_BONUS_CREDITS / 4)
  })

  it('every regular bronze a fresh account can reach stays within the signup grant', () => {
    let allBronze = 0
    for (const def of ACHIEVEMENTS) if (!tagBadgeIds.has(def.id)) allBronze += badgeRewardCredits(def.id, 1)
    expect(allBronze).toBeLessThan(SIGNUP_BONUS_CREDITS)
  })

  it('lists every earned tier as its own reward — a gold badge owes bronze, silver and gold', () => {
    const summary = computeReputation(stats({ posts: 50, followers: 1000 }))
    const rewards = earnedBadgeRewards(summary)
    const keys = rewards.map((r) => badgeRewardKey(r.id, r.tier))
    expect(keys).toEqual(expect.arrayContaining(['storyteller:1', 'storyteller:2', 'storyteller:3']))
    expect(rewards.find((r) => r.id === 'storyteller' && r.tier === 3)?.credits).toBe(TIER_REWARD_CREDITS[2])
    // Medals ride along at tier 3, flagged by family.
    expect(rewards.find((r) => r.id === 'luminary')).toMatchObject({ tier: 3, legendary: true, credits: LEGENDARY_REWARD_CREDITS })
    expect(rewards.find((r) => r.id === 'magnet' && r.tier === 3)).toBeDefined()
    // Nothing locked sneaks in.
    expect(rewards.some((r) => r.id === 'automator')).toBe(false)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('an unlock that jumps several tiers announces their credits summed', () => {
    const summary = computeReputation(stats({ posts: 50 }))
    const fromLocked = diffTierUnlocks({}, summary).find((u) => u.id === 'storyteller')
    expect(fromLocked?.credits).toBe(TIER_REWARD_CREDITS[0] + TIER_REWARD_CREDITS[1] + TIER_REWARD_CREDITS[2])

    const fromSilver = diffTierUnlocks({ storyteller: 2 }, summary).find((u) => u.id === 'storyteller')
    expect(fromSilver?.credits).toBe(TIER_REWARD_CREDITS[2])
  })

  it('totals a ladder up to the tier worn, but pays a medal exactly once', () => {
    // A gold badge has been paid bronze + silver + gold.
    expect(badgeRewardTotal('storyteller', 3)).toBe(
      TIER_REWARD_CREDITS[0] + TIER_REWARD_CREDITS[1] + TIER_REWARD_CREDITS[2]
    )
    expect(badgeRewardTotal('storyteller', 1)).toBe(TIER_REWARD_CREDITS[0])
    expect(badgeRewardTotal('storyteller', 0)).toBe(0)
    // A medal is one bar: its total is its price, NOT three times the tier rate.
    expect(badgeRewardTotal('oracle', 3)).toBe(RARE_REWARD_CREDITS)
    expect(badgeRewardTotal('immortal', 3)).toBe(LEGENDARY_REWARD_CREDITS)
  })

  it('a medal unlock carries its medal price', () => {
    const summary = computeReputation(stats({ followers: 1000, friends: 100 }))
    const unlocks = diffTierUnlocks({}, summary)
    expect(unlocks.find((u) => u.id === 'luminary')?.credits).toBe(LEGENDARY_REWARD_CREDITS)
    expect(unlocks.find((u) => u.id === 'dynasty')?.credits).toBe(RARE_REWARD_CREDITS)
  })
})
