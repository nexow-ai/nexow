<script setup lang="ts">
// Global badge modal: celebration on unlock (queued) and friendly detail when
// the user taps a badge on the reputation wall / strip.
import type { BadgeModalItem } from '~/composables/account/useBadgeModal'
import { ACHIEVEMENTS, LEGENDARY_ACHIEVEMENTS, RARE_ACHIEVEMENTS, badgeRewardCredits } from '~/utils/reputation'

const { t, locale } = useI18n({ useScope: 'global' })
const { open, current, remaining, dismiss, dismissAll, setOpen } = useBadgeModal()
const { openAccountTab } = useAccount()
const { relativeTime } = useRelativeTime(() => t('account.notices.now'), { locale: () => locale.value })

const TIER_LEVEL_IDS = ['', 'bronze', 'silver', 'gold'] as const
const TIER_VARIANTS = ['locked', 'bronze', 'silver', 'gold'] as const

function variantFor(item: BadgeModalItem): 'locked' | 'bronze' | 'silver' | 'gold' | 'rare' | 'legend' {
  if (item.legendary) return item.tier > 0 || item.celebrating ? 'legend' : 'locked'
  if (item.rare) return item.tier > 0 || item.celebrating ? 'rare' : 'locked'
  if (item.tier <= 0 && !item.celebrating) return 'locked'
  return TIER_VARIANTS[item.tier] ?? 'locked'
}

function tierLabel(item: BadgeModalItem): string {
  if (item.legendary) return t('account.reputation.level.legend')
  if (item.rare) return t('account.reputation.rare')
  if (item.tier <= 0) return t('account.reputation.badgeModal.locked')
  return t(`account.reputation.level.${TIER_LEVEL_IDS[item.tier]}`)
}

const headline = computed(() => {
  const item = current.value
  if (!item) return ''
  if (!item.celebrating) return t(`account.reputation.achievements.${item.id}.title`)
  if (item.legendary) return t('account.reputation.badgeModal.legendaryUnlocked')
  if (item.rare) return t('account.reputation.badgeModal.rareUnlocked')
  if (item.tier >= 2) {
    return t('account.reputation.badgeModal.tierUnlocked', { tier: tierLabel(item) })
  }
  return t('account.reputation.badgeModal.unlocked')
})

const subhead = computed(() => {
  const item = current.value
  if (!item?.celebrating) return undefined
  return t(`account.reputation.achievements.${item.id}.title`)
})

function howParams(item: BadgeModalItem): Record<string, string | number> {
  const achievement = ACHIEVEMENTS.find((a) => a.id === item.id)
  if (achievement) {
    const [bronze, silver, gold] = achievement.tiers
    return {
      bronze: bronze.toLocaleString(),
      silver: silver.toLocaleString(),
      gold: gold.toLocaleString()
    }
  }
  const prestige = RARE_ACHIEVEMENTS.find((a) => a.id === item.id)
    ?? LEGENDARY_ACHIEVEMENTS.find((a) => a.id === item.id)
  if (prestige) return { threshold: prestige.threshold.toLocaleString() }
  if (item.tiers) {
    return {
      bronze: item.tiers[0].toLocaleString(),
      silver: item.tiers[1].toLocaleString(),
      gold: item.tiers[2].toLocaleString()
    }
  }
  if (item.threshold != null) return { threshold: item.threshold.toLocaleString() }
  return {}
}

function howText(item: BadgeModalItem): string {
  return t(`account.reputation.achievements.${item.id}.how`, howParams(item))
}

const howLabel = computed(() => {
  const item = current.value
  if (!item) return ''
  if (item.celebrating || item.tier > 0) return t('account.reputation.badgeModal.how')
  return t('account.reputation.badgeModal.howEarn')
})

function onPrimary() {
  if (remaining.value > 0) {
    dismiss()
    return
  }
  dismiss()
}

function viewWall() {
  dismissAll()
  openAccountTab('reputation')
}

/** "Since 3 Mar 2026" for an earned badge whose unlock the log caught. */
const sinceLabel = computed(() => {
  const at = current.value?.earnedAt
  if (at == null) return null
  return t('account.reputation.since', {
    date: new Date(at).toLocaleDateString(locale.value, {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    })
  })
})

interface RewardRow {
  tier: 1 | 2 | 3
  label: string
  credits: number
  earned: boolean
}

/** What each bar of this badge pays, and which ones this account has cleared —
 *  shown on celebrations AND on a detail look, so a tap on any badge anywhere
 *  (strip, showcase, timeline, wall) says what it is worth. */
