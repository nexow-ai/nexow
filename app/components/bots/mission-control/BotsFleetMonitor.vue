<script setup lang="ts">
// A compact, live fleet monitor docked at the TOP of the Bots panel — the everyday
// glance-able version of the full-screen Mission Control cockpit. It shares the exact
// same data (the useBots store + the useBotRuns Realtime bridge) and the same pure
// deriveFleetStats() folder, so the numbers here and in the cockpit never disagree.
//
// Two states:
//   - No bots yet  → an invitation to deploy the first bot (emits `create`).
//   - Bots exist   → a tight KPI row (active / runs / signals / errors), a fleet-wide
//     run sparkline, and a live next-heartbeat countdown, with a maximize button that
//     opens the full cockpit.
//
// Lifecycle: it only hydrates + ticks while the panel is `active` (open), so a closed
// panel costs nothing. It never STOPS the Realtime channel — that's session-scoped and
// torn down by Mission Control on sign-out; start() is idempotent so both can share it.
import { deriveFleetStats } from '~/bots/fleetStats'
import { formatCountdown } from '~/utils/relativeTime'
import BotRunSparkline from './BotRunSparkline.vue'

const props = defineProps<{ active: boolean }>()
const emit = defineEmits<{ create: [] }>()

const { mcOpen } = useBotsMissionControl()
// The claims id (`sub`) — NOT useSupabaseUser().id, which is undefined and would
// bind the run channel to `user_id=eq.undefined` (no live runs, silently).
const { userId } = useAuth()
const { t } = useI18n({ useScope: 'global' })

const store = useBots()
const { bots, loaded } = store
const runsStore = useBotRuns()
const { runs, counts } = runsStore

// Shared "now" for the heartbeat countdown, advanced once a second WHILE the panel is
// open (never per-node timers) — mirrors the cockpit's single ticker.
const nowMs = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | null = null
function startTicker() {
  if (ticker) return
  nowMs.value = Date.now()
  ticker = setInterval(() => { nowMs.value = Date.now() }, 1000)
}
function stopTicker() {
  if (ticker) { clearInterval(ticker); ticker = null }
}

const stats = computed(() => deriveFleetStats(bots.value, counts.value, nowMs.value))
const errorRateLabel = computed(() => {
  const p = stats.value.errorRatePct
  return `${p > 0 && p < 10 ? p.toFixed(1) : Math.round(p)}%`
})
const hasErrors = computed(() => stats.value.errorRatePct > 0)

/** Human countdown to the next heartbeat: '—' when nothing is scheduled, 'due' once
 *  overdue, else a coarse h/m/s (the same helper the cockpit's stat bar uses). */
const fmtCountdown = (ms: number | null) => formatCountdown(ms, t('bots.mc.due'))

/** Load the run history + ensure the live bridge is running (idempotent). */
function hydrate() {
  if (!userId.value) return
  void runsStore.load()
  runsStore.start(userId.value)
}

// Hydrate + tick only while the panel is open; stop ticking when it closes. Keep the
// Realtime channel alive for the session (reopening is then instant).
watch(() => props.active, (on) => {
  if (on) { hydrate(); startTicker() } else { stopTicker() }
}, { immediate: true })
watch(userId, (id) => { if (id && props.active) hydrate() })
onBeforeUnmount(stopTicker)
</script>

