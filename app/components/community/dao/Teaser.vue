<script setup lang="ts">
// Nexow DAO pre-launch tab: an animated governance teaser — an orbiting
// community feeding votes into a central core — plus the four pillars the DAO
// will govern and a dimmed preview of first ballots. Pure presentation
// (CSS-only motion, same recipe as BotsWelcomeShowcase / EmptyHero, honouring
// prefers-reduced-motion); real governance lands behind this surface later.
//
// It also stands in when the DAO IS configured but this deployment can't run it (the
// server's Solana RPC refuses it, or the database lacks the DAO tables). "Coming soon"
// would be untrue there, and it hid exactly that outage for days, so the badge says the
// DAO is unavailable and a line says why.
import type { DaoConfig } from '~/dao/types'

const props = defineProps<{ reason?: DaoConfig['reason'] }>()
const { t } = useI18n({ useScope: 'global' })

const outage = computed(() => (props.reason === 'rpc_blocked' || props.reason === 'not_migrated' ? props.reason : null))

const PILLARS = [
  { id: 'propose', icon: 'i-lucide-lightbulb', delay: '0ms' },
  { id: 'vote', icon: 'i-lucide-vote', delay: '90ms' },
  { id: 'treasury', icon: 'i-lucide-vault', delay: '180ms' },
  { id: 'rewards', icon: 'i-lucide-hand-coins', delay: '270ms' }
] as const

const MOCK_PROPOSALS = [
  { id: 'p1', pct: 72, votes: 341, delay: '0ms' },
  { id: 'p2', pct: 87, votes: 512, delay: '120ms' },
  { id: 'p3', pct: 64, votes: 289, delay: '240ms' }
] as const
</script>

