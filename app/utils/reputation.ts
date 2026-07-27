// Reputation scoring: pure math over a snapshot of the user's Nexow activity.
// GitHub-achievements-style: each achievement has three tiers (bronze → silver
// → gold thresholds on one stat), plus one-shot legendary medals with a single
// ultra threshold; points are a weighted sum of raw activity plus a bonus per
// earned tier or medal; levels bucket total points. Client-computed from data
// the user can already read — private to the owner (a server-side public
// version can layer on later without changing these shapes).

export interface ReputationStats {
  posts: number
  likesReceived: number
  commentsReceived: number
  commentsWritten: number
  followers: number
  following: number
  contacts: number
  widgetsBuilt: number
  assetsPublished: number
  installsReceived: number
  boards: number
  bots: number
  likesGiven: number
  reactionsGiven: number
  reportsFiled: number
  /** Posts created between 00:00–04:59 UTC. */
  nightPosts: number
  dmThreads: number
  accountAgeDays: number
}

/** 0 = locked, 1..3 = bronze/silver/gold. */
export type AchievementTier = 0 | 1 | 2 | 3

export interface AchievementDef {
  id: string
  icon: string
  stat: keyof ReputationStats
  /** Bronze / silver / gold thresholds, strictly increasing. */
  tiers: readonly [number, number, number]
}

// Ids are i18n leaves: account.reputation.achievements.<id>.{title,desc}.
export const ACHIEVEMENTS: readonly AchievementDef[] = [
  { id: 'pioneer', icon: 'i-lucide-rocket', stat: 'accountAgeDays', tiers: [1, 30, 365] },
  { id: 'storyteller', icon: 'i-lucide-square-pen', stat: 'posts', tiers: [1, 10, 50] },
  { id: 'crowdPleaser', icon: 'i-lucide-heart', stat: 'likesReceived', tiers: [10, 100, 1000] },
  { id: 'conversationalist', icon: 'i-lucide-message-circle', stat: 'commentsWritten', tiers: [10, 100, 500] },
  { id: 'hypeTrain', icon: 'i-lucide-megaphone', stat: 'commentsReceived', tiers: [10, 100, 500] },
  { id: 'magnet', icon: 'i-lucide-users', stat: 'followers', tiers: [5, 25, 100] },
  { id: 'socialButterfly', icon: 'i-lucide-sparkles', stat: 'following', tiers: [10, 50, 200] },
  { id: 'innerCircle', icon: 'i-lucide-handshake', stat: 'contacts', tiers: [3, 10, 25] },
  { id: 'architect', icon: 'i-lucide-blocks', stat: 'widgetsBuilt', tiers: [1, 10, 50] },
  { id: 'shipwright', icon: 'i-lucide-package', stat: 'assetsPublished', tiers: [1, 5, 20] },
  { id: 'sensation', icon: 'i-lucide-flame', stat: 'installsReceived', tiers: [10, 100, 1000] },
  { id: 'curator', icon: 'i-lucide-layout-dashboard', stat: 'boards', tiers: [1, 5, 15] },
  { id: 'automator', icon: 'i-lucide-bot', stat: 'bots', tiers: [1, 3, 10] },
  { id: 'bugHunter', icon: 'i-lucide-bug', stat: 'reportsFiled', tiers: [1, 5, 25] },
  { id: 'cheerleader', icon: 'i-lucide-party-popper', stat: 'likesGiven', tiers: [25, 250, 1000] },
  { id: 'emojiSommelier', icon: 'i-lucide-smile-plus', stat: 'reactionsGiven', tiers: [10, 100, 500] },
  { id: 'nightOwl', icon: 'i-lucide-moon', stat: 'nightPosts', tiers: [1, 15, 75] },
  { id: 'penPal', icon: 'i-lucide-mail', stat: 'dmThreads', tiers: [1, 10, 40] }
] as const

export interface LegendaryDef {
  id: string
  icon: string
  stat: keyof ReputationStats
  /** Single ultra threshold, far beyond the gold tier on the same stat. */
  threshold: number
}

// One-shot prestige medals: no tiers, just an outrageous bar. Ids share the
// achievements i18n namespace: account.reputation.achievements.<id>.{title,desc}.
export const LEGENDARY_ACHIEVEMENTS: readonly LegendaryDef[] = [
  { id: 'immortal', icon: 'i-lucide-hourglass', stat: 'accountAgeDays', threshold: 1000 },
  { id: 'folkHero', icon: 'i-lucide-crown', stat: 'likesReceived', threshold: 10000 },
  { id: 'luminary', icon: 'i-lucide-sun', stat: 'followers', threshold: 1000 },
  { id: 'blockbuster', icon: 'i-lucide-trophy', stat: 'installsReceived', threshold: 10000 },
  { id: 'grandArchitect', icon: 'i-lucide-castle', stat: 'widgetsBuilt', threshold: 250 },
  { id: 'overmind', icon: 'i-lucide-brain-circuit', stat: 'bots', threshold: 50 }
] as const

/** Raw-activity weights (points per unit). nightPosts is badge-only (subset of posts). */
const POINT_WEIGHTS: Partial<Record<keyof ReputationStats, number>> = {
  posts: 5,
  likesReceived: 2,
  commentsReceived: 1,
  commentsWritten: 1,
  followers: 3,
  following: 1,
  contacts: 2,
  widgetsBuilt: 5,
  assetsPublished: 25,
  installsReceived: 10,
  boards: 10,
  bots: 15,
  likesGiven: 1,
  reactionsGiven: 1,
  reportsFiled: 10,
  dmThreads: 5
}

