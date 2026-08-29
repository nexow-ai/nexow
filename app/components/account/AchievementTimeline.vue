<script setup lang="ts">
// Chronological unlock log for Account → Reputation. Data comes from notice
// history (kind:'achievement' rows written by useReputation.announceUnlocks).
// Tapping a row opens the existing badge detail modal.
import type { AchievementState, PrestigeState, ReputationSummary } from '~/utils/reputation'
import { badgeRewardCredits } from '~/utils/reputation'
import type { AchievementTimelineEntry } from '~/utils/achievementTimeline'
import {
  achievementTimelineFromNotices,
  groupTimelineByDay
} from '~/utils/achievementTimeline'
import type { BadgeModalItem } from '~/composables/account/useBadgeModal'

const props = defineProps<{
  summary: ReputationSummary
}>()

const { t, locale } = useI18n({ useScope: 'global' })
const history = useNoticeHistory()
const { showDetail } = useBadgeModal()
const { relativeTime } = useRelativeTime(() => t('account.notices.now'), { locale: () => locale.value })

onMounted(() => {
  void history.load()
})

const TIER_LEVEL_IDS = ['', 'bronze', 'silver', 'gold'] as const
const TIER_VARIANTS = ['locked', 'bronze', 'silver', 'gold'] as const

const entries = computed(() => achievementTimelineFromNotices(history.entries.value))
const groups = computed(() => groupTimelineByDay(entries.value))

function variantFor(entry: AchievementTimelineEntry): 'locked' | 'bronze' | 'silver' | 'gold' | 'rare' | 'legend' {
  if (entry.legendary) return 'legend'
  if (entry.rare) return 'rare'
  return TIER_VARIANTS[entry.tier] ?? 'locked'
}

function tierLabel(entry: AchievementTimelineEntry): string {
  if (entry.legendary) return t('account.reputation.level.legend')
  if (entry.rare) return t('account.reputation.rare')
  return t(`account.reputation.level.${TIER_LEVEL_IDS[entry.tier] ?? 'bronze'}`)
}

/**
 * What an unlock paid. Prefer the amount the notice recorded — that is what the
 * ledger actually granted at the time — and fall back to the current schedule for
 * rows written before unlocks carried it.
 */
function creditsFor(entry: AchievementTimelineEntry): number {
  return entry.credits ?? badgeRewardCredits(entry.badgeId, entry.tier)
}

function dayLabel(key: string): string {
  if (key === 'today') return t('account.reputation.timeline.today')
  if (key === 'yesterday') return t('account.reputation.timeline.yesterday')
  const [y, m, d] = key.split('-').map(Number)
  if (!y || !m || !d) return key
  return new Date(y, m - 1, d).toLocaleDateString(locale.value, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  })
}

function openEntry(entry: AchievementTimelineEntry) {
  const achievement = props.summary.achievements.find((a) => a.id === entry.badgeId)
  if (achievement) {
    showDetail(fromAchievement(achievement, entry.tier))
    return
  }
  const rare = props.summary.rare.find((m) => m.id === entry.badgeId)
  if (rare) {
    showDetail(fromPrestige(rare, 'rare'))
    return
  }
  const legendary = props.summary.legendary.find((m) => m.id === entry.badgeId)
  if (legendary) {
    showDetail(fromPrestige(legendary, 'legendary'))
    return
  }
  // Fallback when the badge def changed or summary is stale — still open detail.
  showDetail({
    id: entry.badgeId,
    icon: entry.icon,
    tier: entry.tier,
    rare: entry.rare,
    legendary: entry.legendary,
    celebrating: false
  })
}

function fromAchievement(badge: AchievementState, tier: AchievementTimelineEntry['tier']): BadgeModalItem {
  return {
    id: badge.id,
    icon: badge.icon,
    tier: tier > 0 ? tier : badge.tier,
    celebrating: false,
    value: badge.value,
    progress: badge.progress,
    nextThreshold: badge.nextThreshold,
    tiers: badge.tiers
  }
}

function fromPrestige(medal: PrestigeState, kind: 'rare' | 'legendary'): BadgeModalItem {
  return {
    id: medal.id,
    icon: medal.icon,
    tier: medal.earned ? 3 : 0,
    rare: kind === 'rare',
    legendary: kind === 'legendary',
    celebrating: false,
    value: medal.value,
    progress: medal.progress,
    threshold: medal.threshold
  }
}

