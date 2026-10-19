import { FRIEND_TAGS, friendTagStyle, type FriendTag } from '~/utils/community/friendTags'

// Reputation scoring: pure math over a snapshot of the user's Nexow activity.
// GitHub-achievements-style: each achievement has three tiers (bronze → silver
// → gold thresholds on one stat), plus one-shot rare and legendary medals with
// a single hard threshold; points are a weighted sum of raw activity plus a
// bonus per earned tier or medal; levels bucket total points. Client-computed
// from data the user can already read — private to the owner (a server-side
// public version can layer on later without changing these shapes).

/**
 * One count per friend tag: how many friends the owner filed under it.
 * Derived from the tag registry so a new tag cannot be added without deciding
 * what it means for reputation — the key appears here, and every construction
 * site stops compiling until it is filled in.
 */
export type FriendTagStats = Record<`${FriendTag}Tags`, number>

/** The stat key a tag's badge reads. */
export function friendTagStatKey(tag: FriendTag): keyof FriendTagStats {
  return `${tag}Tags`
}

/** The achievement id a tag's badge uses — also its i18n leaf. */
export function friendTagBadgeId(tag: FriendTag): string {
  return `tag${tag.charAt(0).toUpperCase()}${tag.slice(1)}`
}

export interface ReputationStats extends FriendTagStats {
  /** Distinct tags the owner has used at least once (breadth, not depth). */
  tagKindsUsed: number
  posts: number
  likesReceived: number
  commentsReceived: number
  commentsWritten: number
  followers: number
  following: number
  friends: number
  widgetsBuilt: number
  assetsPublished: number
  installsReceived: number
  boards: number
  /** Widget backends the account has deployed (widget_app_deployments). */
  backends: number
  likesGiven: number
  reactionsGiven: number
  reportsFiled: number
  /** "Went well" thumbs-ups on widget chat build turns. */
  buildLikesGiven: number
  /** "Report build" flags filed from widget chat build turns. */
  buildReportsFiled: number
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
  /** Credits paid per tier; defaults to TIER_REWARD_CREDITS (see badgeRewardCredits). */
  rewards?: readonly [number, number, number]
}

// ---------------------------------------------------------------------------
// Credit rewards. Points are a score; these are MONEY — credits paid into the
// prepaid ledger (the same balance a widget build spends) the moment a tier or
// medal is earned. Paid once per (badge, tier), and only after the server has
// recomputed the stats itself (server/api/reputation/claim-rewards →
// claim_badge_rewards in 0147): the client's view of its own badges is a
// display, never a claim.
//
// Sized in REAL COST, in 50-token credits (1,000 ≈ one widget build ≈ $0.75 of
// provider spend): a gold tier pays about a build, a legendary medal about five.
// These were divided by 50 with the credit re-peg (0165) so the money they mint
// stayed exactly what it was — they are deliberately NOT a fraction of the 100k
// welcome grant, which became fifty times more valuable in that move. Friend
// tags are the exception: a tag is a private label the owner applies for free
// (the same reason they earn no points per unit), so their badges pay a token
// amount — enough to be a reward, too little to be worth relabelling an
// address book for.
// ---------------------------------------------------------------------------

/** Credits per tier (bronze / silver / gold) for a regular tiered badge. */
export const TIER_REWARD_CREDITS: readonly [number, number, number] = [50, 200, 800]

/** Credits per tier for a friend-tag badge (free to earn → token reward). */
export const TAG_TIER_REWARD_CREDITS: readonly [number, number, number] = [10, 40, 100]

/** Credits for a rare medal. */
export const RARE_REWARD_CREDITS = 2_000

/** Credits for a legendary medal. */
export const LEGENDARY_REWARD_CREDITS = 5_000

/** Credits for the tag-based rare medals (partner / love / rolodex). */
export const TAG_PRESTIGE_REWARD_CREDITS = 100

