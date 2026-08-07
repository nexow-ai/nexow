<script setup lang="ts">
// The Mission Control KPI strip: the live pulse of the fleet across the top of the
// cockpit. Pure presentation — it renders the numbers derived by
// deriveFleetStats() (app/bots/fleetStats.ts); the host owns the data + the 1s
// ticker that advances the next-heartbeat countdown.
import type { FleetStats } from '~/bots/fleetStats'
import { formatCountdown } from '~/utils/relativeTime'

const props = defineProps<{ stats: FleetStats }>()
const { t } = useI18n({ useScope: 'global' })

/** Human countdown to the next heartbeat: '—' when nothing is scheduled, 'due'
 *  once overdue, else a coarse h/m/s. */
const fmtCountdown = (ms: number | null) => formatCountdown(ms, t('bots.mc.due'))

const errorRateLabel = computed(() => {
  const p = props.stats.errorRatePct
  return `${p > 0 && p < 10 ? p.toFixed(1) : Math.round(p)}%`
})
const hasErrors = computed(() => props.stats.errorRatePct > 0)
</script>

<template>
  <div class="flex flex-wrap items-stretch gap-2">
    <!-- Active bots — the headline, with a live pulse when any are running. -->
    <div class="kpi">
      <div class="flex items-center gap-1.5">
        <span class="relative flex size-2">
          <span
            v-if="stats.activeBots > 0"
            class="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-70"
          />
          <span class="relative inline-flex size-2 rounded-full" :class="stats.activeBots > 0 ? 'bg-success' : 'bg-muted'" />
        </span>
        <span class="kpi-label">{{ t('bots.mc.kpi.activeBots') }}</span>
      </div>
      <span class="kpi-value">{{ stats.activeBots }}</span>
    </div>

    <!-- Runs in the last 24h. -->
    <div class="kpi">
      <div class="flex items-center gap-1.5">
        <UIcon name="i-lucide-activity" class="size-3.5 text-muted" />
        <span class="kpi-label">{{ t('bots.mc.kpi.runs24h') }}</span>
      </div>
      <span class="kpi-value">{{ stats.runs24h }}</span>
    </div>

    <!-- Signals emitted in the last 24h. -->
    <div class="kpi">
      <div class="flex items-center gap-1.5">
        <UIcon name="i-lucide-radio" class="size-3.5 text-muted" />
        <span class="kpi-label">{{ t('bots.mc.kpi.signals24h') }}</span>
      </div>
      <span class="kpi-value">{{ stats.signals24h }}</span>
    </div>

    <!-- Error rate — turns red when non-zero. -->
    <div class="kpi">
      <div class="flex items-center gap-1.5">
        <UIcon
          name="i-lucide-triangle-alert"
          class="size-3.5"
          :class="hasErrors ? 'text-error' : 'text-muted'"
        />
        <span class="kpi-label">{{ t('bots.mc.kpi.errorRate') }}</span>
      </div>
      <span class="kpi-value" :class="hasErrors ? 'text-error' : ''">{{ errorRateLabel }}</span>
    </div>

    <!-- Bots that need the user: auto-paused, retrying, or overdue. Only appears
         when there is something to act on — a permanent "0" would be noise, and
         the strip's job is to make a real one impossible to miss. -->
    <div v-if="stats.needsAttention > 0" class="kpi border-warning/50 bg-warning/5">
      <div class="flex items-center gap-1.5">
        <UIcon name="i-lucide-heart-pulse" class="size-3.5 text-warning" />
        <span class="kpi-label">{{ t('bots.mc.kpi.attention') }}</span>
      </div>
      <span class="kpi-value text-warning">{{ stats.needsAttention }}</span>
    </div>

    <!-- Countdown to the next scheduled heartbeat. -->
    <div class="kpi">
      <div class="flex items-center gap-1.5">
        <UIcon name="i-lucide-timer" class="size-3.5 text-muted" />
        <span class="kpi-label">{{ t('bots.mc.kpi.nextRun') }}</span>
      </div>
      <span class="kpi-value tabular-nums">{{ fmtCountdown(stats.nextHeartbeatMs) }}</span>
    </div>
  </div>
</template>

<style scoped>
.kpi {
  display: flex;
  min-width: 7.5rem;
  flex: 1 1 0%;
  flex-direction: column;
  gap: 0.25rem;
  border-radius: 0.75rem;
  border: 1px solid var(--ui-border);
  background: color-mix(in oklch, var(--ui-bg-elevated) 40%, transparent);
  padding: 0.5rem 0.75rem;
}
.kpi-label {
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--ui-text-dimmed);
}
.kpi-value {
  font-size: 1.25rem;
  font-weight: 700;
  line-height: 1.1;
  color: var(--ui-text-highlighted);
}
</style>
