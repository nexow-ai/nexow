<script setup lang="ts">
// The DAO's front door: who it is, which network it runs on, and the four numbers
// that say it is alive — the on-chain treasury (the big one), the members, the
// ballots open right now and the credits pool. A slow orbit of members around the
// governance core sits behind it; it only moves while the tab is on screen
// (`.dao-visible`, set by DaoTab) and never under prefers-reduced-motion.
import { usdcUnitsLabel } from '~/dao/display'

const { t } = useI18n({ useScope: 'global' })
const dao = useDao()

const ov = computed(() => dao.overview.value)
const isDevnet = computed(() => dao.config.value?.cluster === 'devnet')
const usdc = computed(() => usdcUnitsLabel(ov.value?.treasury.usdcUnits))
const liveCount = computed(() => dao.live.value.filter(p => p.state === 'voting' || p.state === 'cooloff').length)

const stats = computed(() => [
  { id: 'members', icon: 'i-lucide-users-round', value: (ov.value?.members ?? 0).toLocaleString(), label: t('dao.hero.members') },
  { id: 'live', icon: 'i-lucide-vote', value: liveCount.value.toLocaleString(), label: t('dao.hero.live'), pulse: liveCount.value > 0 },
  { id: 'pool', icon: 'i-lucide-coins', value: (ov.value?.pool.balance ?? 0).toLocaleString(), label: t('dao.hero.pool') }
])
</script>

<template>
  <header class="dao-hero relative overflow-hidden px-3 pb-3 pt-3">
    <div class="dao-hero__glow pointer-events-none absolute inset-0" aria-hidden="true" />
    <svg class="dao-hero__orbit pointer-events-none absolute -right-10 -top-12 size-48 text-primary" viewBox="0 0 200 200" fill="none" aria-hidden="true">
      <circle cx="100" cy="100" r="78" stroke="currentColor" stroke-opacity="0.16" stroke-dasharray="3 8" />
      <circle cx="100" cy="100" r="52" stroke="currentColor" stroke-opacity="0.12" stroke-dasharray="2 6" />
      <g class="dao-hero__ring dao-hero__ring--outer">
        <circle cx="100" cy="22" r="4" fill="currentColor" fill-opacity="0.55" />
        <circle cx="168" cy="139" r="3" fill="currentColor" fill-opacity="0.4" />
        <circle cx="32" cy="139" r="3.5" fill="currentColor" fill-opacity="0.45" />
      </g>
      <g class="dao-hero__ring dao-hero__ring--inner">
        <circle cx="152" cy="100" r="2.6" fill="currentColor" fill-opacity="0.5" />
        <circle cx="74" cy="55" r="3" fill="currentColor" fill-opacity="0.35" />
        <circle cx="74" cy="145" r="2.4" fill="currentColor" fill-opacity="0.4" />
      </g>
    </svg>

    <div class="relative flex items-start gap-2.5">
      <span class="dao-hero__mark flex size-10 shrink-0 items-center justify-center rounded-xl text-primary">
        <UIcon name="i-lucide-landmark" class="size-5" />
      </span>
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-1.5">
          <h2 class="text-[15px] font-semibold leading-tight tracking-tight text-highlighted">{{ t('community.dao.title') }}</h2>
          <UTooltip :text="isDevnet ? t('dao.hero.devnetTip') : t('dao.hero.mainnetTip')">
            <span
              class="dao-hero__net inline-flex items-center gap-1 rounded-full px-1.5 py-px text-[10px] font-semibold"
              :class="isDevnet ? 'dao-hero__net--test' : 'dao-hero__net--live'"
              data-testid="dao-network"
            >
              <span class="dao-hero__net-dot size-1.5 rounded-full" />
              {{ isDevnet ? t('dao.hero.devnet') : t('dao.hero.mainnet') }}
            </span>
          </UTooltip>
        </div>
        <p class="mt-0.5 text-[12px] leading-snug text-muted">{{ t('dao.hero.tagline') }}</p>
      </div>
    </div>

    <div class="relative mt-3 grid grid-cols-3 gap-1.5 @lg/dao:grid-cols-4">
      <!-- The treasury leads: it is the thing every ballot is ultimately about. -->
      <div class="dao-hero__treasury col-span-3 rounded-xl px-3 py-2 @lg/dao:col-span-1">
        <p class="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-primary/80">
          <UIcon name="i-lucide-vault" class="size-3" />
          {{ t('dao.hero.treasury') }}
        </p>
        <p class="mt-0.5 truncate text-lg font-semibold tabular-nums leading-tight text-highlighted" data-testid="dao-treasury">{{ usdc }}</p>
      </div>
      <div
        v-for="s in stats"
        :key="s.id"
        class="dao-hero__stat flex min-w-0 items-center gap-1.5 rounded-xl px-2 py-1.5"
      >
        <span class="relative hidden size-6 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary @xs/dao:flex">
          <UIcon :name="s.icon" class="size-3.5" />
          <span v-if="s.pulse" class="dao-hero__pulse absolute -right-0.5 -top-0.5 size-2 rounded-full bg-primary" />
        </span>
        <div class="min-w-0">
          <p class="truncate text-[13px] font-semibold tabular-nums leading-tight text-highlighted">{{ s.value }}</p>
          <p class="truncate text-[10px] text-dimmed">{{ s.label }}</p>
        </div>
      </div>
    </div>
  </header>
</template>

<style scoped>
.dao-hero__glow {
  background:
    radial-gradient(120% 90% at 100% 0%, color-mix(in oklch, var(--ui-primary) 16%, transparent), transparent 60%),
    radial-gradient(80% 70% at 0% 100%, color-mix(in oklch, var(--ui-primary) 7%, transparent), transparent 70%);
}

.dao-hero__mark {
  background: linear-gradient(145deg, color-mix(in oklch, var(--ui-primary) 22%, transparent), color-mix(in oklch, var(--ui-primary) 8%, transparent));
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 30%, transparent);
}

.dao-hero__treasury {
  background: linear-gradient(135deg, color-mix(in oklch, var(--ui-primary) 14%, var(--ui-bg)), color-mix(in oklch, var(--ui-primary) 4%, var(--ui-bg)));
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 28%, transparent);
}

.dao-hero__stat {
  background: color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.dao-hero__net--test {
  color: var(--ui-warning);
  background: color-mix(in oklch, var(--ui-warning) 14%, transparent);
}

.dao-hero__net--live {
  color: var(--ui-success);
  background: color-mix(in oklch, var(--ui-success) 14%, transparent);
}

.dao-hero__net-dot {
  background: currentColor;
}

/* Motion only while the tab is on screen; a hidden panel must cost nothing. */
.dao-hero__ring {
  transform-origin: 100px 100px;
  animation: dao-hero-spin 48s linear infinite;
  animation-play-state: paused;
}

.dao-hero__ring--inner {
  animation-duration: 32s;
  animation-direction: reverse;
}

.dao-hero__pulse {
  animation: dao-hero-pulse 1.8s ease-out infinite;
  animation-play-state: paused;
}

:global(.dao-visible) .dao-hero__ring,
:global(.dao-visible) .dao-hero__pulse {
  animation-play-state: running;
}

@keyframes dao-hero-spin {
  to { transform: rotate(360deg); }
}

@keyframes dao-hero-pulse {
  0% { box-shadow: 0 0 0 0 color-mix(in oklch, var(--ui-primary) 60%, transparent); }
  80%, 100% { box-shadow: 0 0 0 6px transparent; }
}

@media (prefers-reduced-motion: reduce) {
  .dao-hero__ring,
  .dao-hero__pulse {
    animation: none;
  }
}
</style>
