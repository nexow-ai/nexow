// Pure helpers: turn notice-history achievement rows into a timeline the
// reputation UI can render. Unlock moments are recorded by useReputation with
// kind:'achievement' and meta.{badge,tier,rare?,legendary?} — see announceUnlocks.

import type { NoticeEvent } from '~/account/noticeEvent'
import type { AchievementTier } from '~/utils/reputation'
import {
  ACHIEVEMENTS,
  LEGENDARY_ACHIEVEMENTS,
  RARE_ACHIEVEMENTS
} from '~/utils/reputation'

export interface AchievementTimelineEntry {
  /** Notice event id (stable for click keys). */
  id: string
  /** Epoch ms when the unlock was recorded. */
  at: number
  badgeId: string
  icon: string
  tier: AchievementTier
  rare?: boolean
  legendary?: boolean
  /** Credits the unlock paid, when the notice recorded them (rows since 2026-08-30). */
  credits?: number
}

function lookupIcon(badgeId: string): string {
  return ACHIEVEMENTS.find((a) => a.id === badgeId)?.icon
    ?? RARE_ACHIEVEMENTS.find((a) => a.id === badgeId)?.icon
    ?? LEGENDARY_ACHIEVEMENTS.find((a) => a.id === badgeId)?.icon
    ?? 'i-lucide-award'
}

function asTier(value: unknown): AchievementTier {
  if (value === 1 || value === 2 || value === 3) return value
  if (value === '1' || value === '2' || value === '3') return Number(value) as AchievementTier
  return 1
}

/**
 * Newest-first timeline of recorded unlock moments. Skips malformed rows
 * (missing badge id) so a bad notice never blanks the whole list.
 */
export function achievementTimelineFromNotices(
  entries: readonly NoticeEvent[]
): AchievementTimelineEntry[] {
  const out: AchievementTimelineEntry[] = []
  for (const entry of entries) {
    if (entry.kind !== 'achievement') continue
    const badgeId = entry.meta?.badge
    if (typeof badgeId !== 'string' || !badgeId) continue
    const rare = entry.meta?.rare === true
    const legendary = entry.meta?.legendary === true
    const credits = Number(entry.meta?.credits)
    out.push({
      id: entry.id,
      at: entry.at,
      badgeId,
      icon: lookupIcon(badgeId),
      tier: asTier(entry.meta?.tier),
      ...(rare ? { rare: true } : {}),
      ...(legendary ? { legendary: true } : {}),
      ...(Number.isFinite(credits) && credits > 0 ? { credits } : {})
    })
  }
  // Notices are already newest-first, but sort defensively.
  return out.sort((a, b) => b.at - a.at)
}

/**
 * When a badge was earned, per the unlock log: how long the owner has had it at
 * all, when the tier it currently wears landed, and the moment each individual
 * tier was reached.
 */
export interface BadgeUnlockDates {
  /** Earliest recorded unlock — "you have had this since". */
  first: number
  /** Most recent tier bump — "the tier you wear now, since". */
  latest: number
  /** Epoch ms per tier, for the tiers the log actually recorded. */
  tiers: Partial<Record<AchievementTier, number>>
}

/**
 * Unlock dates keyed by badge id, folded out of the notice log.
 *
 * A tier keeps its EARLIEST record: the same tier can be written more than once
 * (a device baselining, a stat that dipped and recovered), and "since" must mean
 * when they first got it, not the last time the log noticed.
 *
 * Badges earned before the log existed simply have no entry — the callers read a
 * missing date as "earned earlier", never as "not earned".
 */
export function unlockDatesFromNotices(
  entries: readonly NoticeEvent[]
): Map<string, BadgeUnlockDates> {
  const dates = new Map<string, BadgeUnlockDates>()
  for (const entry of achievementTimelineFromNotices(entries)) {
    const current = dates.get(entry.badgeId)
    if (!current) {
      const tiers: BadgeUnlockDates['tiers'] = {}
      tiers[entry.tier] = entry.at
      dates.set(entry.badgeId, { first: entry.at, latest: entry.at, tiers })
      continue
    }
    current.first = Math.min(current.first, entry.at)
    current.latest = Math.max(current.latest, entry.at)
    const seen = current.tiers[entry.tier]
    current.tiers[entry.tier] = seen == null ? entry.at : Math.min(seen, entry.at)
  }
  return dates
}

/** Day bucket key (local calendar day) for grouping timeline rows. */
export function timelineDayKey(at: number, now = Date.now()): 'today' | 'yesterday' | string {
  const d = new Date(at)
  const n = new Date(now)
  const startOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const day = startOf(d)
  const today = startOf(n)
  const yesterday = today - 86_400_000
  if (day === today) return 'today'
  if (day === yesterday) return 'yesterday'
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export interface TimelineDayGroup {
  key: string
  entries: AchievementTimelineEntry[]
}

/** Group a newest-first timeline into day sections (also newest-first). */
export function groupTimelineByDay(
  entries: readonly AchievementTimelineEntry[],
  now = Date.now()
): TimelineDayGroup[] {
  const groups: TimelineDayGroup[] = []
  const index = new Map<string, TimelineDayGroup>()
  for (const entry of entries) {
    const key = timelineDayKey(entry.at, now)
    let group = index.get(key)
    if (!group) {
      group = { key, entries: [] }
      index.set(key, group)
      groups.push(group)
    }
    group.entries.push(entry)
  }
  return groups
}