/** Flat bonus per achievement tier earned. */
const TIER_BONUS = 20

/** Flat bonus per legendary medal earned. */
const LEGENDARY_BONUS = 250

export interface ReputationLevelDef {
  id: 'bronze' | 'silver' | 'gold' | 'platinum' | 'legend'
  min: number
}

export const REPUTATION_LEVELS: readonly ReputationLevelDef[] = [
  { id: 'bronze', min: 0 },
  { id: 'silver', min: 250 },
  { id: 'gold', min: 1000 },
  { id: 'platinum', min: 5000 },
  { id: 'legend', min: 20000 }
] as const

export interface AchievementState extends AchievementDef {
  value: number
  tier: AchievementTier
  /** Next tier's threshold; null at gold. */
  nextThreshold: number | null
  /** 0..1 toward the next tier (1 at gold). */
  progress: number
}

export interface LegendaryState extends LegendaryDef {
  value: number
  earned: boolean
  /** 0..1 toward the threshold (1 once earned). */
  progress: number
}

export interface ReputationSummary {
  points: number
  level: ReputationLevelDef
  nextLevel: ReputationLevelDef | null
  /** 0..1 through the current level's band (1 at legend). */
  levelProgress: number
  achievements: AchievementState[]
  earnedTiers: number
  earnedCount: number
  legendary: LegendaryState[]
  legendaryEarned: number
}

function tierFor(value: number, tiers: readonly [number, number, number]): AchievementTier {
  if (value >= tiers[2]) return 3
  if (value >= tiers[1]) return 2
  if (value >= tiers[0]) return 1
  return 0
}

/** Last-seen earned tiers, keyed by achievement id (persisted per account). */
export type SeenTiers = Record<string, AchievementTier>

export interface TierUnlock {
  id: string
  icon: string
  tier: Exclude<AchievementTier, 0>
  /** True for a legendary medal (single-threshold; announce as "Legend"). */
  legendary?: boolean
}

/**
 * Tiers newly crossed since `seen`. A null snapshot is a BASELINE (first run
 * on this device/account): nothing announces and the caller just stores the
 * current tiers — otherwise a fresh device would toast the whole history.
 * Legendary medals share the same map, stored at the max tier once earned.
 */
export function diffTierUnlocks(seen: SeenTiers | null, summary: ReputationSummary): TierUnlock[] {
  if (!seen) return []
  const tiers: TierUnlock[] = summary.achievements
    .filter((achievement) => achievement.tier > 0 && achievement.tier > (seen[achievement.id] ?? 0))
    .map((achievement) => ({
      id: achievement.id,
      icon: achievement.icon,
      tier: achievement.tier as Exclude<AchievementTier, 0>
    }))
  const legendary: TierUnlock[] = summary.legendary
    .filter((medal) => medal.earned && !(seen[medal.id] ?? 0))
    .map((medal) => ({ id: medal.id, icon: medal.icon, tier: 3, legendary: true }))
  return [...tiers, ...legendary]
}

/** The snapshot to persist after announcing (earned tiers only). */
export function seenTiersFrom(summary: ReputationSummary): SeenTiers {
  const seen: SeenTiers = {}
  for (const achievement of summary.achievements) {
    if (achievement.tier > 0) seen[achievement.id] = achievement.tier
  }
  for (const medal of summary.legendary) {
    if (medal.earned) seen[medal.id] = 3
  }
  return seen
}

export function computeReputation(stats: ReputationStats): ReputationSummary {
  const achievements: AchievementState[] = ACHIEVEMENTS.map((def) => {
    const value = Math.max(0, stats[def.stat] ?? 0)
    const tier = tierFor(value, def.tiers)
    // Band floors per tier: locked starts at 0, each earned tier at its threshold.
    const floors = [0, def.tiers[0], def.tiers[1], def.tiers[2]] as const
    const nextThreshold = tier === 3 ? null : def.tiers[tier]
    const prevThreshold = floors[tier]
    const progress = nextThreshold === null
      ? 1
      : Math.min(1, Math.max(0, (value - prevThreshold) / (nextThreshold - prevThreshold)))
    return { ...def, value, tier, nextThreshold, progress }
  })

  const legendary: LegendaryState[] = LEGENDARY_ACHIEVEMENTS.map((def) => {
    const value = Math.max(0, stats[def.stat] ?? 0)
    const earned = value >= def.threshold
    return { ...def, value, earned, progress: earned ? 1 : Math.min(1, value / def.threshold) }
  })

  const earnedTiers = achievements.reduce((sum, a) => sum + a.tier, 0)
  const earnedCount = achievements.filter((a) => a.tier > 0).length
  const legendaryEarned = legendary.filter((medal) => medal.earned).length

  let points = earnedTiers * TIER_BONUS + legendaryEarned * LEGENDARY_BONUS
  for (const [stat, weight] of Object.entries(POINT_WEIGHTS) as Array<[keyof ReputationStats, number]>) {
    points += Math.max(0, stats[stat] ?? 0) * weight
  }
  points = Math.round(points)

  let level: ReputationLevelDef = REPUTATION_LEVELS[0]!
  for (const candidate of REPUTATION_LEVELS) {
    if (points >= candidate.min) level = candidate
  }
  const levelIndex = REPUTATION_LEVELS.indexOf(level)
  const nextLevel = REPUTATION_LEVELS[levelIndex + 1] ?? null
  const levelProgress = nextLevel
    ? Math.min(1, Math.max(0, (points - level.min) / (nextLevel.min - level.min)))
    : 1

  return { points, level, nextLevel, levelProgress, achievements, earnedTiers, earnedCount, legendary, legendaryEarned }
}
