<script setup lang="ts">
// Compact public rail of badges the owner pinned on their profile. Uses a
// container query (not the viewport) so it stays usable in a 240px panel and a
// full profile page alike — wraps when there's room, scrolls when there isn't.
import {
  showcaseBadgeViews,
  showcaseHexVariant,
  type ShowcaseBadgeView
} from '~/utils/profile/showcaseBadges'
import { badgeRewardTotal } from '~/utils/reputation'

const props = defineProps<{
  /** Raw `profiles.showcase_badges` jsonb (or already-parsed array). */
  badges?: unknown
  dense?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })
const { showDetail } = useBadgeModal()

const items = computed(() => showcaseBadgeViews(props.badges))

function openBadge(badge: ShowcaseBadgeView) {
  showDetail({
    id: badge.id,
    icon: badge.icon,
    tier: badge.tier,
    rare: badge.kind === 'rare',
    legendary: badge.kind === 'legendary',
    celebrating: false
  })
}

function labelFor(badge: ShowcaseBadgeView): string {
  return t(`account.reputation.achievements.${badge.id}.title`)
}

/** Tooltip: the title plus what the badge has paid its owner. */
function tooltipFor(badge: ShowcaseBadgeView): string {
  const paid = badgeRewardTotal(badge.id, badge.tier)
  if (paid <= 0) return labelFor(badge)
  return `${labelFor(badge)} · ${t('account.reputation.reward.credits', { n: paid.toLocaleString() })}`
}
</script>

<template>
  <div
    v-if="items.length"
    class="@container/showcase w-full min-w-0"
    :class="dense ? 'mt-2' : 'mt-2.5'"
  >
    <div
      class="rail-x flex w-full min-w-0 snap-x items-center gap-1.5 overflow-x-auto @xs/showcase:flex-wrap @xs/showcase:overflow-visible"
      role="list"
      :aria-label="t('account.profile.showcase.label')"
    >
      <UTooltip
        v-for="badge in items"
        :key="badge.id"
        :text="tooltipFor(badge)"
      >
        <button
          type="button"
          class="inline-flex shrink-0 snap-start rounded-sm transition-transform hover:scale-110 active:scale-95"
          role="listitem"
          :aria-label="`${labelFor(badge)}. ${t('account.reputation.badgeModal.tapHint')}`"
          @click="openBadge(badge)"
        >
          <AccountReputationHex
            :icon="badge.icon"
            :variant="showcaseHexVariant(badge)"
            :size="dense ? 'sm' : 'md'"
          />
        </button>
      </UTooltip>
    </div>
  </div>
</template>
