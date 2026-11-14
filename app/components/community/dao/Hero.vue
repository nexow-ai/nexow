<script setup lang="ts">
// The DAO's front door. An emblem — members orbiting the governance core, with votes
// streaming into it while ballots are open — beside who it is and which network it
// runs on; the treasury counting up to its balance; the members, open votes and
// credits pool; and a live strip that ticks down to the next ballot closing.
//
// Motion is activity-driven and only runs while the tab is on screen (`active`, from
// DaoTab's visibility observer): the rings turn and the vote pulses flow only when
// there are open votes to flow from. Nothing moves under prefers-reduced-motion.
import { daoCountdown } from '~/dao/display'
import { compact } from '~/dao/charts'
import { fromBaseUnits } from '~/marketplace/usdc'

const props = defineProps<{ active: boolean; now: number }>()
const emit = defineEmits<{ ballots: [] }>()

const { t } = useI18n({ useScope: 'global' })
const dao = useDao()
const people = useDaoPeople()
onMounted(() => void people.load())
/** Who voted today: faces under the tagline, so the DAO reads as people. */
const activeToday = computed(() => people.data.value?.activeToday ?? [])
const activeCount = computed(() => people.data.value?.activeTodayCount ?? 0)

// Full screen = the Community panel maximized (a sheet over the app); the DAO's wide
// layout takes over from there (container queries in DaoTab).
const { isPanelExpanded, togglePanelExpanded } = usePanelExpand()
const fullScreen = computed(() => isPanelExpanded('community'))
// SVG ids can't carry the punctuation useId may produce.
const uid = `dao${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`

const ov = computed(() => dao.overview.value)
const isDevnet = computed(() => dao.config.value?.cluster === 'devnet')

// The treasury counts up to its balance (null = the chain couldn't be read: '—').
const treasuryUsdc = computed(() => {
  const units = ov.value?.treasury.usdcUnits
  if (units === null) return null
  return fromBaseUnits(units ?? '0')
})
const treasuryShown = useCountUp(treasuryUsdc)
const treasuryLabel = computed(() => {
  const v = treasuryShown.value
  if (v == null) return '—'
  return v.toLocaleString(undefined, { maximumFractionDigits: v >= 1000 ? 0 : 2 })
})

const open = computed(() => dao.live.value.filter(p => p.state === 'voting' || p.state === 'cooloff'))
const liveCount = computed(() => open.value.length)
const membersShown = useCountUp(computed(() => ov.value?.members ?? 0))
const poolShown = useCountUp(computed(() => ov.value?.pool.balance ?? 0))
const st = computed(() => dao.stats.value)
const votes14 = computed(() => (st.value?.votesByDay ?? []).reduce((n, d) => n + d.votes, 0))
const votesShown = useCountUp(votes14)

// Stat tiles: label · value · change · trend (a sparkline in the series tone, the
// latest point marked). Members over 14 days, votes cast per day, the pool's history.
const tiles = computed(() => {
  const members = st.value?.membersByDay ?? []
  const weekAgo = members.length > 7 ? members[members.length - 8]!.members : members[0]?.members ?? 0
  const memberDelta = (members[members.length - 1]?.members ?? 0) - weekAgo
  const pool = st.value?.poolSeries ?? []
  return [
    {
      id: 'members',
      value: Math.round(membersShown.value ?? 0).toLocaleString(),
      label: t('dao.hero.members'),
      delta: memberDelta > 0 ? t('dao.hero.weekDelta', { n: memberDelta }) : '',
      trend: members.map(d => d.members)
    },
    {
      id: 'votes',
      value: compact(Math.round(votesShown.value ?? 0)),
      label: t('dao.hero.votes14'),
      delta: '',
      trend: (st.value?.votesByDay ?? []).map(d => d.votes)
    },
    {
      id: 'pool',
      value: compact(Math.round(poolShown.value ?? 0)),
      label: t('dao.hero.pool'),
      delta: '',
      trend: pool.length > 1 ? pool.map(p => p.balance) : [ov.value?.pool.balance ?? 0, ov.value?.pool.balance ?? 0]
    }
  ]
})

/** The ballot that closes next, as a ticking clock. */
const nextClose = computed(() => {
  let best: { ms: number; label: string } | null = null
  for (const p of open.value) {
    const c = daoCountdown(p.state === 'cooloff' ? p.cooloffEndsAt : p.votingEndsAt, props.now)
    if (c && (!best || c.ms < best.ms)) best = c
  }
  return best
})

