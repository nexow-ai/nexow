<script setup lang="ts">
// Compact reputation strip (the You tab): level medallion + points + the
// earned badges in a row. Clicking the strip chrome opens the full wall —
// Account → Reputation by default, or, with `inline`, wherever the host puts it
// (the You tab keeps the user in Community and opens its Badges section).
// Individual earned badges open the detail modal, dated from the unlock log.
import type { AchievementState, PrestigeState } from '~/utils/reputation'
import { unlockDatesFromNotices } from '~/utils/achievementTimeline'

const props = defineProps<{
  /** Hand the "see everything" taps to the host instead of the Account panel. */
  inline?: boolean
}>()

const emit = defineEmits<{ openWall: [] }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAccountTab } = useAccount()
const { summary, load } = useReputation()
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

function tooltipFor(id: string): string {
  return `${t(`account.reputation.achievements.${id}.title`)} — ${t(`account.reputation.achievements.${id}.desc`)}`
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
  <div
    v-if="summary"
    class="group flex w-full shrink-0 items-center gap-2 border-b border-default px-3 py-2 transition-colors hover:bg-elevated/40"
  >
    <button
      type="button"
      class="flex min-w-0 flex-1 items-center gap-2 text-left"
      :aria-label="wallLabel"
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
      :aria-label="wallLabel"
      @click="openWall"
    >
      <UIcon name="i-lucide-chevron-right" class="size-3.5" />
    </button>
  </div>
</template>
