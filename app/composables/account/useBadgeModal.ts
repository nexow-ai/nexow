// Shared badge modal queue: unlock celebrations (replacing the old toast) and
// on-demand detail views from the reputation wall / strip. One modal host in
// app.vue drains the queue so multiple unlocks play one after another.

import type { AchievementTier, TierUnlock } from '~/utils/reputation'
import {
  ACHIEVEMENTS,
  LEGENDARY_ACHIEVEMENTS,
  RARE_ACHIEVEMENTS
} from '~/utils/reputation'

export interface BadgeModalItem {
  id: string
  icon: string
  /** 0 = locked (detail only), 1..3 = bronze/silver/gold (or prestige max). */
  tier: AchievementTier
  rare?: boolean
  legendary?: boolean
  /** True when this entry was enqueued as a fresh unlock celebration. */
  celebrating: boolean
  value?: number
  progress?: number
  nextThreshold?: number | null
  tiers?: readonly [number, number, number]
  threshold?: number
}

function lookupDef(id: string) {
  const achievement = ACHIEVEMENTS.find((a) => a.id === id)
  if (achievement) {
    return {
      icon: achievement.icon,
      tiers: achievement.tiers,
      rare: false,
      legendary: false
    }
  }
  const rare = RARE_ACHIEVEMENTS.find((a) => a.id === id)
  if (rare) {
    return { icon: rare.icon, threshold: rare.threshold, rare: true, legendary: false }
  }
  const legendary = LEGENDARY_ACHIEVEMENTS.find((a) => a.id === id)
  if (legendary) {
    return { icon: legendary.icon, threshold: legendary.threshold, rare: false, legendary: true }
  }
  return null
}

export function unlockToModalItem(unlock: TierUnlock): BadgeModalItem {
  const def = lookupDef(unlock.id)
  return {
    id: unlock.id,
    icon: unlock.icon || def?.icon || 'i-lucide-award',
    tier: unlock.tier,
    rare: unlock.rare || def?.rare,
    legendary: unlock.legendary || def?.legendary,
    celebrating: true,
    tiers: def && 'tiers' in def ? def.tiers : undefined,
    threshold: def && 'threshold' in def ? def.threshold : undefined
  }
}

export function useBadgeModal() {
  const queue = useState<BadgeModalItem[]>('nexow-badge-modal-queue', () => [])

  const current = computed(() => queue.value[0] ?? null)
  const remaining = computed(() => Math.max(0, queue.value.length - 1))
  const open = computed({
    get: () => queue.value.length > 0,
    set: (value: boolean) => {
      if (!value) dismiss()
    }
  })

  function enqueueUnlocks(items: BadgeModalItem[]) {
    if (!items.length) return
    queue.value = [...queue.value, ...items]
  }

  /** Inspect a badge from the wall/strip. Replaces a non-celebrating head so
   *  tapping around doesn't stack; never drops a celebration mid-queue. */
  function showDetail(item: BadgeModalItem) {
    const detail: BadgeModalItem = { ...item, celebrating: false }
    const head = queue.value[0]
    if (head && !head.celebrating) {
      queue.value = [detail, ...queue.value.slice(1)]
      return
    }
    if (head?.celebrating) {
      // Don't interrupt a celebration — open after the current unlocks.
      const rest = queue.value.slice(1)
      const withoutDetail = rest.filter((entry) => entry.celebrating)
      queue.value = [head, ...withoutDetail, detail]
      return
    }
    queue.value = [detail]
  }

  function dismiss() {
    queue.value = queue.value.slice(1)
  }

  function dismissAll() {
    queue.value = []
  }

  return {
    queue: readonly(queue),
    current,
    remaining,
    open,
    enqueueUnlocks,
    showDetail,
    dismiss,
    dismissAll,
    unlockToModalItem
  }
}