/** Closest unfinished badge — a single tease, not a wall of locked items. */
const upcoming = computed(() => {
  const candidates: Array<{
    badgeId: string
    icon: string
    progress: number
    remaining: number
    nextThreshold: number
    /** The bar that is next — 1..3 for a ladder, always 3 for a medal. */
    nextTier: 1 | 2 | 3
    rare?: boolean
    legendary?: boolean
  }> = []

  for (const badge of props.summary.achievements) {
    if (badge.nextThreshold == null) continue
    candidates.push({
      badgeId: badge.id,
      icon: badge.icon,
      progress: badge.progress,
      remaining: Math.max(0, badge.nextThreshold - badge.value),
      nextThreshold: badge.nextThreshold,
      nextTier: (badge.tier + 1) as 1 | 2 | 3
    })
  }
  for (const medal of props.summary.rare) {
    if (medal.earned) continue
    candidates.push({
      badgeId: medal.id,
      icon: medal.icon,
      progress: medal.progress,
      remaining: Math.max(0, medal.threshold - medal.value),
      nextThreshold: medal.threshold,
      nextTier: 3,
      rare: true
    })
  }
  for (const medal of props.summary.legendary) {
    if (medal.earned) continue
    candidates.push({
      badgeId: medal.id,
      icon: medal.icon,
      progress: medal.progress,
      remaining: Math.max(0, medal.threshold - medal.value),
      nextThreshold: medal.threshold,
      nextTier: 3,
      legendary: true
    })
  }

  candidates.sort((a, b) => b.progress - a.progress || a.remaining - b.remaining)
  return candidates[0] ?? null
})

/** Credits the teased bar pays — the reason to go and clear it. */
const upcomingReward = computed(() => {
  const tip = upcoming.value
  return tip ? badgeRewardCredits(tip.badgeId, tip.nextTier) : 0
})

function openUpcoming() {
  const tip = upcoming.value
  if (!tip) return
  if (tip.rare) {
    const medal = props.summary.rare.find((m) => m.id === tip.badgeId)
    if (medal) showDetail(fromPrestige(medal, 'rare'))
    return
  }
  if (tip.legendary) {
    const medal = props.summary.legendary.find((m) => m.id === tip.badgeId)
    if (medal) showDetail(fromPrestige(medal, 'legendary'))
    return
  }
  const badge = props.summary.achievements.find((a) => a.id === tip.badgeId)
  if (badge) showDetail(fromAchievement(badge, badge.tier))
}

const wallEarned = computed(() =>
  props.summary.earnedCount + props.summary.rareEarned + props.summary.legendaryEarned
)

const emptyHint = computed(() => {
  if (!history.loaded.value) return t('account.reputation.timeline.loading')
  if (wallEarned.value > 0) return t('account.reputation.timeline.emptyLegacy')
  return t('account.reputation.timeline.empty')
})
</script>

