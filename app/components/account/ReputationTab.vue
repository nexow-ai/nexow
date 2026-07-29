<script setup lang="ts">
// Account → Reputation: the signed-in user's points, level and achievement
// badges — GitHub-achievements style, three tiers per badge (bronze → silver →
// gold), computed client-side from their own activity (useReputation). Signed
// out it keeps the sign-in pitch the old Profile tab carried.
import type { AchievementState, PrestigeState } from '~/utils/reputation'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { summary, loading, error, load } = useReputation()
const { showDetail } = useBadgeModal()

watch(
  () => [auth.isAuthenticated.value, auth.userId.value] as const,
  ([authed]) => {
    if (!import.meta.client) return
    if (authed) void load()
  },
  { immediate: true }
)

function levelName(id: string): string {
  return t(`account.reputation.level.${id}`)
}

const toNext = computed(() => {
  const current = summary.value
  if (!current) return null
  if (!current.nextLevel) return t('account.reputation.maxLevel')
  return t('account.reputation.toNext', {
    n: (current.nextLevel.min - current.points).toLocaleString(),
    level: levelName(current.nextLevel.id)
  })
})

const TIER_VARIANTS = ['locked', 'bronze', 'silver', 'gold'] as const

function tierVariant(tier: number): (typeof TIER_VARIANTS)[number] {
  return TIER_VARIANTS[tier] ?? 'locked'
}

function tooltipFor(id: string): string {
  return `${t(`account.reputation.achievements.${id}.title`)} — ${t(`account.reputation.achievements.${id}.desc`)}`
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
    tiers: badge.tiers
  })
}