/**
 * Thresholds per friend tag, scaled to how many people that relationship
 * plausibly covers — a gold "Family" at thirty would be nonsense, and a gold
 * "Friend" at three would be free.
 *
 * `partner` and `love` are deliberately absent: each is a one-person
 * relationship, so they are single-threshold RARE medals below rather than
 * three-tier badges. Tiers must strictly increase, and "gold: three partners"
 * is not a ladder this app should be drawing.
 *
 * A tag with no entry here simply has no tiered badge. Adding a tag to the
 * registry still forces a decision, because ReputationStats gains its key and
 * every construction site stops compiling.
 */
const FRIEND_TAG_TIERS: Partial<Record<FriendTag, readonly [number, number, number]>> = {
  close: [1, 10, 30],
  family: [1, 5, 15],
  work: [1, 10, 30],
  team: [1, 8, 25],
  school: [1, 5, 20],
  mentor: [1, 3, 10],
  favorite: [1, 5, 15]
}

/** Each tag's badge wears the tag's own icon, so a gold Work badge and a Work
 *  chip on a friend are visibly the same thing. */
function friendTagAchievements(): AchievementDef[] {
  return FRIEND_TAGS.flatMap((tag) => {
    const tiers = FRIEND_TAG_TIERS[tag]
    if (!tiers) return []
    return [{
      id: friendTagBadgeId(tag),
      icon: friendTagStyle(tag).icon,
      stat: friendTagStatKey(tag),
      tiers,
      rewards: TAG_TIER_REWARD_CREDITS
    }]
  })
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
  { id: 'innerCircle', icon: 'i-lucide-handshake', stat: 'friends', tiers: [3, 10, 25] },
  { id: 'architect', icon: 'i-lucide-blocks', stat: 'widgetsBuilt', tiers: [1, 10, 50] },
  { id: 'shipwright', icon: 'i-lucide-package', stat: 'assetsPublished', tiers: [1, 5, 20] },
  { id: 'sensation', icon: 'i-lucide-flame', stat: 'installsReceived', tiers: [10, 100, 1000] },
  { id: 'curator', icon: 'i-lucide-layout-dashboard', stat: 'boards', tiers: [1, 5, 15] },
  { id: 'automator', icon: 'i-lucide-server', stat: 'backends', tiers: [1, 3, 10] },
  { id: 'bugHunter', icon: 'i-lucide-bug', stat: 'reportsFiled', tiers: [1, 5, 25] },
  { id: 'cheerleader', icon: 'i-lucide-party-popper', stat: 'likesGiven', tiers: [25, 250, 1000] },
  { id: 'emojiSommelier', icon: 'i-lucide-smile-plus', stat: 'reactionsGiven', tiers: [10, 100, 500] },
  // Widget chat build feedback — the "Went well" / "Report build" row under
  // settled assistant turns in PromptChat. Separate from community likes/reports
  // so Cheerleader and Bug hunter stay about the feed, not codegen QA.
  { id: 'greenLight', icon: 'i-lucide-thumbs-up', stat: 'buildLikesGiven', tiers: [1, 10, 50] },
  { id: 'buildFlagger', icon: 'i-lucide-flag', stat: 'buildReportsFiled', tiers: [1, 5, 25] },
  { id: 'nightOwl', icon: 'i-lucide-moon', stat: 'nightPosts', tiers: [1, 15, 75] },
  { id: 'penPal', icon: 'i-lucide-mail', stat: 'dmThreads', tiers: [1, 10, 40] },
  ...friendTagAchievements()
] as const

/** Single-threshold prestige medal (rare or legendary). */
export interface PrestigeDef {
  id: string
  icon: string
  stat: keyof ReputationStats
  /** Single hard threshold, past the gold tier on the same stat. */
  threshold: number
  /** Credits paid on unlock; defaults to the family's schedule (see badgeRewardCredits). */
  reward?: number
}

/** @deprecated Prefer PrestigeDef — kept as an alias for call sites. */
export type LegendaryDef = PrestigeDef

