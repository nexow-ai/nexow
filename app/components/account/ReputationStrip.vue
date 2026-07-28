<script setup lang="ts">
// Compact reputation strip (the You tab): level medallion + points + the
// earned badges in a row. Clicking the strip chrome opens Account → Reputation;
// individual earned badges open the detail modal.
import type { AchievementState, PrestigeState } from '~/utils/reputation'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAccountTab } = useAccount()
const { summary, load } = useReputation()
const { showDetail } = useBadgeModal()

watch(
  () => [auth.isAuthenticated.value, auth.userId.value] as const,
  ([authed]) => {
    if (!import.meta.client) return
    if (authed) void load()
  },
  { immediate: true }
)

const earned = computed(() =>
  summary.value?.achievements.filter((achievement) => achievement.tier > 0) ?? []
)

const earnedRare = computed(() =>
  summary.value?.rare.filter((medal) => medal.earned) ?? []
)

const earnedLegendary = computed(() =>
  summary.value?.legendary.filter((medal) => medal.earned) ?? []
)

const TIER_VARIANTS = ['locked', 'bronze', 'silver', 'gold'] as const

function tierVariant(tier: number): (typeof TIER_VARIANTS)[number] {
  return TIER_VARIANTS[tier] ?? 'locked'
}

function tooltipFor(id: string): string {
  return `${t(`account.reputation.achievements.${id}.title`)} — ${t(`account.reputation.achievements.${id}.desc`)}`
}

function openWall() {
  openAccountTab('reputation')
}

function openAchievement(badge: AchievementState) {
  showDetail({
    id: badge.id,
    icon: badge.icon,
    tier: badge.tier,
    celebrating: false,
    value: badge.value,
    progress: badge.progress,
    nextThreshold: badge.nextThreshold,
    tiers: badge.tiers
  })
}

function openPrestige(medal: PrestigeState, kind: 'rare' | 'legendary') {
  showDetail({
    id: medal.id,
    icon: medal.icon,
    tier: 3,
    rare: kind === 'rare',
    legendary: kind === 'legendary',
    celebrating: false,
    value: medal.value,
    progress: medal.progress,
    threshold: medal.threshold
  })
}
</script>

<template>
  <div
    v-if="summary"
    class="group flex w-full shrink-0 items-center gap-2 border-b border-default px-3 py-2 transition-colors hover:bg-elevated/40"
  >
    <button
      type="button"
      class="flex min-w-0 flex-1 items-center gap-2 text-left"
      :aria-label="t('account.tabReputation')"
      @click="openWall"
    >
      <AccountReputationHex icon="i-lucide-award" :variant="summary.level.id" size="sm" />
      <span class="shrink-0 text-xs tabular-nums text-muted">
        <span class="font-semibold text-highlighted">{{ summary.points.toLocaleString() }}</span>
        {{ t('account.reputation.pts') }}
      </span>
      <span
        v-if="!earned.length && !earnedRare.length && !earnedLegendary.length"
        class="ms-auto truncate text-[11px] text-dimmed"
      >
        {{ t('account.reputation.stripEmpty') }}
      </span>
    </button>

    <span
      v-if="earned.length || earnedRare.length || earnedLegendary.length"
      class="flex min-w-0 items-center justify-end gap-1 overflow-x-auto"
    >
      <UTooltip
        v-for="medal in earnedLegendary"
        :key="medal.id"
        :text="tooltipFor(medal.id)"
      >
        <button
          type="button"
          class="inline-flex rounded-sm transition-transform hover:scale-110 active:scale-95"
          :aria-label="`${t(`account.reputation.achievements.${medal.id}.title`)}. ${t('account.reputation.badgeModal.tapHint')}`"
          @click="openPrestige(medal, 'legendary')"
        >
          <AccountReputationHex :icon="medal.icon" variant="legend" size="sm" />
        </button>
      </UTooltip>
      <UTooltip
        v-for="medal in earnedRare"
        :key="medal.id"
        :text="tooltipFor(medal.id)"
      >
        <button
          type="button"
          class="inline-flex rounded-sm transition-transform hover:scale-110 active:scale-95"
          :aria-label="`${t(`account.reputation.achievements.${medal.id}.title`)}. ${t('account.reputation.badgeModal.tapHint')}`"
          @click="openPrestige(medal, 'rare')"
        >
          <AccountReputationHex :icon="medal.icon" variant="rare" size="sm" />
        </button>
      </UTooltip>
      <UTooltip
        v-for="badge in earned"
        :key="badge.id"
        :text="tooltipFor(badge.id)"
      >
        <button
          type="button"
          class="inline-flex rounded-sm transition-transform hover:scale-110 active:scale-95"
          :aria-label="`${t(`account.reputation.achievements.${badge.id}.title`)}. ${t('account.reputation.badgeModal.tapHint')}`"
          @click="openAchievement(badge)"
        >
          <AccountReputationHex :icon="badge.icon" :variant="tierVariant(badge.tier)" size="sm" />
        </button>
      </UTooltip>
    </span>

    <button
      type="button"
      class="shrink-0 text-dimmed transition-transform group-hover:translate-x-0.5"
      :aria-label="t('account.tabReputation')"
      @click="openWall"
    >
      <UIcon name="i-lucide-chevron-right" class="size-3.5" />
    </button>
  </div>
</template>