<template>
  <div class="dao h-full overflow-y-auto">
    <div class="mx-auto flex w-full max-w-sm flex-col items-center gap-5 px-4 pb-8 pt-6 text-center">
      <!-- Animated stage: the community orbiting the governance core, votes
           pulsing inward. -->
      <div class="stage relative w-full max-w-[280px]" aria-hidden="true">
        <div class="stage-glow pointer-events-none absolute inset-0" />

        <svg class="relative mx-auto block h-auto w-full" viewBox="0 0 280 180" fill="none">
          <!-- Orbit guides -->
          <circle class="orbit" cx="140" cy="90" r="72" stroke="var(--ui-border)" stroke-width="1" stroke-dasharray="3 7" stroke-opacity="0.55" />
          <circle class="orbit orbit--slow" cx="140" cy="90" r="46" stroke="var(--ui-border)" stroke-width="1" stroke-dasharray="2 5" stroke-opacity="0.4" />

          <!-- Members orbiting the core (two counter-rotating rings) -->
          <g class="member-ring member-ring--outer">
            <circle cx="140" cy="18" r="4.5" class="member" style="--d: 0s" />
            <circle cx="202" cy="126" r="3.5" class="member" style="--d: 0.6s" />
            <circle cx="78" cy="126" r="4" class="member" style="--d: 1.2s" />
          </g>
          <g class="member-ring member-ring--inner">
            <circle cx="186" cy="90" r="3.2" class="member" style="--d: 0.3s" />
            <circle cx="117" cy="50" r="3.6" class="member" style="--d: 0.9s" />
            <circle cx="117" cy="130" r="3" class="member" style="--d: 1.5s" />
          </g>

          <!-- Votes pulsing into the core -->
          <circle class="vote-pulse" r="3" fill="var(--ui-primary)">
            <animateMotion dur="2.8s" repeatCount="indefinite" path="M140 18 C 190 30 190 70 152 84" />
          </circle>
          <circle class="vote-pulse vote-pulse--late" r="2.6" fill="var(--ui-primary)">
            <animateMotion dur="3.4s" repeatCount="indefinite" path="M78 126 C 96 122 112 108 128 96" />
          </circle>

          <!-- Governance core -->
          <g class="core">
            <circle cx="140" cy="90" r="32" class="core-halo" />
            <circle cx="140" cy="90" r="24" class="core-body" />
            <!-- landmark columns -->
            <path
              d="M129 84.5 140 78l11 6.5M130 87h20M132 90v8M137.5 90v8M143 90v8M148 90v8M130 101h20"
              stroke="currentColor"
              stroke-width="1.7"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </g>

          <!-- Ambient sparks -->
          <path d="M52 44l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="var(--ui-primary)" class="spark" style="--d: 0s" />
          <path d="M232 54l1.6 4 4 1.6-4 1.6-1.6 4-1.6-4-4-1.6 4-1.6z" fill="var(--ui-primary)" class="spark" style="--d: 0.7s" />
          <path d="M218 150l1.4 3.4 3.4 1.4-3.4 1.4-1.4 3.4-1.4-3.4-3.4-1.4 3.4-1.4z" fill="var(--ui-primary)" class="spark" style="--d: 1.4s" />
        </svg>
      </div>

      <!-- Identity -->
      <div class="flex w-full flex-col items-center gap-1.5">
        <p class="text-[11px] font-semibold uppercase tracking-[0.14em] text-primary/80">
          {{ t('community.dao.eyebrow') }}
        </p>
        <h2 class="text-lg font-semibold tracking-tight text-highlighted">
          {{ t('community.dao.title') }}
        </h2>
        <p class="max-w-xs text-[13px] leading-snug text-muted">
          {{ t('community.dao.body') }}
        </p>
        <UBadge v-if="outage" color="warning" variant="subtle" size="sm" class="mt-1">
          {{ t('community.dao.unavailable.badge') }}
        </UBadge>
        <UBadge v-else color="primary" variant="subtle" size="sm" class="mt-1">
          {{ t('community.dao.comingSoon') }}
        </UBadge>
        <p v-if="outage" class="dao-outage max-w-xs text-[12px] leading-snug text-warning">
          {{ t(`community.dao.unavailable.${outage}`) }}
        </p>
      </div>

      <!-- The four pillars -->
      <div class="grid w-full grid-cols-2 gap-2 text-left">
        <div
          v-for="pillar in PILLARS"
          :key="pillar.id"
          class="pillar rounded-xl border border-default bg-elevated/40 px-3 py-2.5"
          :style="{ '--d': pillar.delay }"
        >
          <span class="flex size-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <UIcon :name="pillar.icon" class="size-4" />
          </span>
          <p class="mt-1.5 text-[12px] font-semibold text-highlighted">
            {{ t(`community.dao.pillars.${pillar.id}.title`) }}
          </p>
          <p class="mt-0.5 text-[11px] leading-snug text-muted">
            {{ t(`community.dao.pillars.${pillar.id}.body`) }}
          </p>
        </div>
      </div>

      <!-- First ballots: a dimmed preview of how it'll feel -->
      <div class="flex w-full flex-col gap-2">
        <div class="flex items-center justify-between px-0.5">
          <p class="text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">
            {{ t('community.dao.preview.title') }}
          </p>
          <UBadge color="neutral" variant="subtle" size="sm">
            {{ t('community.dao.preview.badge') }}
          </UBadge>
        </div>

        <div
          v-for="proposal in MOCK_PROPOSALS"
          :key="proposal.id"
          class="proposal select-none rounded-xl border border-default bg-elevated/30 px-3 py-2.5 text-left"
          :style="{ '--d': proposal.delay }"
        >
          <div class="flex items-start justify-between gap-2">
            <p class="min-w-0 flex-1 text-[12px] font-medium leading-snug text-highlighted">
              {{ t(`community.dao.preview.proposals.${proposal.id}.title`) }}
            </p>
            <span class="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
              {{ t(`community.dao.preview.proposals.${proposal.id}.tag`) }}
            </span>
          </div>
          <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-elevated">
            <div
              class="proposal-bar h-full rounded-full bg-primary/70"
              :style="{ width: `${proposal.pct}%` }"
            />
          </div>
          <div class="mt-1.5 flex items-center justify-between text-[10px] tabular-nums text-dimmed">
            <span class="font-medium text-primary/80">{{ t('community.dao.preview.for', { n: proposal.pct }) }}</span>
            <span>{{ t('community.dao.preview.votes', { n: proposal.votes }) }}</span>
          </div>
        </div>
      </div>

      <p class="max-w-xs text-[11px] leading-snug text-dimmed">
        {{ t('community.dao.footer') }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.dao > div {
  animation: dao-in 0.5s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes dao-in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.stage-glow {
  background: radial-gradient(circle at 50% 48%, color-mix(in oklch, var(--ui-primary) 16%, transparent), transparent 62%);
}

.orbit {
  animation: dao-orbit-drift 14s linear infinite;
}

.orbit--slow {
  animation-duration: 22s;
  animation-direction: reverse;
}

@keyframes dao-orbit-drift {
  to {
    stroke-dashoffset: -80;
  }
}

/* Counter-rotating member rings around the core. Not `.ring`: that is also Tailwind's ring
   utility, which Nuxt UI's subtle UBadge carries, and the badge is a child component's root,
   so this scoped rule matched it and spun the badge (a full turn every 26s) since launch. */
.member-ring {
  transform-origin: 140px 90px;
  animation: dao-ring-spin 26s linear infinite;
}

.member-ring--inner {
  animation-duration: 18s;
  animation-direction: reverse;
}

@keyframes dao-ring-spin {
  to {
    transform: rotate(360deg);
  }
}

.member {
  fill: color-mix(in oklch, var(--ui-primary) 70%, var(--ui-text-dimmed));
  animation: dao-member-blink 3.6s ease-in-out infinite;
  animation-delay: var(--d);
}

@keyframes dao-member-blink {
  0%, 100% {
    opacity: 0.45;
  }
  50% {
    opacity: 1;
  }
}

.vote-pulse {
  opacity: 0;
  animation: dao-pulse-fade 2.8s ease-in-out infinite;
}

.vote-pulse--late {
  animation-duration: 3.4s;
  animation-delay: 1.1s;
}

@keyframes dao-pulse-fade {
  0%, 100% {
    opacity: 0;
  }
  25%, 70% {
    opacity: 0.9;
  }
}

.core {
  color: var(--ui-primary);
}

.core-halo {
  fill: color-mix(in oklch, var(--ui-primary) 14%, transparent);
  transform-box: fill-box;
  transform-origin: center;
  animation: dao-halo-breathe 3.2s ease-in-out infinite;
}

.core-body {
  fill: color-mix(in oklch, var(--ui-bg-elevated) 88%, transparent);
  stroke: color-mix(in oklch, var(--ui-primary) 55%, var(--ui-border));
  stroke-width: 1.6;
  animation: dao-core-glow 3.2s ease-in-out infinite;
}

@keyframes dao-halo-breathe {
  0%, 100% {
    opacity: 0.55;
    transform: scale(0.92);
  }
  50% {
    opacity: 1;
    transform: scale(1.12);
  }
}

@keyframes dao-core-glow {
  0%, 100% {
    filter: drop-shadow(0 0 6px color-mix(in oklch, var(--ui-primary) 35%, transparent));
  }
  50% {
    filter: drop-shadow(0 0 14px color-mix(in oklch, var(--ui-primary) 65%, transparent));
  }
}

.spark {
  opacity: 0;
  transform-box: fill-box;
  transform-origin: center;
  animation: dao-spark-pop 4.6s ease-in-out infinite;
  animation-delay: var(--d);
}

@keyframes dao-spark-pop {
  0%, 100% {
    opacity: 0;
    transform: scale(0.5);
  }
  12%, 24% {
    opacity: 0.85;
    transform: scale(1);
  }
  36% {
    opacity: 0;
    transform: scale(0.5);
  }
}

.pillar,
.proposal {
  animation: dao-rise 0.55s cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: var(--d);
}

@keyframes dao-rise {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

/* Vote bars grow in from the left once their card has landed. */
.proposal-bar {
  transform-origin: left center;
  animation: dao-bar-grow 0.9s cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: calc(var(--d) + 250ms);
}

@keyframes dao-bar-grow {
  from {
    transform: scaleX(0);
  }
  to {
    transform: scaleX(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .dao > div,
  .orbit,
  .member-ring,
  .member,
  .vote-pulse,
  .core-halo,
  .core-body,
  .spark,
  .pillar,
  .proposal,
  .proposal-bar {
    animation: none;
  }

  .vote-pulse {
    opacity: 0;
  }

  .member {
    opacity: 0.8;
  }
}
</style>
