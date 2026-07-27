<script setup lang="ts">
// Compact reputation strip (the You tab): level medallion + points + the
// earned badges in a row. The whole strip clicks through to the full wall in
// Account → Reputation. Renders nothing until the stats snapshot is in.
const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAccountTab } = useAccount()
const { summary, load } = useReputation()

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
</script>

<template>
  <button
    v-if="summary"
    type="button"
    class="group flex w-full shrink-0 items-center gap-2 border-b border-default px-3 py-2 text-left transition-colors hover:bg-elevated/40"
    :aria-label="t('account.tabReputation')"
    @click="openAccountTab('reputation')"
  >
    <AccountReputationHex icon="i-lucide-award" :variant="summary.level.id" size="sm" />
    <span class="shrink-0 text-xs tabular-nums text-muted">
      <span class="font-semibold text-highlighted">{{ summary.points.toLocaleString() }}</span>
      {{ t('account.reputation.pts') }}
    </span>

    <span class="flex min-w-0 flex-1 items-center justify-end gap-1 overflow-x-auto">
      <template v-if="earned.length || earnedRare.length || earnedLegendary.length">
        <UTooltip
          v-for="medal in earnedLegendary"
          :key="medal.id"
          :text="t(`account.reputation.achievements.${medal.id}.title`)"
        >
          <AccountReputationHex :icon="medal.icon" variant="legend" size="sm" />
        </UTooltip>
        <UTooltip
          v-for="medal in earnedRare"
          :key="medal.id"
          :text="t(`account.reputation.achievements.${medal.id}.title`)"
        >
          <AccountReputationHex :icon="medal.icon" variant="rare" size="sm" />
        </UTooltip>
        <UTooltip
          v-for="badge in earned"
          :key="badge.id"
          :text="t(`account.reputation.achievements.${badge.id}.title`)"
        >
          <AccountReputationHex :icon="badge.icon" :variant="tierVariant(badge.tier)" size="sm" />
        </UTooltip>
      </template>
      <span v-else class="truncate text-[11px] text-dimmed">
        {{ t('account.reputation.stripEmpty') }}
      </span>
    </span>

    <UIcon
      name="i-lucide-chevron-right"
      class="size-3.5 shrink-0 text-dimmed transition-transform group-hover:translate-x-0.5"
    />
  </button>
</template>