// Rare medals: hard one-shots past gold, below legendary. Ids share the
// achievements i18n namespace: account.reputation.achievements.<id>.{title,desc}.
export const RARE_ACHIEVEMENTS: readonly PrestigeDef[] = [
  { id: 'oracle', icon: 'i-lucide-scroll-text', stat: 'posts', threshold: 500 },
  { id: 'agora', icon: 'i-lucide-messages-square', stat: 'commentsWritten', threshold: 5000 },
  { id: 'catalyst', icon: 'i-lucide-zap', stat: 'commentsReceived', threshold: 5000 },
  { id: 'foundry', icon: 'i-lucide-factory', stat: 'assetsPublished', threshold: 100 },
  { id: 'pantheon', icon: 'i-lucide-landmark', stat: 'boards', threshold: 75 },
  { id: 'dynasty', icon: 'i-lucide-gem', stat: 'friends', threshold: 100 },
  { id: 'warden', icon: 'i-lucide-shield-check', stat: 'reportsFiled', threshold: 100 },
  { id: 'benefactor', icon: 'i-lucide-hand-heart', stat: 'likesGiven', threshold: 10000 },
  { id: 'midnightSun', icon: 'i-lucide-moon-star', stat: 'nightPosts', threshold: 500 },
  { id: 'nexus', icon: 'i-lucide-radio-tower', stat: 'dmThreads', threshold: 200 },
  // A partner / love tag is one person, so each is one medal rather than a ladder.
  { id: 'tagPartner', icon: 'i-lucide-handshake', stat: 'partnerTags', threshold: 1, reward: TAG_PRESTIGE_REWARD_CREDITS },
  { id: 'tagLove', icon: 'i-lucide-heart', stat: 'loveTags', threshold: 1, reward: TAG_PRESTIGE_REWARD_CREDITS },
  // Breadth across the tag set. The threshold is a LITERAL, not FRIEND_TAGS.length:
  // tying it to the registry would un-earn the medal for everyone the day a ninth
  // tag ships, and an earned badge must never be taken back.
  // An address-card glyph, deliberately: the badge is about keeping a filing
  // system, which is what a rolodex is — nothing to do with the friend relation.
  { id: 'rolodex', icon: 'i-lucide-contact-round', stat: 'tagKindsUsed', threshold: 8, reward: TAG_PRESTIGE_REWARD_CREDITS }
] as const

// One-shot ultra prestige medals: no tiers, just an outrageous bar.
export const LEGENDARY_ACHIEVEMENTS: readonly PrestigeDef[] = [
  { id: 'immortal', icon: 'i-lucide-hourglass', stat: 'accountAgeDays', threshold: 1000 },
  { id: 'folkHero', icon: 'i-lucide-crown', stat: 'likesReceived', threshold: 10000 },
  { id: 'luminary', icon: 'i-lucide-sun', stat: 'followers', threshold: 1000 },
  { id: 'blockbuster', icon: 'i-lucide-trophy', stat: 'installsReceived', threshold: 10000 },
  { id: 'grandArchitect', icon: 'i-lucide-castle', stat: 'widgetsBuilt', threshold: 250 },
  { id: 'overmind', icon: 'i-lucide-brain-circuit', stat: 'backends', threshold: 50 }
] as const

/**
 * Raw-activity weights (points per unit). nightPosts is badge-only (subset of
 * posts). Friend tags are badge-only too, and on purpose: a tag is a private
 * label the owner applies for free, so paying per unit would make points a
 * reward for relabelling your address book. The tier bonuses are enough — and
 * they are bounded by having the friends in the first place.
 */
const POINT_WEIGHTS: Partial<Record<keyof ReputationStats, number>> = {
  posts: 5,
  likesReceived: 2,
  commentsReceived: 1,
  commentsWritten: 1,
  followers: 3,
  following: 1,
  friends: 2,
  widgetsBuilt: 5,
  assetsPublished: 25,
  installsReceived: 10,
  boards: 10,
  backends: 15,
  likesGiven: 1,
  reactionsGiven: 1,
  reportsFiled: 10,
  // Build likes are one-click but version-unique and rate-capped, so they pay
  // a little more than a feed like. Build reports take a written message — same
  // weight as community reports.
  buildLikesGiven: 2,
  buildReportsFiled: 10,
  dmThreads: 5
}

/** Flat bonus per achievement tier earned. */
const TIER_BONUS = 20

/** Flat bonus per rare medal earned. */
const RARE_BONUS = 100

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

export interface PrestigeState extends PrestigeDef {
  value: number
  earned: boolean
  /** 0..1 toward the threshold (1 once earned). */
  progress: number
}