const rewardRows = computed<RewardRow[]>(() => {
  const item = current.value
  if (!item) return []
  const earnedAll = item.tier > 0 || item.celebrating
  if (item.legendary || item.rare) {
    return [{
      tier: 3,
      label: item.legendary ? t('account.reputation.level.legend') : t('account.reputation.rare'),
      credits: badgeRewardCredits(item.id, 3),
      earned: earnedAll
    }]
  }
  return ([1, 2, 3] as const).map((tier) => ({
    tier,
    label: t(`account.reputation.level.${TIER_LEVEL_IDS[tier]}`),
    credits: badgeRewardCredits(item.id, tier),
    earned: item.tier >= tier
  })).filter((row) => row.credits > 0)
})

const primaryLabel = computed(() =>
  remaining.value > 0
    ? t('account.reputation.badgeModal.next')
    : t('account.reputation.badgeModal.nice')
)
</script>

<template>
  <UiModal
    :open="open"
    :title="headline"
    :description="subhead"
    :ui="{
      content: 'sm:max-w-md overflow-hidden',
      body: 'p-0',
      footer: 'justify-between gap-2'
    }"
    @update:open="setOpen"
  >
    <template v-if="current" #body>
      <div
        :key="`${current.id}:${current.tier}:${current.celebrating}`"
        class="badge-modal relative overflow-hidden px-5 pb-5 pt-2"
      >
        <div
          class="badge-modal-wash pointer-events-none absolute inset-0"
          :class="`wash--${variantFor(current)}`"
          aria-hidden="true"
        />

        <div class="relative mx-auto flex h-44 w-44 items-center justify-center">
          <AccountBadgeBurstSvg
            class="absolute inset-0"
            :variant="variantFor(current)"
            :celebrating="current.celebrating || current.tier > 0"
          />
          <button
            type="button"
            class="hex-press relative z-[1] rounded-full p-1 transition-transform duration-200 hover:scale-105 active:scale-95"
            :class="{ 'hex-press--pop': current.celebrating }"
            :aria-label="t(`account.reputation.achievements.${current.id}.title`)"
          >
            <AccountReputationHex
              :icon="current.icon"
              :variant="variantFor(current)"
              size="xl"
            />
          </button>
        </div>

        <div class="relative mt-1 flex flex-col items-center gap-1 text-center">
          <p class="text-lg font-semibold text-highlighted">
            {{ t(`account.reputation.achievements.${current.id}.title`) }}
          </p>
          <UBadge
            :color="current.tier > 0 || current.celebrating ? 'primary' : 'neutral'"
            variant="subtle"
            size="sm"
          >
            {{ tierLabel(current) }}
          </UBadge>
          <!-- The reward: credits paid into the balance for this unlock -->
          <p
            v-if="current.celebrating && current.credits"
            class="reward-pill mt-1 inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-[13px] font-semibold tabular-nums text-primary"
            data-testid="badge-reward"
          >
            <UIcon name="i-lucide-coins" class="size-4 shrink-0" />
            {{ t('account.reputation.reward.credits', { n: current.credits.toLocaleString() }) }}
          </p>
          <p v-if="current.celebrating && current.credits" class="text-[11px] text-dimmed">
            {{ t('account.reputation.reward.modalCaption') }}
          </p>
          <p
            v-if="sinceLabel && !current.celebrating"
            class="flex items-center gap-1 text-[11px] text-dimmed"
          >
            <UIcon name="i-lucide-calendar-check" class="size-3.5 shrink-0" />
            <span class="text-muted">{{ sinceLabel }}</span>
            <span class="tabular-nums">· {{ relativeTime(current.earnedAt) }}</span>
          </p>
          <p
            v-if="remaining > 0 && current.celebrating"
            class="text-[11px] tabular-nums text-dimmed"
          >
            {{ t('account.reputation.badgeModal.remaining', { n: remaining }) }}
          </p>
        </div>

        <div class="relative mt-4 flex flex-col gap-3">
          <section class="rounded-xl border border-default bg-elevated/40 px-3.5 py-3 text-left">
            <p class="text-[10px] font-semibold uppercase tracking-[0.12em] text-dimmed">
              {{ t('account.reputation.badgeModal.what') }}
            </p>
            <p class="mt-1 text-sm leading-snug text-default">
              {{ t(`account.reputation.achievements.${current.id}.desc`) }}
            </p>
          </section>

          <section class="rounded-xl border border-default bg-elevated/40 px-3.5 py-3 text-left">
            <p class="text-[10px] font-semibold uppercase tracking-[0.12em] text-dimmed">
              {{ howLabel }}
            </p>
            <p class="mt-1 text-sm leading-snug text-default">
              {{ howText(current) }}
            </p>
          </section>

          <section class="rounded-xl border border-default bg-elevated/40 px-3.5 py-3 text-left">
            <p class="text-[10px] font-semibold uppercase tracking-[0.12em] text-dimmed">
              {{ t('account.reputation.badgeModal.why') }}
            </p>
            <p class="mt-1 text-sm leading-snug text-default">
              {{ t(`account.reputation.achievements.${current.id}.why`) }}
            </p>
          </section>

          <!-- The money: what every bar of this badge pays -->
          <section
            v-if="rewardRows.length"
            class="rounded-xl border border-primary/20 bg-primary/5 px-3.5 py-3 text-left"
            data-testid="badge-reward-ladder"
          >
            <p class="text-[10px] font-semibold uppercase tracking-[0.12em] text-dimmed">
              {{ t('account.reputation.reward.section') }}
            </p>
            <ul class="mt-1.5 flex list-none flex-col gap-1 p-0">
              <li
                v-for="row in rewardRows"
                :key="row.tier"
                class="flex items-center gap-2 text-[12px]"
                :class="row.earned ? '' : 'opacity-60'"
              >
                <UIcon
                  :name="row.earned ? 'i-lucide-circle-check' : 'i-lucide-circle-dashed'"
                  class="size-3.5 shrink-0"
                  :class="row.earned ? 'text-primary/80' : 'text-dimmed'"
                />
                <span class="shrink-0 font-medium" :class="row.earned ? 'text-highlighted' : 'text-muted'">
                  {{ row.label }}
                </span>
                <span
                  class="ms-auto inline-flex items-center gap-1 tabular-nums"
                  :class="row.earned ? 'font-semibold text-primary' : 'text-dimmed'"
                >
                  <UIcon name="i-lucide-coins" class="size-3.5 shrink-0" />
                  {{ t('account.reputation.reward.credits', { n: row.credits.toLocaleString() }) }}
                </span>
              </li>
            </ul>
          </section>

          <section
            v-if="current.value != null && (current.nextThreshold != null || current.threshold != null || current.progress != null)"
            class="rounded-xl border border-default bg-elevated/40 px-3.5 py-3 text-left"
          >
            <p class="text-[10px] font-semibold uppercase tracking-[0.12em] text-dimmed">
              {{ t('account.reputation.badgeModal.progress') }}
            </p>
            <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-elevated">
              <div
                class="h-full rounded-full bg-primary/80 transition-[width] duration-500"
                :style="{ width: `${Math.round((current.progress ?? (current.tier > 0 ? 1 : 0)) * 100)}%` }"
              />
            </div>
            <p class="mt-1.5 text-[11px] tabular-nums text-dimmed">
              <template v-if="current.nextThreshold != null">
                {{ t('account.reputation.progressOf', {
                  value: (current.value ?? 0).toLocaleString(),
                  next: current.nextThreshold.toLocaleString()
                }) }}
              </template>
              <template v-else-if="current.threshold != null">
                {{ t('account.reputation.progressOf', {
                  value: (current.value ?? 0).toLocaleString(),
                  next: current.threshold.toLocaleString()
                }) }}
              </template>
              <template v-else>
                {{ t('account.reputation.badgeModal.earned') }}
              </template>
            </p>
          </section>
        </div>
      </div>
    </template>

    <template #footer>
      <UButton
        color="neutral"
        variant="ghost"
        size="sm"
        :label="t('account.reputation.badgeModal.viewWall')"
        @click="viewWall"
      />
      <UButton
        color="primary"
        variant="solid"
        size="sm"
        :label="primaryLabel"
        @click="onPrimary"
      />
    </template>
  </UiModal>
