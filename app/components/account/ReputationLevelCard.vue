<script setup lang="ts">
// Score header shared by every full badge surface (the Reputation panel and the
// Account → Profile badges section): level medallion, points, the distance to the
// next level and the band progress bar.
import type { ReputationSummary } from '~/utils/reputation'

const props = defineProps<{
  summary: ReputationSummary
  /** Credits the badges have paid into the balance so far (useBadgeRewards). */
  rewardsTotal?: number
  /** A claim is in flight — the total is about to change. */
  claimingRewards?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
const { openAccountTab } = useAccount()

function levelName(id: string): string {
  return t(`account.reputation.level.${id}`)
}

const toNext = computed(() => {
  const current = props.summary
  if (!current.nextLevel) return t('account.reputation.maxLevel')
  return t('account.reputation.toNext', {
    n: (current.nextLevel.min - current.points).toLocaleString(),
    level: levelName(current.nextLevel.id)
  })
})
</script>

<template>
  <div class="level-card relative overflow-hidden rounded-xl border border-default bg-elevated/40 px-4 py-3.5">
    <div class="level-glow pointer-events-none absolute inset-0" aria-hidden="true" />
    <div class="relative flex items-center gap-3">
      <AccountReputationHex icon="i-lucide-award" :variant="summary.level.id" size="lg" />
      <div class="min-w-0 flex-1">
        <p class="text-[11px] font-semibold uppercase tracking-[0.12em] text-dimmed">
          {{ t('account.reputation.pointsLabel') }}
        </p>
        <p class="text-xl font-semibold tabular-nums leading-tight text-highlighted">
          {{ summary.points.toLocaleString() }}
          <span class="text-sm font-medium text-muted">{{ t('account.reputation.pts') }}</span>
        </p>
        <p class="truncate text-[11px] text-muted">
          <span class="font-medium text-highlighted">{{ levelName(summary.level.id) }}</span>
          <template v-if="toNext"> · {{ toNext }}</template>
        </p>
      </div>
      <slot name="actions" />
    </div>
    <div class="relative mt-3 h-1.5 overflow-hidden rounded-full bg-elevated">
      <div
        class="level-bar h-full rounded-full bg-primary/80"
        :style="{ width: `${Math.round(summary.levelProgress * 100)}%` }"
      />
    </div>

    <!-- The money: what the badges have paid into the credit balance -->
    <div
      v-if="(rewardsTotal ?? 0) > 0 || claimingRewards"
      class="relative mt-3 flex items-center gap-2 border-t border-default/70 pt-2.5 text-[12px]"
      data-testid="badge-rewards-total"
    >
      <UIcon
        :name="claimingRewards ? 'i-lucide-loader-circle' : 'i-lucide-coins'"
        class="size-4 shrink-0 text-primary"
        :class="claimingRewards ? 'animate-spin' : ''"
      />
      <span class="min-w-0 flex-1 truncate tabular-nums text-default">
        {{ claimingRewards && !rewardsTotal
          ? t('account.reputation.reward.claiming')
          : t('account.reputation.reward.earnedTotal', { n: (rewardsTotal ?? 0).toLocaleString() }) }}
      </span>
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        :label="t('account.reputation.reward.viewCredits')"
        @click="openAccountTab('usage')"
      />
    </div>
  </div>
</template>

<style scoped>
.level-glow {
  background: radial-gradient(circle at 18% 30%, color-mix(in oklch, var(--ui-primary) 14%, transparent), transparent 55%);
}

.level-bar {
  transform-origin: left center;
  animation: rep-bar-grow 0.9s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes rep-bar-grow {
  from {
    transform: scaleX(0);
  }
  to {
    transform: scaleX(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .level-bar {
    animation: none;
  }
}
</style>
