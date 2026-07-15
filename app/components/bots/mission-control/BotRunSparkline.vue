<script setup lang="ts">
// A compact run-history strip for one bot: one tick per recent run, oldest → newest,
// coloured by outcome (ok green / error red / skipped dim). Doubles as a picker —
// clicking a tick selects that run so its logs show in the inspector. Pure SVG in a
// 0–100 space, stretched to the strip (preserveAspectRatio none).
import type { RunRow } from '~/composables/bots/useBotRuns'

const props = withDefaults(defineProps<{
  runs: RunRow[]
  selectedRunId?: string | null
  max?: number
}>(), { selectedRunId: null, max: 28 })

defineEmits<{ select: [id: string] }>()

// Oldest → newest across the strip. Height carries a subtle duration signal so a slow
// run stands a touch taller, but the dominant read is the status colour.
const ticks = computed(() => {
  const recent = props.runs.slice(0, props.max).reverse()
  const maxDur = Math.max(1, ...recent.map((r) => r.duration_ms ?? 0))
  const n = recent.length
  const slot = n ? 100 / n : 100
  return recent.map((r, i) => ({
    id: r.id,
    x: i * slot,
    w: slot,
    h: 40 + ((r.duration_ms ?? 0) / maxDur) * 55,
    status: r.status,
    selected: r.id === props.selectedRunId
  }))
})
</script>

<template>
  <svg
    v-if="ticks.length"
    class="h-9 w-full"
    viewBox="0 0 100 100"
    preserveAspectRatio="none"
    role="img"
  >
    <rect
      v-for="t in ticks"
      :key="t.id"
      class="tick cursor-pointer"
      :class="[`tick-${t.status}`, t.selected ? 'tick-sel' : '']"
      :x="t.x + 0.6"
      :y="100 - t.h"
      :width="Math.max(0.8, t.w - 1.2)"
      :height="t.h"
      rx="0.6"
      @click="$emit('select', t.id)"
    />
  </svg>
</template>

<style scoped>
.tick { opacity: 0.8; transition: opacity 0.15s ease; }
.tick:hover { opacity: 1; }
.tick-ok { fill: var(--ui-success); }
.tick-error { fill: var(--ui-error); }
.tick-skipped { fill: var(--ui-text-dimmed); }
.tick-sel { opacity: 1; stroke: var(--ui-text-highlighted); stroke-width: 0.8; }
</style>