</template>

<style scoped>
.badge-modal-wash {
  background: radial-gradient(circle at 50% 18%, color-mix(in oklch, var(--wash) 22%, transparent), transparent 58%);
}

.wash--bronze { --wash: #cd9a67; }
.wash--silver { --wash: #aab4c2; }
.wash--gold { --wash: #e0b23e; }
.wash--rare { --wash: #2f6fd6; }
.wash--legend { --wash: #7c4dd8; }
.wash--locked { --wash: var(--ui-text-dimmed); }

.hex-press:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--ui-primary) 70%, transparent);
  outline-offset: 4px;
}

.hex-press--pop {
  animation: hex-pop 0.7s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.reward-pill {
  animation: reward-pop 0.6s cubic-bezier(0.22, 1, 0.36, 1) 0.25s both;
}

@keyframes reward-pop {
  0% { transform: scale(0.8); opacity: 0; }
  60% { transform: scale(1.06); opacity: 1; }
  100% { transform: scale(1); }
}

@keyframes hex-pop {
  0% { transform: scale(0.72); opacity: 0.4; }
  55% { transform: scale(1.08); opacity: 1; }
  100% { transform: scale(1); }
}

@media (prefers-reduced-motion: reduce) {
  .hex-press--pop,
  .reward-pill {
    animation: none;
  }
}
</style>