// Vote pulses: one per open ballot (up to three), only while something is open.
const reducedMotion = import.meta.client && typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
const pulses = computed(() => (props.active && !reducedMotion ? Math.min(3, liveCount.value) : 0))
const PULSE_PATHS = [
  'M60 6 C 92 14 96 44 66 56',
  'M110 82 C 96 104 70 100 64 66',
  'M12 84 C 14 58 36 52 55 61'
]
</script>

<template>
  <header class="dao-hero relative overflow-hidden px-3 pb-3 pt-3" :class="{ 'dao-hero--live': liveCount > 0 }">
    <div class="dao-hero__bg pointer-events-none absolute inset-0" aria-hidden="true" />
    <div class="dao-hero__grid pointer-events-none absolute inset-0" aria-hidden="true" />

    <div class="relative flex items-center gap-3">
      <!-- The emblem -->
      <div class="dao-emblem relative size-[84px] shrink-0" aria-hidden="true">
        <svg class="absolute inset-0 size-full text-primary" viewBox="0 0 120 120" fill="none">
          <defs>
            <radialGradient :id="`${uid}-core`" cx="40%" cy="35%" r="70%">
              <stop offset="0%" stop-color="var(--ui-primary)" stop-opacity="0.95" />
              <stop offset="100%" stop-color="var(--ui-primary)" stop-opacity="0.55" />
            </radialGradient>
          </defs>
          <circle cx="60" cy="60" r="56" fill="currentColor" fill-opacity="0.06" />
          <circle cx="60" cy="60" r="54" stroke="currentColor" stroke-opacity="0.28" stroke-dasharray="3 6" />
          <circle cx="60" cy="60" r="36" stroke="currentColor" stroke-opacity="0.22" stroke-dasharray="2 5" />
          <g class="dao-emblem__ring dao-emblem__ring--outer">
            <circle cx="60" cy="6" r="4.2" fill="currentColor" />
            <circle cx="107" cy="87" r="3.4" fill="currentColor" fill-opacity="0.75" />
            <circle cx="13" cy="87" r="3.8" fill="currentColor" fill-opacity="0.85" />
          </g>
          <g class="dao-emblem__ring dao-emblem__ring--inner">
            <circle cx="96" cy="60" r="2.8" fill="currentColor" fill-opacity="0.8" />
            <circle cx="42" cy="29" r="3.1" fill="currentColor" fill-opacity="0.65" />
            <circle cx="42" cy="91" r="2.6" fill="currentColor" fill-opacity="0.7" />
          </g>
          <!-- Votes streaming into the core: only while ballots are open. -->
          <circle v-for="i in pulses" :key="i" r="2.6" fill="currentColor">
            <animateMotion :dur="`${2.4 + i * 0.5}s`" :begin="`${i * 0.45}s`" repeatCount="indefinite" :path="PULSE_PATHS[i - 1]" />
            <animate attributeName="opacity" values="0;1;1;0" :dur="`${2.4 + i * 0.5}s`" :begin="`${i * 0.45}s`" repeatCount="indefinite" />
          </circle>
          <circle class="dao-emblem__halo" cx="60" cy="60" r="27" fill="currentColor" fill-opacity="0.14" />
          <circle cx="60" cy="60" r="21" :fill="`url(#${uid}-core)`" />
        </svg>
        <UIcon name="i-lucide-landmark" class="absolute left-1/2 top-1/2 size-5 -translate-x-1/2 -translate-y-1/2 text-inverted" />
      </div>

      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-1.5">
          <h2 class="dao-hero__title dao-display text-[19px] font-bold leading-tight tracking-tight text-highlighted">{{ t('community.dao.title') }}</h2>
          <UTooltip :text="isDevnet ? t('dao.hero.devnetTip') : t('dao.hero.mainnetTip')">
            <span
              class="inline-flex items-center gap-1 rounded-full px-1.5 py-px text-[10px] font-semibold"
              :class="isDevnet ? 'dao-hero__net--test' : 'dao-hero__net--live'"
              data-testid="dao-network"
            >
              <span class="size-1.5 rounded-full bg-current" />
              {{ isDevnet ? t('dao.hero.devnet') : t('dao.hero.mainnet') }}
            </span>
          </UTooltip>
        </div>
        <p class="mt-1 text-[12px] leading-snug text-muted">{{ t('dao.hero.tagline') }}</p>
        <p v-if="activeToday.length" class="mt-1.5 flex items-center gap-1.5 text-[11px] text-dimmed" data-testid="dao-hero-active">
          <UAvatarGroup size="3xs" :max="4">
            <UAvatar v-for="p in activeToday" :key="p.wallet" :src="p.avatarUrl ?? undefined" :alt="p.username ?? p.wallet" />
          </UAvatarGroup>
          {{ t('dao.people.votedToday', { n: activeCount }, activeCount) }}
        </p>
      </div>
      <UTooltip :text="fullScreen ? t('dao.hero.exitFullScreen') : t('dao.hero.fullScreen')">
        <UButton
          class="self-start"
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="fullScreen ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2'"
          :aria-label="fullScreen ? t('dao.hero.exitFullScreen') : t('dao.hero.fullScreen')"
          data-testid="dao-fullscreen"
          @click="togglePanelExpanded('community')"
        />
      </UTooltip>
    </div>

    <!-- The treasury, counting up -->
    <div class="dao-hero__vault relative mt-3 overflow-hidden rounded-2xl px-3.5 py-2.5">
      <div class="dao-hero__sheen pointer-events-none absolute inset-0" aria-hidden="true" />
      <p class="relative flex items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.1em] text-primary/80">
        <UIcon name="i-lucide-vault" class="size-3" />
        {{ t('dao.hero.treasury') }}
      </p>
      <p class="relative mt-0.5 flex items-baseline gap-1.5" data-testid="dao-treasury">
        <span class="dao-hero__amount dao-display text-[30px] font-bold tabular-nums leading-none text-highlighted">{{ treasuryLabel }}</span>
        <span class="text-[12px] font-semibold text-muted">USDC</span>
      </p>
    </div>

    <div class="relative mt-1.5 grid grid-cols-3 gap-1.5">
      <div v-for="tile in tiles" :key="tile.id" class="dao-hero__stat flex min-w-0 flex-col rounded-xl px-2.5 pb-1.5 pt-2" :data-testid="`dao-tile-${tile.id}`">
        <p class="truncate text-[10px] font-medium text-dimmed">{{ tile.label }}</p>
        <p class="flex min-w-0 items-baseline gap-1">
          <span class="dao-display truncate text-[15px] font-bold leading-tight text-highlighted">{{ tile.value }}</span>
          <span v-if="tile.delta" class="truncate text-[9.5px] font-semibold text-primary">{{ tile.delta }}</span>
        </p>
        <CommunityDaoChartSparkline class="mt-1" :values="tile.trend" :label="tile.label" />
      </div>
    </div>

    <!-- The pulse: what's live and when it closes -->
    <button
      type="button"
      class="dao-hero__live relative mt-1.5 flex w-full items-center gap-2 rounded-xl px-3 py-1.5 text-left text-[11.5px]"
      data-testid="dao-live-strip"
      @click="emit('ballots')"
    >
      <template v-if="liveCount">
        <span class="dao-hero__live-dot relative flex size-2 shrink-0 rounded-full bg-primary" />
        <span class="font-semibold uppercase tracking-[0.08em] text-primary">{{ t('dao.hero.liveLabel') }}</span>
        <span class="min-w-0 flex-1 truncate text-muted">
          {{ t('dao.hero.pulse', { n: liveCount }, liveCount) }}<template v-if="nextClose"> · {{ t('dao.hero.nextCloses') }}</template>
        </span>
        <span v-if="nextClose" class="shrink-0 font-semibold tabular-nums" :class="nextClose.ms < 60_000 ? 'text-error' : 'text-highlighted'">{{ nextClose.label }}</span>
        <UIcon name="i-lucide-chevron-down" class="size-3.5 shrink-0 text-dimmed" />
      </template>
      <template v-else>
        <UIcon name="i-lucide-moon-star" class="size-3.5 shrink-0 text-dimmed" />
        <span class="min-w-0 flex-1 truncate text-muted">{{ t('dao.hero.quiet') }}</span>
        <UIcon name="i-lucide-chevron-down" class="size-3.5 shrink-0 text-dimmed" />
      </template>
    </button>
  </header>
