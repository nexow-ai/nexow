<script setup lang="ts">
// Compact reputation strip (the You tab): level medallion + points + the
// earned badges in a row. Clicking the strip chrome opens the full wall —
// Account → Reputation by default, or, with `inline`, wherever the host puts it
// (the You tab keeps the user in Community and opens its Badges section).
// Individual earned badges open the detail modal, dated from the unlock log.
import type { AchievementState, PrestigeState } from '~/utils/reputation'
import { badgeRewardTotal } from '~/utils/reputation'
import { unlockDatesFromNotices } from '~/utils/achievementTimeline'
import { creditsLabel } from '~/billing/plans'

const props = defineProps<{
  /** Hand the "see everything" taps to the host instead of the Account panel. */
  inline?: boolean
}>()

const emit = defineEmits<{ openWall: [] }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAccountTab } = useAccount()
const reputation = useReputation()
const { summary, load } = reputation
/** Credits the badges have paid so far — 0 until the ledger has been read. */
const rewardsTotal = computed(() => reputation.rewardsTotal?.value ?? 0)
const { showDetail } = useBadgeModal()
const history = useNoticeHistory()

watch(
  () => [auth.isAuthenticated.value, auth.userId.value] as const,
  ([authed]) => {
    if (!import.meta.client) return
    if (!authed) return
    void load()
    // The dates the detail modal reads live in the notice log (a shared,
    // idempotent store — loading it here costs nothing when it is already up).
    void history.load()
  },
  { immediate: true }
)

const unlockDates = computed(() => unlockDatesFromNotices(history.entries.value))

/** `{ earnedAt }` for a badge, or nothing at all when it predates the log. */
function earnedAt(id: string): { earnedAt?: number } {
  const at = unlockDates.value.get(id)?.first
  return at == null ? {} : { earnedAt: at }
}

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

/** "Title — what it is · +N credits": an earned badge always says what it paid. */
function tooltipFor(id: string, tier: 1 | 2 | 3 = 3): string {
  const paid = badgeRewardTotal(id, tier)
  const worth = paid > 0 ? ` · ${t('account.reputation.reward.credits', { n: paid.toLocaleString() })}` : ''
  return `${t(`account.reputation.achievements.${id}.title`)} — ${t(`account.reputation.achievements.${id}.desc`)}${worth}`
}

/** What the chrome taps promise — the Account tab, or the badges section here.
 *  Its own leaf on purpose: "Badges" is the tab it opens and "See all badges" is
 *  the badge modal's button OUT of Community, and a duplicated accessible name
 *  is a coin toss for anyone (or anything) picking a control by name. */
const wallLabel = computed(() =>
  props.inline ? t('account.reputation.grid.open') : t('account.tabReputation')
)

function openWall() {
  if (props.inline) {
    emit('openWall')
    return
  }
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
    tiers: badge.tiers,
    ...earnedAt(badge.id)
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
    threshold: medal.threshold,
    ...earnedAt(medal.id)
  })
}
</script>

<template>
  <!-- @container, not viewport breakpoints: the strip lives in a panel the user
       drags between 240px and 960px on any screen. Wide enough, level + points +
       badges share one line; below that the badges drop to a rail of their own
       instead of being squeezed into the gap left by the points.
       The container is this wrapper and not the row itself — an element never
       matches its OWN container queries, only its descendants do. -->
  <div v-if="summary" class="@container/rep w-full shrink-0">
    <div
      class="group flex w-full flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-default px-3 py-2 transition-colors hover:bg-elevated/40"
    >
      <!-- min-w-fit: the level and the score are the one thing here that must
           never give way — when the row runs out of room it is the badge rail
           (which scrolls) that shrinks, not the points. -->
      <button
        type="button"
        class="flex min-w-fit flex-1 items-center gap-2 text-left"
        :aria-label="wallLabel"
        @click="openWall"
      >
        <AccountReputationHex icon="i-lucide-award" :variant="summary.level.id" size="sm" />
        <span class="shrink-0 text-xs tabular-nums text-muted">
          <span class="font-semibold text-highlighted">{{ summary.points.toLocaleString() }}</span>
          {{ t('account.reputation.pts') }}
        </span>
        <!-- What the badges have paid, compact: the level card carries the long form -->
        <span
          v-if="rewardsTotal > 0"
          class="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-primary"
          :title="t('account.reputation.reward.earnedTotal', { n: rewardsTotal.toLocaleString() })"
          data-testid="strip-rewards"
        >
          <UIcon name="i-lucide-coins" class="size-3 shrink-0" />
          +{{ creditsLabel(rewardsTotal) }}
        </span>
        <span
          v-if="!earned.length && !earnedRare.length && !earnedLegendary.length"
          class="ms-auto truncate text-[11px] text-dimmed"
        >
          {{ t('account.reputation.stripEmpty') }}
        </span>
      </button>

      <!-- order-1 + w-full: on a thin panel the badges wrap under the chevron and
           scroll across the full width; from @xs (20rem — which the appearance
           settings' root font size scales along with the text) they fall back
           into source order and share the line again, pushed right by the points
           button's flex-1. Left-aligned in BOTH layouts on purpose: a
           `justify-end` scroller overflows past its start edge, and what spills
           out there can never be scrolled back into view. -->
      <span
        v-if="earned.length || earnedRare.length || earnedLegendary.length"
        class="rail-x order-1 flex w-full min-w-0 snap-x items-center gap-1 overflow-x-auto @xs/rep:order-none @xs/rep:w-auto"
      >
        <UTooltip
          v-for="medal in earnedLegendary"
          :key="medal.id"
          :text="tooltipFor(medal.id)"
        >
          <button
            type="button"
            class="inline-flex shrink-0 snap-start rounded-sm transition-transform hover:scale-110 active:scale-95"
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
            class="inline-flex shrink-0 snap-start rounded-sm transition-transform hover:scale-110 active:scale-95"
            :aria-label="`${t(`account.reputation.achievements.${medal.id}.title`)}. ${t('account.reputation.badgeModal.tapHint')}`"
            @click="openPrestige(medal, 'rare')"
          >
            <AccountReputationHex :icon="medal.icon" variant="rare" size="sm" />
          </button>
        </UTooltip>
        <UTooltip
          v-for="badge in earned"
          :key="badge.id"
          :text="tooltipFor(badge.id, badge.tier as 1 | 2 | 3)"
        >
          <button
            type="button"
            class="inline-flex shrink-0 snap-start rounded-sm transition-transform hover:scale-110 active:scale-95"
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
        :aria-label="wallLabel"
        @click="openWall"
      >
        <UIcon name="i-lucide-chevron-right" class="size-3.5" />
      </button>
    </div>
  </div>
</template>
