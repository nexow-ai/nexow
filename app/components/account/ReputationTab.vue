<script setup lang="ts">
// Account → Reputation: the signed-in user's points, level and achievement
// badges — GitHub-achievements style, three tiers per badge (bronze → silver →
// gold), computed client-side from their own activity (useReputation). The wall
// itself is AccountBadgeGrid, shared with Account → Profile so a badge reads the
// same in both places. Signed out it keeps the sign-in pitch the old Profile tab
// carried.
//
// LAYOUT. Three bands, not one long scroll: the level card is PINNED (points and
// the distance to the next level are the reason the tab is open — they must not
// scroll away under the wall), the shelf tabs stand under it, and only the shelf
// scrolls. The unlock log used to sit below ~20 badge cards, which meant nobody
// who had not already scrolled the whole wall knew it existed; it is a shelf of
// its own now, which `openReputation('history')` can open directly.

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { summary, loading, error, load, rewards, rewardsTotal, claimingRewards } = useReputation()
const { reputationTab: tab } = useReputationPanel()

// Reputation is what you vote with: the door to the DAO stands with the score. The
// DAO itself opens in the Community panel (one place for it), so Account steps aside
// rather than stacking a second panel next to it.
function openDao() {
  useAccount().accountOpen.value = false
  useCommunity().openCommunityTab('dao')
}

watch(
  () => [auth.isAuthenticated.value, auth.userId.value] as const,
  ([authed]) => {
    if (!import.meta.client) return
    if (authed) void load()
  },
  { immediate: true }
)

const tabItems = computed(() => [
  { value: 'badges', label: t('account.reputation.tabBadges'), icon: 'i-lucide-award' },
  { value: 'history', label: t('account.reputation.tabHistory'), icon: 'i-lucide-history' }
])

// The Account panel's title bar owns the refresh control — it is chrome, not content, and
// down here it would scroll away with everything else.
defineExpose({ refresh: () => { void load() }, loading })
</script>

<template>
  <!-- Signed out: the full sign-in pitch (unchanged from the old Profile tab). -->
  <div v-if="!auth.isAuthenticated.value" class="h-full overflow-y-auto p-2">
    <AccountSignInBenefits compact class="p-1" />
  </div>

  <div v-else class="reputation flex h-full min-h-0 flex-col" :class="{ 'panel-page-split': summary }">
    <!-- Wide (panel-page-split): the level card on the left, the tabs and the wall on the right. -->
    <div v-if="loading && !summary" class="flex flex-col gap-3 p-2">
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
      <!-- Pinned: the score, the level and what the badges have paid. -->
      <div class="shrink-0 px-2 pt-2">
        <AccountReputationLevelCard
          :summary="summary"
          :rewards-total="rewardsTotal"
          :claiming-rewards="claimingRewards"
        />
        <CommunityGovernanceCard class="mt-2" @open="openDao" />
      </div>

      <!-- A refresh that failed on top of a wall we already have: the wall stays
           (it is still the last true reading), and the failure says so here rather
           than replacing everything with an error page. -->
      <p
        v-if="error"
        class="mx-2 mt-2 shrink-0 rounded-lg bg-warning/10 px-2 py-1 text-[11px] leading-snug text-warning"
      >
        {{ error }}
      </p>

      <!-- Not flush: the level card above holds these off the title bar, so the
           row stands on a rule of its own (same call AccountPanel makes). -->
      <div class="panel-page-main flex min-h-0 flex-1 flex-col">
      <UiPanelTabs v-model="tab" :items="tabItems" :flush="false" />

      <div class="min-h-0 flex-1 overflow-y-auto p-2">
        <!-- The wall: every badge, filterable, each one openable in place -->
        <AccountBadgeGrid v-if="tab === 'badges'" :summary="summary" :rewards="rewards" />

        <!-- Unlock history: notice-backed chronological moments -->
        <AccountAchievementTimeline v-else :summary="summary" />

        <p v-if="tab === 'badges'" class="px-1 pb-2 pt-3 text-center text-[11px] leading-snug text-dimmed">
          {{ t('account.reputation.hint') }}
        </p>
      </div>
      </div>
    </template>
  </div>
</template>
