<script setup lang="ts">
// One activity chart of the Stats tab: up to four series on ONE axis, each a 2px line with
// a node on every bucket where it has events. Pointing anywhere snaps a crosshair to the
// nearest bucket and shows every series' value there; clicking (or Enter) picks the bucket,
// and the parent loads that bucket's events below the charts.
//
// Drawn in real pixels (viewBox = the box), unlike StatsChart's stretched 0–100 box,
// because nodes are circles: in a stretched box they would be ellipses.
//
// The parent owns the hover/pin index so every chart on the tab reads the same moment.
// Colours are fixed hex set via :style (SVG presentation attributes cannot resolve var()).
import { computed, ref, useId } from 'vue'
import { niceMax } from '~/widgets/stats/chartMath'
import type { ActivityChartSeries, ActivityTooltipRow } from '~/widgets/stats/activity'

const props = withDefaults(defineProps<{
  series: ActivityChartSeries[]
  ariaLabel: string
  /** Formats a plotted value (credits, a count). */
  format: (v: number) => string
  /** Buckets where something failed: their nodes wear a red ring. */
  errorBuckets?: boolean[]
  /** Extra tooltip lines for a bucket (tokens, latency, failures). */
  extraRows?: (index: number) => ActivityTooltipRow[]
  /** The bucket's time label. */
  bucketLabel: (index: number) => string
  /** Hover ?? pin, owned by the parent. */
  activeIndex?: number | null
  /** The picked bucket (drawn stronger than a hover). */
  pinnedIndex?: number | null
  height?: number
}>(), {
  errorBuckets: () => [],
  extraRows: undefined,
  activeIndex: null,
  pinnedIndex: null,
  height: 96
})

const emit = defineEmits<{
  hover: [index: number | null]
  pin: [index: number | null]
}>()

const box = ref<HTMLElement | null>(null)
const width = useElementWidth(box, 320)

const PAD_X = 6
const PAD_TOP = 8
const PAD_BOTTOM = 6

const count = computed(() => Math.max(0, ...props.series.map((s) => s.values.length)))
const max = computed(() => niceMax(Math.max(0, ...props.series.flatMap((s) => s.values))))

function x(i: number): number {
  const n = count.value
  const inner = Math.max(1, width.value - PAD_X * 2)
  return PAD_X + (n <= 1 ? inner / 2 : (i / (n - 1)) * inner)
}
function y(v: number): number {
  const inner = props.height - PAD_TOP - PAD_BOTTOM
  return PAD_TOP + inner - (Math.max(0, v) / max.value) * inner
}

const lines = computed(() =>
  props.series.map((s) => ({
    ...s,
    d: s.values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(''),
    nodes: s.values
      .map((v, i) => ({ i, v, cx: x(i), cy: y(v), failed: !!props.errorBuckets[i] }))
      .filter((p) => p.v > 0)
  }))
)

const baselineY = computed(() => y(0))
const activeX = computed(() => (props.activeIndex === null || props.activeIndex >= count.value ? null : x(props.activeIndex)))

// ---- the tooltip --------------------------------------------------------------------

const tooltip = computed(() => {
  const i = props.activeIndex
  if (i === null || i < 0 || i >= count.value) return null
  const rows: ActivityTooltipRow[] = props.series.map((s) => ({ label: s.label, value: props.format(s.values[i] ?? 0), color: s.color }))
  if (props.extraRows) rows.push(...props.extraRows(i))
  const left = x(i)
  return { when: props.bucketLabel(i), rows, left, flip: left > width.value * 0.6 }
})

// ---- input --------------------------------------------------------------------------

function indexAt(e: PointerEvent | MouseEvent): number | null {
  const el = e.currentTarget as SVGElement | null
  const rect = el?.getBoundingClientRect()
  if (!rect || rect.width <= 0 || count.value === 0) return null
  const px = e.clientX - rect.left
  const inner = Math.max(1, rect.width - PAD_X * 2)
  const frac = Math.max(0, Math.min(1, (px - PAD_X) / inner))
  return Math.round(frac * (count.value - 1))
}

function onMove(e: PointerEvent) {
  emit('hover', indexAt(e))
}
function onLeave() {
  emit('hover', null)
}
function onClick(e: MouseEvent) {
  const i = indexAt(e)
  // Clicking the picked bucket again lets it go.
  emit('pin', i !== null && i === props.pinnedIndex ? null : i)
}
function onKeydown(e: KeyboardEvent) {
  if (count.value === 0) return
  const last = count.value - 1
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault()
    const from = props.pinnedIndex ?? props.activeIndex ?? last
    emit('pin', Math.max(0, Math.min(last, from + (e.key === 'ArrowLeft' ? -1 : 1))))
  } else if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    emit('pin', props.pinnedIndex ?? props.activeIndex ?? last)
  } else if (e.key === 'Escape') {
    emit('pin', null)
  }
}

const gridId = `activity-chart-${useId()}`
</script>