/** @deprecated Prefer PrestigeState. */
export type LegendaryState = PrestigeState

export interface ReputationSummary {
  points: number
  level: ReputationLevelDef
  nextLevel: ReputationLevelDef | null
  /** 0..1 through the current level's band (1 at legend). */
  levelProgress: number
  achievements: AchievementState[]
  earnedTiers: number
  earnedCount: number
  rare: PrestigeState[]
  rareEarned: number
  legendary: PrestigeState[]
  legendaryEarned: number
}

function tierFor(value: number, tiers: readonly [number, number, number]): AchievementTier {
  if (value >= tiers[2]) return 3
  if (value >= tiers[1]) return 2
  if (value >= tiers[0]) return 1
  return 0
}

function prestigeStates(defs: readonly PrestigeDef[], stats: ReputationStats): PrestigeState[] {
  return defs.map((def) => {
    const value = Math.max(0, stats[def.stat] ?? 0)
    const earned = value >= def.threshold
    return { ...def, value, earned, progress: earned ? 1 : Math.min(1, value / def.threshold) }
  })
}

/** Last-seen earned tiers, keyed by achievement id (persisted per account). */
export type SeenTiers = Record<string, AchievementTier>

export interface TierUnlock {
  id: string
  icon: string
  tier: Exclude<AchievementTier, 0>
  /** Rare medal (single-threshold; announce as "Rare"). */
  rare?: boolean
  /** Legendary medal (single-threshold; announce as "Legend"). */
  legendary?: boolean
  /**
   * Credits this unlock pays — every tier crossed since `seen`, summed, so a
   * badge that jumps from locked straight to gold announces bronze + silver +
   * gold together rather than gold alone.
   */
  credits: number
}

/**
 * Tiers newly crossed since `seen`. A null snapshot is a BASELINE (first run
 * on this device/account): nothing announces and the caller just stores the
 * current tiers — otherwise a fresh device would toast the whole history.
 * Rare/legendary medals share the same map, stored at the max tier once earned.
 */
export function diffTierUnlocks(seen: SeenTiers | null, summary: ReputationSummary): TierUnlock[] {
  if (!seen) return []
  const tiers: TierUnlock[] = summary.achievements
    .filter((achievement) => achievement.tier > 0 && achievement.tier > (seen[achievement.id] ?? 0))
    .map((achievement) => ({
      id: achievement.id,
      icon: achievement.icon,
      tier: achievement.tier as Exclude<AchievementTier, 0>,
      credits: rewardBetween(achievement.id, seen[achievement.id] ?? 0, achievement.tier)
    }))
  const rare: TierUnlock[] = summary.rare
    .filter((medal) => medal.earned && !(seen[medal.id] ?? 0))
    .map((medal) => ({ id: medal.id, icon: medal.icon, tier: 3, rare: true, credits: badgeRewardCredits(medal.id, 3) }))
  const legendary: TierUnlock[] = summary.legendary
    .filter((medal) => medal.earned && !(seen[medal.id] ?? 0))
    .map((medal) => ({ id: medal.id, icon: medal.icon, tier: 3, legendary: true, credits: badgeRewardCredits(medal.id, 3) }))
  return [...tiers, ...rare, ...legendary]
}

/** Credits a badge pays at one tier. Rare / legendary medals are tier 3. 0 when locked or unknown. */
export function badgeRewardCredits(id: string, tier: AchievementTier): number {
  if (tier <= 0) return 0
  const achievement = ACHIEVEMENTS.find((def) => def.id === id)
  if (achievement) return (achievement.rewards ?? TIER_REWARD_CREDITS)[tier - 1] ?? 0
  const rare = RARE_ACHIEVEMENTS.find((def) => def.id === id)
  if (rare) return rare.reward ?? RARE_REWARD_CREDITS
  const legendary = LEGENDARY_ACHIEVEMENTS.find((def) => def.id === id)
  if (legendary) return legendary.reward ?? LEGENDARY_REWARD_CREDITS
  return 0
}

