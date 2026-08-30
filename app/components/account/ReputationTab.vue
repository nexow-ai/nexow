<script setup lang="ts">
// The Reputation panel's body: the signed-in user's points, level and achievement
// badges — GitHub-achievements style, three tiers per badge (bronze → silver →
// gold), computed client-side from their own activity (useReputation). The wall
// itself is AccountBadgeGrid, shared with Account → Profile so a badge reads the
// same in both places. Signed out it keeps the sign-in pitch the old Profile tab
// carried.

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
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
      <AccountReputationLevelCard
        :summary="summary"
        :rewards-total="rewardsTotal"
        :claiming-rewards="claimingRewards"
      />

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
