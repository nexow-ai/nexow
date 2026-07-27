<script setup lang="ts">
// Account → Reputation: the signed-in user's points, level and achievement
// badges — GitHub-achievements style, three tiers per badge (bronze → silver →
// gold), computed client-side from their own activity (useReputation). Signed
// out it keeps the sign-in pitch the old Profile tab carried.
const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { summary, loading, error, load } = useReputation()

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

const TIER_CLASSES = ['badge--locked', 'badge--bronze', 'badge--silver', 'badge--gold'] as const

function tierClass(tier: number): string {
  return TIER_CLASSES[tier] ?? 'badge--locked'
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
          <span class="hex level-hex flex size-14 shrink-0 items-center justify-center" :class="`level--${summary.level.id}`">
            <UIcon name="i-lucide-award" class="size-6" />
          </span>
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
          :text="t(`account.reputation.achievements.${badge.id}.desc`)"
        >
          <div
            class="badge flex w-full flex-col items-center gap-1.5 rounded-xl border border-default bg-elevated/30 px-2 py-3 text-center"
            :class="tierClass(badge.tier)"
            :style="{ '--d': `${index * 45}ms` }"
          >
            <span class="hex badge-hex relative flex size-11 items-center justify-center overflow-hidden">
              <UIcon :name="badge.icon" class="relative size-5" />
              <span v-if="badge.tier > 0" class="badge-shine absolute inset-0" aria-hidden="true" />
            </span>
            <p class="text-[12px] font-semibold leading-tight" :class="badge.tier > 0 ? 'text-highlighted' : 'text-muted'">
              {{ t(`account.reputation.achievements.${badge.id}.title`) }}
            </p>
            <!-- Tier pips -->
            <span class="flex items-center gap-1" aria-hidden="true">
              <span
                v-for="pip in 3"
                :key="pip"
                class="pip size-1.5 rounded-full"
                :class="badge.tier >= pip ? `pip--on pip--${pip}` : 'bg-elevated'"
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
              {{ t('account.reputation.maxTier') }}
            </span>
          </div>
        </UTooltip>
      </div>

      <p class="px-1 pb-2 text-center text-[11px] leading-snug text-dimmed">
        {{ t('account.reputation.hint') }}
      </p>
    </template>
  </div>
</template>

<style scoped>
.hex {
  clip-path: polygon(50% 0%, 93% 25%, 93% 75%, 50% 100%, 7% 75%, 7% 25%);
}

.level-glow {
  background: radial-gradient(circle at 18% 30%, color-mix(in oklch, var(--ui-primary) 14%, transparent), transparent 55%);
}

.level-hex {
  color: var(--ui-bg);
}

.level--bronze {
  background: linear-gradient(140deg, #cd9a67, #8c5a2b);
}

.level--silver {
  background: linear-gradient(140deg, #d9dee6, #8e99a8);
}

.level--gold {
  background: linear-gradient(140deg, #f2ca55, #c98f1b);
}

.level--platinum {
  background: linear-gradient(140deg, #9be3e0, #4d9aa8);
}

.level--legend {
  background: linear-gradient(140deg, #c6a6f5, #7c4dd8);
}

.level-bar {
  transform-origin: left center;
  animation: rep-bar-grow 0.9s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.badge {
  animation: rep-rise 0.5s cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: var(--d);
}

.badge-hex {
  background: color-mix(in oklch, var(--ui-bg-elevated) 85%, transparent);
  color: var(--ui-text-dimmed);
}

.badge--locked {
  opacity: 0.85;
}

.badge--bronze .badge-hex {
  background: linear-gradient(140deg, #cd9a67, #8c5a2b);
  color: #fff7ec;
}

.badge--silver .badge-hex {
  background: linear-gradient(140deg, #d9dee6, #8e99a8);
  color: #232a33;
}

.badge--gold .badge-hex {
  background: linear-gradient(140deg, #f2ca55, #c98f1b);
  color: #3d2b05;
}

.pip--on {
  background: var(--ui-primary);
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

/* Earned-badge shine: a soft highlight sweeping across the medallion. */
.badge-shine {
  background: linear-gradient(115deg, transparent 30%, rgb(255 255 255 / 0.45) 50%, transparent 70%);
  transform: translateX(-120%);
  animation: rep-shine 3.6s ease-in-out infinite;
  animation-delay: var(--d);
}

@keyframes rep-shine {
  0%, 55% {
    transform: translateX(-120%);
  }
  75%, 100% {
    transform: translateX(120%);
  }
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
  .badge-shine,
  .level-bar {
    animation: none;
  }

  .badge-shine {
    display: none;
  }
}
</style>