</template>

<style scoped>
.dao-hero__bg {
  background:
    radial-gradient(90% 70% at 12% 0%, color-mix(in oklch, var(--ui-primary) 20%, transparent), transparent 62%),
    radial-gradient(70% 60% at 100% 20%, color-mix(in oklch, oklch(0.62 0.19 293) 12%, transparent), transparent 60%),
    radial-gradient(80% 60% at 60% 100%, color-mix(in oklch, var(--ui-primary) 8%, transparent), transparent 70%);
}

/* The canvas's own dot grid, faded out downwards: the DAO lives in the same world. */
.dao-hero__grid {
  background-image: radial-gradient(color-mix(in oklch, var(--ui-text-muted) 35%, transparent) 0.8px, transparent 0.9px);
  background-size: 14px 14px;
  mask-image: linear-gradient(180deg, black, transparent 65%);
  opacity: 0.5;
}

.dao-hero__title {
  font-family: var(--dao-font-display, inherit);
}

.dao-hero__net--test {
  color: var(--ui-warning);
  background: color-mix(in oklch, var(--ui-warning) 14%, transparent);
}

.dao-hero__net--live {
  color: var(--ui-success);
  background: color-mix(in oklch, var(--ui-success) 14%, transparent);
}

.dao-hero__vault {
  background: linear-gradient(135deg, color-mix(in oklch, var(--ui-primary) 16%, var(--ui-bg)), color-mix(in oklch, var(--ui-primary) 5%, var(--ui-bg)) 70%);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 30%, transparent), 0 6px 20px -12px color-mix(in oklch, var(--ui-primary) 60%, transparent);
}