<template>
  <div class="activity-chart flex flex-col gap-1">
    <!-- Legend: line keys (the mark is a line), names in text ink. -->
    <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-muted">
      <span v-for="s in series" :key="s.key" class="inline-flex items-center gap-1" :data-series="s.key">
        <span class="legend-key" :style="{ background: s.color }" aria-hidden="true" />
        {{ s.label }}
      </span>
    </div>

    <div ref="box" class="relative" :style="{ height: `${height}px` }">
      <svg
        class="block h-full w-full"
        :viewBox="`0 0 ${width} ${height}`"
        role="img"
        :aria-label="ariaLabel"
        :aria-describedby="gridId"
        tabindex="0"
        @pointermove="onMove"
        @pointerleave="onLeave"
        @click="onClick"
        @keydown="onKeydown"
      >
        <!-- Recessive baseline + the max gridline. -->
        <line :x1="PAD_X" :x2="width - PAD_X" :y1="baselineY" :y2="baselineY" class="grid-line" />
        <line :x1="PAD_X" :x2="width - PAD_X" :y1="PAD_TOP" :y2="PAD_TOP" class="grid-line grid-line--max" />

        <line v-if="activeX !== null" :x1="activeX" :x2="activeX" :y1="0" :y2="height" class="crosshair" />

        <g v-for="s in lines" :key="s.key" :data-series="s.key">
          <path
            :d="s.d"
            fill="none"
            :style="{ stroke: s.color }"
            stroke-width="2"
            stroke-linejoin="round"
            stroke-linecap="round"
          />
          <circle
            v-for="p in s.nodes"
            :key="p.i"
            :cx="p.cx"
            :cy="p.cy"
            :r="p.i === pinnedIndex ? 5 : 4"
            class="node"
            :class="{ 'node--failed': p.failed, 'node--active': p.i === activeIndex }"
            :style="{ fill: s.color }"
            :data-bucket="p.i"
          />
        </g>
      </svg>

      <span class="pointer-events-none absolute right-1 top-0 text-[9px] leading-none text-dimmed">{{ format(max) }}</span>

      <!-- One tooltip, every series: values lead, labels follow. -->
      <div
        v-if="tooltip"
        class="activity-tip pointer-events-none absolute top-1 z-10 min-w-28 rounded-md border border-default bg-default/95 px-2 py-1 text-[10px] shadow-sm backdrop-blur"
        :style="tooltip.flip ? { right: `${width - tooltip.left + 8}px` } : { left: `${tooltip.left + 8}px` }"
      >
        <div class="mb-0.5 text-dimmed">{{ tooltip.when }}</div>
        <div v-for="(row, k) in tooltip.rows" :key="k" class="flex items-center gap-1.5 whitespace-nowrap">
          <span v-if="row.color" class="tip-key" :style="{ background: row.color }" aria-hidden="true" />
          <span v-else class="tip-key tip-key--none" aria-hidden="true" />
          <span class="font-semibold tabular-nums text-highlighted">{{ row.value }}</span>
          <span class="text-muted">{{ row.label }}</span>
        </div>
      </div>
    </div>

    <!-- The same numbers without a pointer: a screen reader's table view. -->
    <table :id="gridId" class="sr-only">
      <caption>{{ ariaLabel }}</caption>
      <thead>
        <tr>
          <th scope="col">{{ bucketLabel(0) }}</th>
          <th v-for="s in series" :key="s.key" scope="col">{{ s.label }}</th>
        </tr>
      </thead>
      <tbody>
        <template v-for="i in count" :key="i">
          <tr v-if="series.some((s) => (s.values[i - 1] ?? 0) > 0)">
            <th scope="row">{{ bucketLabel(i - 1) }}</th>
            <td v-for="s in series" :key="s.key">{{ format(s.values[i - 1] ?? 0) }}</td>
          </tr>
        </template>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
svg {
  cursor: crosshair;
  touch-action: pan-y;
}
svg:focus-visible {
  outline: 2px solid var(--ui-border-accented);
  outline-offset: 1px;
  border-radius: 4px;
}
.grid-line {
  stroke: var(--ui-border);
  stroke-width: 1;
}
.grid-line--max {
  stroke-dasharray: 2 3;
  opacity: 0.6;
}
.crosshair {
  stroke: var(--ui-text-dimmed);
  stroke-width: 1;
  stroke-dasharray: 3 3;
}
/* 8px nodes with a 2px surface ring, so overlapping series stay separable. */
.node {
  stroke: var(--ui-bg);
  stroke-width: 2;
  transition: r 120ms ease;
}
.node--active {
  stroke: var(--ui-text-highlighted);
  stroke-width: 1.5;
}
/* A bucket where something failed: a red outer ring (the tooltip says how many). */
.node--failed {
  stroke: #e7000b;
  stroke-width: 2;
}
.legend-key {
  width: 10px;
  height: 2px;
  border-radius: 1px;
  flex: none;
}
.tip-key {
  width: 8px;
  height: 2px;
  border-radius: 1px;
  flex: none;
}
.tip-key--none {
  background: transparent;
}
@media (prefers-reduced-motion: reduce) {
  .node {
    transition: none;
  }
}
</style>
