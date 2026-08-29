<script setup lang="ts">
// Account → Profile → Badges: the owner's trophy case, in the tab where they
// already are. Level header, then the shared badge grid (AccountBadgeGrid) —
// every badge, filterable, each one expanding in place to say what it means,
// why it matters and since when they have had it.
//
// The Account → Reputation wall keeps the chronological unlock history; this
// section links to it rather than growing a second copy.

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

const earnedTotal = computed(() => {
  const current = summary.value
  if (!current) return 0
  return current.earnedCount + current.rareEarned + current.legendaryEarned
})
</script>

<template>
  <div class="flex flex-col gap-3 overflow-y-auto px-3 py-3">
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
        class="shrink-0"
      >
        <template #actions>
          <UTooltip :text="t('account.reputation.timeline.title')">
            <UButton
              icon="i-lucide-history"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              :aria-label="t('account.reputation.timeline.title')"
              @click="openAccountTab('reputation')"
            />
          </UTooltip>
        </template>
      </AccountReputationLevelCard>

      <p v-if="!earnedTotal" class="shrink-0 px-1 text-[11px] leading-snug text-dimmed">
        {{ t('account.reputation.hint') }}
      </p>

      <!-- shrink-0: in a scrolling flex column the wall must keep its natural
           height, not be squeezed to fit the panel. -->
      <AccountBadgeGrid :summary="summary" :rewards="rewards" class="shrink-0" />
    </template>
  </div>
</template>
