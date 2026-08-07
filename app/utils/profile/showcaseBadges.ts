// Public profile badge showcase: ordered ids the owner picked in Profile edit.
// Tiers are snapshotted at save so visitors can render hexes without computing
// private reputation. Icons resolve from the registry at display time.
import {
  ACHIEVEMENTS,
  LEGENDARY_ACHIEVEMENTS,
  RARE_ACHIEVEMENTS,
  type AchievementTier,
  type ReputationSummary
} from '~/utils/reputation'

export const SHOWCASE_BADGES_MAX = 6

export type ShowcaseBadgeKind = 'achievement' | 'rare' | 'legendary'

/** One badge pinned to a public profile (stored on `profiles.showcase_badges`). */
export interface ShowcaseBadge {
  id: string
  /** 1..3 for tiered achievements; prestige medals store 3. */
  tier: Exclude<AchievementTier, 0>
  kind: ShowcaseBadgeKind
}

export interface ShowcaseBadgeView extends ShowcaseBadge {
  icon: string
}

const TIER_VARIANTS = ['locked', 'bronze', 'silver', 'gold'] as const

export function showcaseHexVariant(
  badge: Pick<ShowcaseBadge, 'tier' | 'kind'>
): 'bronze' | 'silver' | 'gold' | 'rare' | 'legend' {
  if (badge.kind === 'legendary') return 'legend'
  if (badge.kind === 'rare') return 'rare'
  return TIER_VARIANTS[badge.tier] ?? 'bronze'
}

function lookupKind(id: string): ShowcaseBadgeKind | null {
  if (ACHIEVEMENTS.some((a) => a.id === id)) return 'achievement'
  if (RARE_ACHIEVEMENTS.some((a) => a.id === id)) return 'rare'
  if (LEGENDARY_ACHIEVEMENTS.some((a) => a.id === id)) return 'legendary'
  return null
}

export function showcaseBadgeIcon(id: string): string {
  return (
    ACHIEVEMENTS.find((a) => a.id === id)?.icon
    ?? RARE_ACHIEVEMENTS.find((a) => a.id === id)?.icon
    ?? LEGENDARY_ACHIEVEMENTS.find((a) => a.id === id)?.icon
    ?? 'i-lucide-award'
  )
}

/** Parse a DB/json value into a clean ordered list (unknown ids dropped). */
export function parseShowcaseBadges(raw: unknown): ShowcaseBadge[] {
  if (!Array.isArray(raw)) return []
  const out: ShowcaseBadge[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const id = typeof (entry as { id?: unknown }).id === 'string'
      ? (entry as { id: string }).id.trim()
      : ''
    if (!id || seen.has(id)) continue
    const kind = lookupKind(id)
    if (!kind) continue
    const tierRaw = Number((entry as { tier?: unknown }).tier)
    const tier = (kind === 'achievement'
      ? Math.min(3, Math.max(1, Number.isFinite(tierRaw) ? Math.trunc(tierRaw) : 1))
      : 3) as Exclude<AchievementTier, 0>
    seen.add(id)
    out.push({ id, tier, kind })
    if (out.length >= SHOWCASE_BADGES_MAX) break
  }
  return out
}

export function showcaseBadgeViews(raw: unknown): ShowcaseBadgeView[] {
  return parseShowcaseBadges(raw).map((badge) => ({
    ...badge,
    icon: showcaseBadgeIcon(badge.id)
  }))
}

/** Build a showcase entry from the owner's live reputation summary (or null). */
export function showcaseFromSummary(
  summary: ReputationSummary | null,
  id: string
): ShowcaseBadge | null {
  if (!summary) return null
  const achievement = summary.achievements.find((a) => a.id === id && a.tier > 0)
  if (achievement) {
    return { id, tier: achievement.tier as Exclude<AchievementTier, 0>, kind: 'achievement' }
  }
  if (summary.rare.some((m) => m.id === id && m.earned)) {
    return { id, tier: 3, kind: 'rare' }
  }
  if (summary.legendary.some((m) => m.id === id && m.earned)) {
    return { id, tier: 3, kind: 'legendary' }
  }
  return null
}

/** Earned badges available to pin, prestige first then tiered by tier desc. */
export function earnedShowcaseCandidates(summary: ReputationSummary | null): ShowcaseBadgeView[] {
  if (!summary) return []
  const legendary = summary.legendary
    .filter((m) => m.earned)
    .map((m) => ({ id: m.id, tier: 3 as const, kind: 'legendary' as const, icon: m.icon }))
  const rare = summary.rare
    .filter((m) => m.earned)
    .map((m) => ({ id: m.id, tier: 3 as const, kind: 'rare' as const, icon: m.icon }))
  const tiered = summary.achievements
    .filter((a) => a.tier > 0)
    .sort((a, b) => b.tier - a.tier)
    .map((a) => ({
      id: a.id,
      tier: a.tier as Exclude<AchievementTier, 0>,
      kind: 'achievement' as const,
      icon: a.icon
    }))
  return [...legendary, ...rare, ...tiered]
}

/** Keep only still-earned badges; refresh tiers from the live summary.
 *  When summary is not loaded yet, leave the selection alone. */
export function refreshShowcaseFromSummary(
  selected: ShowcaseBadge[],
  summary: ReputationSummary | null
): ShowcaseBadge[] {
  if (!summary) return selected
  const next: ShowcaseBadge[] = []
  for (const entry of selected) {
    const fresh = showcaseFromSummary(summary, entry.id)
    if (fresh) next.push(fresh)
    if (next.length >= SHOWCASE_BADGES_MAX) break
  }
  return next
}