<template>
  <section class="timeline flex flex-col gap-2" aria-labelledby="rep-timeline-heading">
    <div class="flex items-center justify-between gap-2 px-0.5">
      <p id="rep-timeline-heading" class="text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">
        {{ t('account.reputation.timeline.title') }}
      </p>
      <span v-if="entries.length" class="text-[11px] tabular-nums text-dimmed">
        {{ t('account.reputation.timeline.count', { n: entries.length }) }}
      </span>
    </div>

    <!-- Empty / loading -->
    <div
      v-if="!entries.length"
      class="timeline-empty flex flex-col items-center gap-2 rounded-xl border border-dashed border-default bg-elevated/20 px-4 py-6 text-center"
    >
      <span class="timeline-empty-mark relative flex size-12 items-center justify-center" aria-hidden="true">
        <svg class="absolute inset-0 size-full" viewBox="0 0 48 48" fill="none">
          <circle
            class="empty-ring"
            cx="24"
            cy="24"
            r="18"
            stroke="currentColor"
            stroke-width="1.2"
            stroke-dasharray="4 5"
            opacity="0.35"
          />
        </svg>
        <UIcon
          :name="history.loaded ? 'i-lucide-milestone' : 'i-lucide-loader-circle'"
          class="size-5 text-dimmed"
          :class="{ 'animate-spin': !history.loaded }"
        />
      </span>
      <p class="max-w-[16rem] text-sm leading-snug text-muted">
        {{ emptyHint }}
      </p>
    </div>

    <!-- Chronological groups -->
    <ol v-else class="timeline-rail relative m-0 flex list-none flex-col gap-3 p-0 ps-1">
      <li
        v-for="(group, gi) in groups"
        :key="group.key"
        class="timeline-day"
        :style="{ '--d': `${gi * 60}ms` }"
      >
        <p class="mb-2 ps-7 text-[10px] font-semibold uppercase tracking-[0.14em] text-dimmed">
          {{ dayLabel(group.key) }}
        </p>
        <ol class="m-0 flex list-none flex-col gap-1.5 p-0">
          <li
            v-for="(entry, ei) in group.entries"
            :key="entry.id"
            class="timeline-row relative"
            :style="{ '--d': `${gi * 60 + ei * 40}ms` }"
          >
            <button
              type="button"
              class="group flex w-full items-center gap-2.5 rounded-xl border border-default bg-elevated/30 px-2.5 py-2 text-left transition-[transform,border-color,background-color,box-shadow] duration-200 hover:-translate-y-0.5 hover:border-primary/35 hover:bg-elevated/55 hover:shadow-sm active:translate-y-0"
              :aria-label="`${t(`account.reputation.achievements.${entry.badgeId}.title`)}. ${tierLabel(entry)}. ${t('account.reputation.badgeModal.tapHint')}`"
              @click="openEntry(entry)"
            >
              <span
                class="timeline-dot absolute -start-[3px] top-1/2 z-[1] size-2 -translate-y-1/2 rounded-full ring-2 ring-[var(--ui-bg)]"
                :class="`dot--${variantFor(entry)}`"
                aria-hidden="true"
              />
              <span class="timeline-hex shrink-0 transition-transform duration-200 group-hover:scale-110 group-active:scale-95">
                <AccountReputationHex
                  :icon="entry.icon"
                  :variant="variantFor(entry)"
                  size="sm"
                />
              </span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-[12px] font-semibold text-highlighted">
                  {{ t(`account.reputation.achievements.${entry.badgeId}.title`) }}
                </span>
                <span class="mt-0.5 flex items-center gap-1.5 text-[10px] text-dimmed">
                  <UBadge
                    color="neutral"
                    variant="subtle"
                    size="sm"
                    class="!px-1.5 !py-0 !text-[10px]"
                  >
                    {{ tierLabel(entry) }}
                  </UBadge>
                  <span class="tabular-nums">{{ relativeTime(entry.at) }}</span>
                  <span
                    v-if="creditsFor(entry) > 0"
                    class="ms-auto inline-flex shrink-0 items-center gap-0.5 font-semibold tabular-nums text-primary/85"
                    data-testid="timeline-reward"
                  >
                    <UIcon name="i-lucide-coins" class="size-3 shrink-0" />
                    {{ t('account.reputation.reward.credits', { n: creditsFor(entry).toLocaleString() }) }}
                  </span>
                </span>
              </span>
              <UIcon
                name="i-lucide-chevron-right"
                class="size-3.5 shrink-0 text-dimmed opacity-0 transition-opacity group-hover:opacity-100"
              />
            </button>
          </li>
        </ol>
      </li>
    </ol>

    <!-- Single "up next" tease -->
    <button
      v-if="upcoming"
      type="button"
      class="upcoming group flex w-full items-center gap-2.5 rounded-xl border border-dashed border-default bg-elevated/15 px-2.5 py-2.5 text-left transition-[border-color,background-color] duration-200 hover:border-primary/30 hover:bg-elevated/40"
      :aria-label="`${t('account.reputation.timeline.upNext')}: ${t(`account.reputation.achievements.${upcoming.badgeId}.title`)}`"
      @click="openUpcoming"
    >
      <AccountReputationHex
        :icon="upcoming.icon"
        variant="locked"
        size="sm"
        class="opacity-70 transition-transform duration-200 group-hover:scale-105"
      />
      <span class="min-w-0 flex-1">
        <span class="block text-[10px] font-semibold uppercase tracking-[0.12em] text-dimmed">
          {{ t('account.reputation.timeline.upNext') }}
        </span>
        <span class="block truncate text-[12px] font-medium text-muted group-hover:text-highlighted">
          {{ t(`account.reputation.achievements.${upcoming.badgeId}.title`) }}
        </span>
        <span class="mt-1.5 block h-1 max-w-36 overflow-hidden rounded-full bg-elevated">
          <span
            class="block h-full rounded-full bg-primary/45 transition-[width] duration-500"
            :style="{ width: `${Math.round(upcoming.progress * 100)}%` }"
          />
        </span>
      </span>
      <span class="flex shrink-0 flex-col items-end gap-0.5 text-[10px] tabular-nums text-dimmed">
        {{ t('account.reputation.progressOf', {
          value: (upcoming.nextThreshold - upcoming.remaining).toLocaleString(),
          next: upcoming.nextThreshold.toLocaleString()
        }) }}
        <span
          v-if="upcomingReward > 0"
          class="inline-flex items-center gap-0.5 font-semibold text-primary/85"
          data-testid="upcoming-reward"
        >
          <UIcon name="i-lucide-coins" class="size-3 shrink-0" />
          {{ t('account.reputation.reward.credits', { n: upcomingReward.toLocaleString() }) }}
        </span>
      </span>
    </button>
  </section>
</template>

<style scoped>
.timeline-rail::before {
  content: '';
  position: absolute;
  left: 4px;
  top: 0.35rem;
  bottom: 0.35rem;
  width: 1.5px;
  border-radius: 999px;
  background: linear-gradient(
    180deg,
    color-mix(in oklch, var(--ui-primary) 35%, transparent),
    color-mix(in oklch, var(--ui-border) 80%, transparent) 40%,
    transparent
  );
}

.timeline-day,
.timeline-row {
  animation: timeline-rise 0.45s cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: var(--d, 0ms);
}

.timeline-empty-mark {
  color: var(--ui-text-dimmed);
}

.empty-ring {
  transform-origin: 24px 24px;
  animation: empty-spin 18s linear infinite;
}

.dot--bronze { background: #b07a44; }
.dot--silver { background: #aab4c2; }
.dot--gold { background: #e0b23e; }
.dot--rare { background: #2f6fd6; }
.dot--legend { background: #7c4dd8; }
.dot--locked { background: var(--ui-text-dimmed); }

@keyframes timeline-rise {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@keyframes empty-spin {
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .timeline-day,
  .timeline-row,
  .empty-ring {
    animation: none;
  }

  .timeline-row button:hover {
    transform: none;
  }
}
</style>