/** Credits for every tier in (from, to] — what a jump of several tiers pays at once. */
function rewardBetween(id: string, from: AchievementTier, to: AchievementTier): number {
  if (!ACHIEVEMENTS.some((def) => def.id === id)) return to > from ? badgeRewardCredits(id, to) : 0
  let total = 0
  for (let tier = from + 1; tier <= to; tier++) total += badgeRewardCredits(id, tier as AchievementTier)
  return total
}

/**
 * Everything a badge has paid by the time it wears `tier`: bronze + silver + gold
 * for a gold ladder badge, the single medal price for a rare / legendary one.
 * The number a tooltip or a showcase chip should quote for an earned badge.
 */
export function badgeRewardTotal(id: string, tier: AchievementTier): number {
  return rewardBetween(id, 0, tier)
}

/** One (badge, tier) the ledger pays for. */
export interface BadgeReward {
  id: string
  tier: Exclude<AchievementTier, 0>
  credits: number
  rare?: boolean
  legendary?: boolean
}

/** The key a reward is paid under — the unit the server grants once. */
export function badgeRewardKey(id: string, tier: number): string {
  return `${id}:${tier}`
}

/**
 * Every (badge, tier) the summary has earned, each with what it pays — the
 * claimable set. A gold badge lists bronze, silver AND gold: each tier is its
 * own reward, paid once, so an account that crossed three bars between two
 * looks is owed three grants, not one.
 */
export function earnedBadgeRewards(summary: ReputationSummary): BadgeReward[] {
  const out: BadgeReward[] = []
  for (const achievement of summary.achievements) {
    for (let tier = 1; tier <= achievement.tier; tier++) {
      const t = tier as Exclude<AchievementTier, 0>
      out.push({ id: achievement.id, tier: t, credits: badgeRewardCredits(achievement.id, t) })
    }
  }
  for (const medal of summary.rare) {
    if (medal.earned) out.push({ id: medal.id, tier: 3, credits: badgeRewardCredits(medal.id, 3), rare: true })
  }
  for (const medal of summary.legendary) {
    if (medal.earned) out.push({ id: medal.id, tier: 3, credits: badgeRewardCredits(medal.id, 3), legendary: true })
  }
  return out.filter((reward) => reward.credits > 0)
}

/**
 * The seen snapshot to persist after announcing: the previous snapshot advanced
 * by the current earned tiers, keeping the MAX per id. "Seen" means "already
 * announced", and an announcement can't be taken back — so a stat that reads
 * lower than before (deleted widgets, or a transient zero from a store that
 * hasn't hydrated / a failed count query) must never erase history, or the next
 * accurate snapshot would re-announce a badge the user already saw.
 */
export function advanceSeenTiers(prev: SeenTiers | null, summary: ReputationSummary): SeenTiers {
  const seen: SeenTiers = { ...(prev ?? {}) }
  for (const [id, tier] of Object.entries(seenTiersFrom(summary))) {
    if (tier > (seen[id] ?? 0)) seen[id] = tier
  }
  return seen
}

/** The current earned tiers only (see advanceSeenTiers for what to persist). */
export function seenTiersFrom(summary: ReputationSummary): SeenTiers {
  const seen: SeenTiers = {}
  for (const achievement of summary.achievements) {
    if (achievement.tier > 0) seen[achievement.id] = achievement.tier
  }
  for (const medal of summary.rare) {
    if (medal.earned) seen[medal.id] = 3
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

  const rare = prestigeStates(RARE_ACHIEVEMENTS, stats)
  const legendary = prestigeStates(LEGENDARY_ACHIEVEMENTS, stats)

  const earnedTiers = achievements.reduce((sum, a) => sum + a.tier, 0)
  const earnedCount = achievements.filter((a) => a.tier > 0).length
  const rareEarned = rare.filter((medal) => medal.earned).length
  const legendaryEarned = legendary.filter((medal) => medal.earned).length

  let points = earnedTiers * TIER_BONUS + rareEarned * RARE_BONUS + legendaryEarned * LEGENDARY_BONUS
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

  return {
    points,
    level,
    nextLevel,
    levelProgress,
    achievements,
    earnedTiers,
    earnedCount,
    rare,
    rareEarned,
    legendary,
    legendaryEarned
  }
}
