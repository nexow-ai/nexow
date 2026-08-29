<script setup lang="ts">
// Account → Reputation: the signed-in user's points, level and achievement
// badges — GitHub-achievements style, three tiers per badge (bronze → silver →
// gold), computed client-side from their own activity (useReputation). The wall
// itself is AccountBadgeGrid, shared with Account → Profile so a badge reads the
// same in both places. Signed out it keeps the sign-in pitch the old Profile tab
// carried.

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAccountTab } = useAccount()
const { summary, loading, error, load, rewards, rewardsTotal, claimingRewards } = useReputation()

watch(
  () => [auth.isAuthenticated.value, auth.userId.value] as const,
  ([authed]) => {
    if (!import.meta.client) return
    if (authed) void load()
  },
  { immediate: true }
)
</script>

<template>
  <!-- Signed out: the full sign-in pitch (unchanged from the old Profile tab). -->
  <AccountSignInBenefits v-if="!auth.isAuthenticated.value" compact class="p-1" />

  <div v-else class="reputation flex flex-col gap-3 p-1">
    <div v-if="loading && !summary" class="flex flex-col gap-3">
      <USkeleton class="h-28 w-full rounded-xl" />
      <div class="grid grid-cols-2 gap-2">
        <USkeleton v-for="n in 6" :key="n" class="h-28 w-full rounded-xl" />
      </div>
    </div>

    <div v-else-if="error && !summary" class="flex flex-col items-center gap-2 p-6 text-center">
      <UIcon name="i-lucide-cloud-alert" class="size-7 text-dimmed" />
      <p class="text-sm text-muted">{{ error }}</p>
      <UButton size="xs" color="neutral" variant="soft" :label="t('account.reputation.retry')" @click="load()" />
    </div>

    <template v-else-if="summary">
      <AccountReputationLevelCard :summary="summary" />

      <!-- The money: what the badges have paid into the credit balance so far -->
      <div
        v-if="rewardsTotal > 0 || claimingRewards"
        class="flex items-center gap-2 rounded-xl border border-primary/20 bg-primary/5 px-3 py-2 text-[12px]"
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
            : t('account.reputation.reward.earnedTotal', { n: rewardsTotal.toLocaleString() }) }}
        </span>
        <UButton
          size="xs"
          color="neutral"
          variant="ghost"
          :label="t('account.reputation.reward.viewCredits')"
          @click="openAccountTab('usage')"
        />
      </div>

      <!-- The wall: every badge, filterable, each one openable in place -->
      <AccountBadgeGrid :summary="summary" :rewards="rewards" />

      <!-- Unlock history: notice-backed chronological moments -->
      <AccountAchievementTimeline :summary="summary" class="pt-1" />

      <p class="px-1 pb-2 text-center text-[11px] leading-snug text-dimmed">
        {{ t('account.reputation.hint') }}
      </p>
    </template>
  </div>
</template>
