<script setup lang="ts">
// The live execution timeline across the bottom of Mission Control: one unified,
// now-anchored stream of the whole fleet's runs. New runs arrive via the Realtime
// bridge (useBotRuns) and appear at the right edge; because NOW is pinned right and
// the shared ticker advances nowMs every second, existing dots drift left on their
// own — the auto-scroll is free. Click a dot to open that run's logs in the inspector.
// Geometry is the pure timelineLayout(); this component only renders + picks a window.
import type { RunRow } from '~/composables/bots/useBotRuns'
import { timelineLayout, type TimelineDot } from '~/bots/timeline'

const props = defineProps<{
  runs: RunRow[]
  nowMs: number
  selectedRunId: string | null
}>()
const emit = defineEmits<{ select: [runId: string, botId: string] }>()

const { t } = useI18n({ useScope: 'global' })

const LANES = 5
const WINDOWS = [
  { key: '1h', ms: 60 * 60 * 1000 },
  { key: '6h', ms: 6 * 60 * 60 * 1000 },
  { key: '24h', ms: 24 * 60 * 60 * 1000 }
]
const windowMs = ref(WINDOWS[1]!.ms) // default 6h

const dots = computed<TimelineDot[]>(() =>
  timelineLayout(props.runs, { nowMs: props.nowMs, windowMs: windowMs.value, lanes: LANES })
)

// Spread lanes vertically between 14% and 86% of the track.
const laneY = (lane: number) => 14 + (lane / (LANES - 1)) * 72
</script>

<template>
  <div class="flex h-full flex-col gap-1">
    <div class="flex items-center justify-between">
      <div class="flex items-center gap-2">
        <span class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">{{ t('bots.mc.timeline') }}</span>
        <span class="text-[10px] text-dimmed">{{ dots.length }}</span>
      </div>
      <div class="flex items-center gap-0.5">
        <button
          v-for="w in WINDOWS"
          :key="w.key"
          type="button"
          class="rounded px-1.5 py-0.5 text-[10px] font-medium transition"
          :class="windowMs === w.ms ? 'bg-elevated text-highlighted' : 'text-dimmed hover:text-muted'"
          @click="windowMs = w.ms"
        >
          {{ w.key }}
        </button>
      </div>
    </div>

    <div class="relative min-h-0 flex-1 overflow-hidden rounded-lg border border-default bg-elevated/20">
      <!-- Now marker at the right edge. -->
      <div class="pointer-events-none absolute inset-y-0 right-0 w-px bg-primary/40" />
      <div class="pointer-events-none absolute right-1 top-0.5 text-[9px] font-medium text-primary/70">now</div>

      <p
        v-if="!dots.length"
        class="pointer-events-none absolute inset-0 flex items-center justify-center px-4 text-center text-[11px] text-dimmed"
      >
        {{ t('bots.mc.timelineEmpty') }}
      </p>

      <button
        v-for="d in dots"
        :key="d.runId"
        type="button"
        class="dot absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-transform hover:scale-150"
        :class="[`dot-${d.status}`, d.runId === selectedRunId ? 'dot-sel' : '']"
        :style="{ left: d.x + '%', top: laneY(d.lane) + '%' }"
        :aria-label="d.botId"
        @click="emit('select', d.runId, d.botId)"
      />
    </div>
  </div>
</template>

<style scoped>
.dot { box-shadow: 0 0 6px -1px currentColor; }
.dot-ok { background: var(--ui-success); color: var(--ui-success); }
.dot-error { background: var(--ui-error); color: var(--ui-error); }
.dot-skipped { background: var(--ui-text-dimmed); color: var(--ui-text-dimmed); }
.dot-sel { outline: 2px solid var(--ui-text-highlighted); outline-offset: 1px; }

/* New dots appear at the right edge — a gentle pop as they stream in. */
.dot {
  animation: dot-in 0.4s ease both;
}
@keyframes dot-in {
  from { opacity: 0; transform: translate(-50%, -50%) scale(0.2); }
  to { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .dot { animation: none; }
}
</style>
