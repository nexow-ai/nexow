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
  /** First recorded unlock (epoch ms). Absent for badges older than the log. */
  earnedAt?: number
  /** Credits this unlock pays into the balance (celebrations only). */
  credits?: number
}

function lookupDef(id: string) {
  const achievement = ACHIEVEMENTS.find((a) => a.id === id)
  if (achievement) {
    return {
      icon: achievement.icon,
      tiers: achievement.tiers,
      rare: false as const,
      legendary: false as const
    }
  }
  const rare = RARE_ACHIEVEMENTS.find((a) => a.id === id)
  if (rare) {
    return { icon: rare.icon, threshold: rare.threshold, rare: true as const, legendary: false as const }
  }
  const legendary = LEGENDARY_ACHIEVEMENTS.find((a) => a.id === id)
  if (legendary) {
    return { icon: legendary.icon, threshold: legendary.threshold, rare: false as const, legendary: true as const }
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
    threshold: def && 'threshold' in def ? def.threshold : undefined,
    ...(unlock.credits > 0 ? { credits: unlock.credits } : {})
  }
}

export function useBadgeModal() {
  const queue = useState<BadgeModalItem[]>('nexow-badge-modal-queue', () => [])
  const open = useState('nexow-badge-modal-open', () => false)

  const current = computed(() => queue.value[0] ?? null)
  const remaining = computed(() => Math.max(0, queue.value.length - 1))

  function syncOpen() {
    open.value = queue.value.length > 0
  }

  function enqueueUnlocks(items: BadgeModalItem[]) {
    if (!items.length) return
    queue.value = [...queue.value, ...items]
    syncOpen()
  }

  /** Inspect a badge from the wall/strip. Replaces a non-celebrating head so
   *  tapping around doesn't stack; never drops a celebration mid-queue. */
  function showDetail(item: BadgeModalItem) {
    const detail: BadgeModalItem = { ...item, celebrating: false }
    const head = queue.value[0]
    if (head && !head.celebrating) {
      queue.value = [detail, ...queue.value.slice(1)]
      syncOpen()
      return
    }
    if (head?.celebrating) {
      const rest = queue.value.slice(1).filter((entry) => entry.celebrating)
      queue.value = [head, ...rest, detail]
      syncOpen()
      return
    }
    queue.value = [detail]
    syncOpen()
  }

  function dismiss() {
    queue.value = queue.value.slice(1)
    syncOpen()
  }

  function dismissAll() {
    queue.value = []
    open.value = false
  }

  function setOpen(value: boolean) {
    if (value) {
      syncOpen()
      return
    }
    dismiss()
  }

  return {
    queue: readonly(queue),
    current,
    remaining,
    open,
    setOpen,
    enqueueUnlocks,
    showDetail,
    dismiss,
    dismissAll,
    unlockToModalItem
  }
}