.dao-hero__amount {
  font-family: var(--dao-font-display, inherit);
  letter-spacing: -0.02em;
}

/* A slow light sweep across the vault, only while the tab is on screen. */
.dao-hero__sheen {
  background: linear-gradient(105deg, transparent 35%, color-mix(in oklch, white 18%, transparent) 50%, transparent 65%);
  transform: translateX(-120%);
  animation: dao-sheen 6s ease-in-out 1.2s infinite;
  animation-play-state: paused;
}

.dao-hero__stat {
  background: color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.dao-hero__live {
  background: color-mix(in oklch, var(--ui-bg-elevated) 45%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
  transition: box-shadow 0.2s ease;
}

.dao-hero--live .dao-hero__live {
  background: color-mix(in oklch, var(--ui-primary) 7%, var(--ui-bg));
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 30%, transparent);
}

.dao-hero__live:hover {
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 50%, transparent);
}

.dao-hero__live-dot::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 9999px;
  background: var(--ui-primary);
  animation: dao-ping 1.6s cubic-bezier(0, 0, 0.2, 1) infinite;
  animation-play-state: paused;
}

/* Rings turn only while votes are open and the tab is on screen. */
.dao-emblem__ring {
  transform-origin: 60px 60px;
  animation: dao-spin 40s linear infinite;
  animation-play-state: paused;
}

.dao-emblem__ring--inner {
  animation-duration: 26s;
  animation-direction: reverse;
}

.dao-emblem__halo {
  transform-origin: 60px 60px;
  animation: dao-breathe 3.2s ease-in-out infinite;
  animation-play-state: paused;
}

.dao-hero__pulse {
  animation: dao-pulse 1.8s ease-out infinite;
  animation-play-state: paused;
}

:global(.dao-visible) .dao-hero__sheen,
:global(.dao-visible) .dao-hero__live-dot::after,
:global(.dao-visible) .dao-hero__pulse,
:global(.dao-visible) .dao-hero--live .dao-emblem__ring,
:global(.dao-visible) .dao-hero--live .dao-emblem__halo {
  animation-play-state: running;
}

@keyframes dao-spin { to { transform: rotate(360deg); } }
@keyframes dao-breathe { 50% { transform: scale(1.12); opacity: 0.6; } }
@keyframes dao-sheen { 0% { transform: translateX(-120%); } 35%, 100% { transform: translateX(120%); } }
@keyframes dao-ping { 75%, 100% { transform: scale(2.4); opacity: 0; } }
@keyframes dao-pulse {
  0% { box-shadow: 0 0 0 0 color-mix(in oklch, var(--ui-primary) 60%, transparent); }
  80%, 100% { box-shadow: 0 0 0 6px transparent; }
}

@media (prefers-reduced-motion: reduce) {
  .dao-emblem__ring,
  .dao-emblem__halo,
  .dao-hero__sheen,
  .dao-hero__live-dot::after,
  .dao-hero__pulse {
    animation: none;
  }
}
</style>
