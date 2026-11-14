<script setup lang="ts">
// A column chart for a short daily series (votes cast per day). One series, so no
// legend box — the card's title names it. Columns ≤ 20px with a 4px rounded cap and a
// square baseline, a recessive hairline grid, the latest value labelled at its cap,
// and a per-column tooltip on hover and keyboard focus. A visually hidden table carries
// every value for screen readers.
import { compact, niceMax, ticks } from '~/dao/charts'

const props = withDefaults(defineProps<{
  points: { label: string; value: number; detail?: string }[]
  /** Accessible name of the chart. */
  title: string
  height?: number
  /** Shown over the plot when every value is zero. */
  emptyLabel?: string
}>(), { height: 120, emptyLabel: '' })

// Drawn in real pixels: the viewBox follows the box, so text never scales.
const box = ref<HTMLElement | null>(null)
const Wr = useElementWidth(box, 320)
const PAD = { top: 14, right: 4, bottom: 18, left: 26 }
const plotWr = computed(() => Wr.value - PAD.left - PAD.right)
const plotH = computed(() => props.height - PAD.top - PAD.bottom)

const max = computed(() => niceMax(Math.max(0, ...props.points.map(p => p.value))))
const yTicks = computed(() => ticks(max.value, 2))
const empty = computed(() => props.points.every(p => p.value === 0))
const band = computed(() => plotWr.value / Math.max(1, props.points.length))
const colW = computed(() => Math.min(20, Math.max(4, band.value - 2)))

function y(v: number) { return PAD.top + plotH.value - (v / max.value) * plotH.value }
function colPath(i: number, v: number): string {
  const h = (v / max.value) * plotH.value
  if (h <= 0) return ''
  const x0 = PAD.left + i * band.value + (band.value - colW.value) / 2
  const x1 = x0 + colW.value
  const yb = PAD.top + plotH.value
  const yt = yb - h
  const r = Math.min(4, h, colW.value / 2)
  return `M${x0},${yb} V${yt + r} Q${x0},${yt} ${x0 + r},${yt} H${x1 - r} Q${x1},${yt} ${x1},${yt + r} V${yb} Z`
}

const hover = ref<number | null>(null)
const last = computed(() => props.points.length - 1)
const tip = computed(() => {
  const i = hover.value
  if (i === null) return null
  const p = props.points[i]
  if (!p) return null
  return { ...p, left: ((PAD.left + (i + 0.5) * band.value) / Wr.value) * 100 }
})
const xLabels = computed(() => {
  const n = props.points.length
  return n ? [0, Math.floor((n - 1) / 2), n - 1].filter((v, i, a) => a.indexOf(v) === i) : []
})
</script>

<template>
  <div ref="box" class="dao-chart relative">
    <svg :viewBox="`0 0 ${Wr} ${height}`" class="block w-full" role="img" :aria-label="title" @pointerleave="hover = null">
      <!-- grid + y ticks -->
      <g>
        <template v-for="tk in yTicks" :key="tk">
          <line :x1="PAD.left" :x2="Wr - PAD.right" :y1="y(tk)" :y2="y(tk)" class="dao-chart__grid" />
          <text :x="PAD.left - 5" :y="y(tk)" class="dao-chart__tick" text-anchor="end" dominant-baseline="middle">{{ compact(tk) }}</text>
        </template>
      </g>
      <!-- columns -->
      <g>
        <g v-for="(p, i) in points" :key="p.label">
          <path v-if="p.value > 0" :d="colPath(i, p.value)" class="dao-chart__col" :class="{ 'dao-chart__col--muted': hover !== null && hover !== i }" />
          <!-- hit target: the whole band, taller than the mark -->
          <rect
            :x="PAD.left + i * band"
            :y="PAD.top"
            :width="band"
            :height="plotH"
            fill="transparent"
            tabindex="0"
            class="dao-chart__hit"
            :aria-label="`${p.label}: ${p.value}`"
            @pointerenter="hover = i"
            @focus="hover = i"
            @blur="hover = null"
          />
        </g>
      </g>
      <!-- the latest value, at its cap -->
      <text
        v-if="points[last] && points[last]!.value > 0"
        :x="PAD.left + (last + 0.5) * band"
        :y="y(points[last]!.value) - 4"
        text-anchor="middle"
        class="dao-chart__value"
      >{{ compact(points[last]!.value) }}</text>
      <!-- x labels: first, middle, last -->
      <text
        v-for="i in xLabels"
        :key="`x${i}`"
        :x="PAD.left + (i + 0.5) * band"
        :y="height - 4"
        text-anchor="middle"
        class="dao-chart__tick"
      >{{ points[i]!.label }}</text>
    </svg>

    <p v-if="empty && emptyLabel" class="pointer-events-none absolute inset-x-0 top-[38%] text-center text-[11px] text-dimmed">{{ emptyLabel }}</p>

    <div v-if="tip" class="dao-chart__tip" :style="{ left: `${tip.left}%` }" role="status">
      <strong class="tabular-nums">{{ tip.value.toLocaleString() }}</strong>
      <span>{{ tip.detail ?? tip.label }}</span>
    </div>

    <table class="sr-only">
      <caption>{{ title }}</caption>
      <tbody>
        <tr v-for="p in points" :key="`t${p.label}`"><th scope="row">{{ p.label }}</th><td>{{ p.value }}</td></tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.dao-chart__grid { stroke: var(--dao-c-grid); stroke-width: 1; }
.dao-chart__tick { fill: var(--ui-text-dimmed); font-size: 9px; }
.dao-chart__value { fill: var(--ui-text-highlighted); font-size: 10px; font-weight: 600; }
.dao-chart__col { fill: var(--dao-c-accent); transition: opacity 0.15s ease; }
.dao-chart__col--muted { opacity: 0.55; }
.dao-chart__hit { outline: none; cursor: default; }
.dao-chart__hit:focus-visible { stroke: var(--ui-primary); stroke-width: 1.5; }
</style>