function openPrestige(medal: PrestigeState, kind: 'rare' | 'legendary') {
  showDetail({
    id: medal.id,
    icon: medal.icon,
    tier: medal.earned ? 3 : 0,
    rare: kind === 'rare',
    legendary: kind === 'legendary',
    celebrating: false,
    value: medal.value,
    progress: medal.progress,
    threshold: medal.threshold
  })
}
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
      <!-- Level + points header -->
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
        </div>
        <div class="relative mt-3 h-1.5 overflow-hidden rounded-full bg-elevated">
          <div
            class="level-bar h-full rounded-full bg-primary/80"
            :style="{ width: `${Math.round(summary.levelProgress * 100)}%` }"
          />
        </div>
      </div>

      <!-- Badges -->
      <div class="flex items-center justify-between px-0.5">
        <p class="text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">
          {{ t('account.reputation.badges') }}
        </p>
        <span class="text-[11px] tabular-nums text-dimmed">
          {{ t('account.reputation.earnedCount', { earned: summary.earnedCount, total: summary.achievements.length }) }}
        </span>
      </div>

      <div class="grid grid-cols-2 gap-2">
        <UTooltip
          v-for="(badge, index) in summary.achievements"
          :key="badge.id"
          :text="tooltipFor(badge.id)"
        >
          <button
            type="button"
            class="badge flex w-full flex-col items-center gap-1.5 rounded-xl border border-default bg-elevated/30 px-2 py-3 text-center transition-[transform,border-color,background-color] duration-200 hover:-translate-y-0.5 hover:border-primary/35 hover:bg-elevated/55 active:translate-y-0"
            :class="badge.tier === 0 ? 'badge--locked' : ''"
            :style="{ '--d': `${index * 45}ms` }"
            :aria-label="`${t(`account.reputation.achievements.${badge.id}.title`)}. ${t('account.reputation.badgeModal.tapHint')}`"
            @click="openAchievement(badge)"
          >
            <AccountReputationHex :icon="badge.icon" :variant="tierVariant(badge.tier)" />
            <p class="text-[12px] font-semibold leading-tight" :class="badge.tier > 0 ? 'text-highlighted' : 'text-muted'">
              {{ t(`account.reputation.achievements.${badge.id}.title`) }}
            </p>
            <!-- Tier pips -->
            <span class="flex items-center gap-1" aria-hidden="true">
              <span
                v-for="pip in 3"
                :key="pip"
                class="size-1.5 rounded-full"
                :class="badge.tier >= pip ? `pip--${pip}` : 'bg-elevated'"
              />
            </span>
            <!-- Progress to the next tier (hidden at gold) -->
            <template v-if="badge.nextThreshold !== null">
              <span class="h-1 w-full max-w-24 overflow-hidden rounded-full bg-elevated">
                <span
                  class="block h-full rounded-full"
                  :class="badge.tier > 0 ? 'bg-primary/70' : 'bg-primary/35'"
                  :style="{ width: `${Math.round(badge.progress * 100)}%` }"
                />
              </span>
              <span class="text-[10px] tabular-nums text-dimmed">
                {{ t('account.reputation.progressOf', { value: badge.value.toLocaleString(), next: badge.nextThreshold.toLocaleString() }) }}
              </span>
            </template>
            <span v-else class="text-[10px] font-medium text-primary/80">
              {{ t('account.reputation.maxTiers') }}
            </span>
          </button>
        </UTooltip>
      </div>

      <!-- Rare medals: hard single-threshold badges past gold -->
      <div class="flex items-center justify-between px-0.5 pt-1">
        <p class="text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">
          {{ t('account.reputation.rare') }}
        </p>
        <span class="text-[11px] tabular-nums text-dimmed">
          {{ t('account.reputation.earnedCount', { earned: summary.rareEarned, total: summary.rare.length }) }}
        </span>
      </div>

      <div class="grid grid-cols-2 gap-2">
        <UTooltip
          v-for="(medal, index) in summary.rare"
          :key="medal.id"
          :text="tooltipFor(medal.id)"
        >
          <button
            type="button"
            class="badge flex w-full flex-col items-center gap-1.5 rounded-xl border border-default bg-elevated/30 px-2 py-3 text-center transition-[transform,border-color,background-color] duration-200 hover:-translate-y-0.5 hover:border-primary/35 hover:bg-elevated/55 active:translate-y-0"
            :class="medal.earned ? 'badge--rare' : 'badge--locked'"
            :style="{ '--d': `${(summary.achievements.length + index) * 45}ms` }"
            :aria-label="`${t(`account.reputation.achievements.${medal.id}.title`)}. ${t('account.reputation.badgeModal.tapHint')}`"
            @click="openPrestige(medal, 'rare')"
          >
            <AccountReputationHex :icon="medal.icon" :variant="medal.earned ? 'rare' : 'locked'" />
            <p class="text-[12px] font-semibold leading-tight" :class="medal.earned ? 'text-highlighted' : 'text-muted'">
              {{ t(`account.reputation.achievements.${medal.id}.title`) }}
            </p>
            <template v-if="!medal.earned">
              <span class="h-1 w-full max-w-24 overflow-hidden rounded-full bg-elevated">
                <span
                  class="block h-full rounded-full bg-primary/35"
                  :style="{ width: `${Math.round(medal.progress * 100)}%` }"
                />
              </span>
              <span class="text-[10px] tabular-nums text-dimmed">
                {{ t('account.reputation.progressOf', { value: medal.value.toLocaleString(), next: medal.threshold.toLocaleString() }) }}
              </span>
            </template>
            <span v-else class="rare-earned text-[10px] font-medium">
              {{ t('account.reputation.rareUnlocked') }}
            </span>
          </button>
        </UTooltip>
      </div>

      <!-- Legendary medals: single ultra-threshold prestige badges -->
      <div class="flex items-center justify-between px-0.5 pt-1">
        <p class="text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">
          {{ t('account.reputation.legendary') }}
        </p>
        <span class="text-[11px] tabular-nums text-dimmed">
          {{ t('account.reputation.earnedCount', { earned: summary.legendaryEarned, total: summary.legendary.length }) }}
        </span>
      </div>

      <div class="grid grid-cols-2 gap-2">
        <UTooltip
          v-for="(medal, index) in summary.legendary"
          :key="medal.id"
          :text="tooltipFor(medal.id)"
        >
          <button
            type="button"
            class="badge flex w-full flex-col items-center gap-1.5 rounded-xl border border-default bg-elevated/30 px-2 py-3 text-center transition-[transform,border-color,background-color] duration-200 hover:-translate-y-0.5 hover:border-primary/35 hover:bg-elevated/55 active:translate-y-0"
            :class="medal.earned ? 'badge--legendary' : 'badge--locked'"
            :style="{ '--d': `${(summary.achievements.length + summary.rare.length + index) * 45}ms` }"
            :aria-label="`${t(`account.reputation.achievements.${medal.id}.title`)}. ${t('account.reputation.badgeModal.tapHint')}`"
            @click="openPrestige(medal, 'legendary')"
          >
            <AccountReputationHex :icon="medal.icon" :variant="medal.earned ? 'legend' : 'locked'" />
            <p class="text-[12px] font-semibold leading-tight" :class="medal.earned ? 'text-highlighted' : 'text-muted'">
              {{ t(`account.reputation.achievements.${medal.id}.title`) }}
            </p>
            <template v-if="!medal.earned">
              <span class="h-1 w-full max-w-24 overflow-hidden rounded-full bg-elevated">
                <span
                  class="block h-full rounded-full bg-primary/35"
                  :style="{ width: `${Math.round(medal.progress * 100)}%` }"
                />
              </span>
              <span class="text-[10px] tabular-nums text-dimmed">
                {{ t('account.reputation.progressOf', { value: medal.value.toLocaleString(), next: medal.threshold.toLocaleString() }) }}
              </span>
            </template>
            <span v-else class="legendary-earned text-[10px] font-medium">
              {{ t('account.reputation.legendaryUnlocked') }}
            </span>
          </button>
        </UTooltip>
      </div>

      <!-- Unlock history: notice-backed chronological moments -->
      <AccountAchievementTimeline :summary="summary" class="pt-1" />

      <p class="px-1 pb-2 text-center text-[11px] leading-snug text-dimmed">
        {{ t('account.reputation.hint') }}
      </p>
    </template>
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

.badge {
  animation: rep-rise 0.5s cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: var(--d);
}

.badge--locked {
  opacity: 0.85;
}

/* Earned rare medal: sapphire wash matching the hex--rare gradient. */
.badge--rare {
  border-color: color-mix(in oklch, #2f6fd6 45%, var(--ui-border));
  background: linear-gradient(180deg, color-mix(in oklch, #2f6fd6 14%, transparent), transparent 70%);
}

.rare-earned {
  color: color-mix(in oklch, #6eb6f5 70%, var(--ui-text));
}

/* Earned legendary medal: purple wash matching the hex--legend gradient. */
.badge--legendary {
  border-color: color-mix(in oklch, #7c4dd8 45%, var(--ui-border));
  background: linear-gradient(180deg, color-mix(in oklch, #7c4dd8 14%, transparent), transparent 70%);
}

.legendary-earned {
  color: color-mix(in oklch, #c6a6f5 70%, var(--ui-text));
}

.pip--1 {
  background: #b07a44;
}

.pip--2 {
  background: #aab4c2;
}

.pip--3 {
  background: #e0b23e;
}

@keyframes rep-rise {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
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
  .badge,
  .level-bar {
    animation: none;
  }

  .badge:hover {
    transform: none;
  }
}
</style>