<template>
  <div class="flex flex-col gap-2 rounded-xl border border-default bg-elevated/20 p-2.5">
    <!-- Header: live pulse + title + maximize to the full cockpit. -->
    <div class="flex items-center gap-2">
      <span class="relative flex size-2">
        <span
          v-if="stats.activeBots > 0"
          class="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-60"
        />
        <span class="relative inline-flex size-2 rounded-full" :class="stats.activeBots > 0 ? 'bg-primary' : 'bg-muted'" />
      </span>
      <span class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">{{ t('bots.monitor.title') }}</span>
      <UButton
        v-if="loaded && bots.length > 0"
        class="ml-auto"
        icon="i-lucide-maximize-2"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="t('bots.monitor.expand')"
        @click="mcOpen = true"
      />
    </div>

    <!-- Empty: invite to deploy the first bot. -->
    <div v-if="loaded && bots.length === 0" class="flex flex-col items-center gap-2 px-1 py-2 text-center">
      <span class="flex size-9 items-center justify-center rounded-xl border border-dashed border-default text-dimmed">
        <UIcon name="i-lucide-bot" class="size-[18px]" />
      </span>
      <div class="flex flex-col gap-0.5">
        <p class="text-[13px] font-semibold text-highlighted">{{ t('bots.monitor.emptyTitle') }}</p>
        <p class="text-[11px] leading-snug text-muted">{{ t('bots.monitor.emptySubtitle') }}</p>
      </div>
      <UButton
        :label="t('bots.monitor.emptyCta')"
        icon="i-lucide-plus"
        color="primary"
        variant="subtle"
        size="xs"
        @click="emit('create')"
      />
    </div>

    <!-- Live: KPI row + fleet run sparkline + heartbeat countdown. -->
    <template v-else-if="loaded">
      <div class="grid grid-cols-4 gap-1.5">
        <div class="kpi">
          <span class="kpi-value">{{ stats.activeBots }}</span>
          <span class="kpi-label">{{ t('bots.monitor.active') }}</span>
        </div>
        <div class="kpi">
          <span class="kpi-value">{{ stats.runs24h }}</span>
          <span class="kpi-label">{{ t('bots.monitor.runs') }}</span>
        </div>
        <div class="kpi">
          <span class="kpi-value">{{ stats.signals24h }}</span>
          <span class="kpi-label">{{ t('bots.monitor.signals') }}</span>
        </div>
        <div class="kpi">
          <span class="kpi-value" :class="hasErrors ? 'text-error' : ''">{{ errorRateLabel }}</span>
          <span class="kpi-label">{{ t('bots.monitor.errors') }}</span>
        </div>
      </div>

      <!-- The one number here that is a call to action: bots auto-paused, backing
           off, or overdue. This monitor is docked above the fleet list, so it is
           the first thing a user sees on opening the panel — and a bot that has
           quietly stopped watching their market is the thing they most need told.
           Clicking goes where the per-bot reason and the Resume button live. -->
      <button
        v-if="stats.needsAttention > 0"
        type="button"
        class="flex items-center gap-1.5 rounded-lg border border-warning/40 bg-warning/5 px-2 py-1 text-left text-[11px] text-warning transition-colors hover:bg-warning/10"
        @click="mcOpen = true"
      >
        <UIcon name="i-lucide-heart-pulse" class="size-3.5 shrink-0" />
        <span class="min-w-0 flex-1 truncate">{{ t('bots.monitor.attention', { n: stats.needsAttention }) }}</span>
        <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 opacity-70" />
      </button>

      <!-- Fleet-wide run history; a tick click pops the full cockpit open. -->
      <BotRunSparkline v-if="runs.length" :runs="runs" :max="40" @select="mcOpen = true" />

      <div class="flex items-center justify-between text-[10px]">
        <span class="text-dimmed">{{ t('bots.monitor.nextHeartbeat') }}</span>
        <span class="tabular-nums text-muted">{{ fmtCountdown(stats.nextHeartbeatMs) }}</span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.kpi {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.125rem;
  border-radius: 0.5rem;
  border: 1px solid var(--ui-border);
  background: color-mix(in oklch, var(--ui-bg-default) 40%, transparent);
  padding: 0.3rem 0.25rem;
}
.kpi-value {
  font-size: 0.95rem;
  font-weight: 700;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
  color: var(--ui-text-highlighted);
}
.kpi-label {
  font-size: 9px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--ui-text-dimmed);
}
</style>
