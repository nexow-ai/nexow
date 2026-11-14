<script setup lang="ts">
// One series over time: a 2px line over a 10% wash, recessive hairline grid, the latest
// value labelled at the line's end, and a crosshair that snaps to the nearest point
// with a tooltip (value first, date second). A hidden table carries every point.
import { compact, niceMax, ticks } from '~/dao/charts'

const props = withDefaults(defineProps<{
  points: { t: number; value: number }[]
  title: string
  height?: number
  emptyLabel?: string
}>(), { height: 120, emptyLabel: '' })

// Drawn in real pixels: the viewBox follows the box, so text never scales.
const box = ref<HTMLElement | null>(null)
const Wr = useElementWidth(box, 320)
const PAD = { top: 14, right: 30, bottom: 18, left: 30 }
const plotWr = computed(() => Wr.value - PAD.left - PAD.right)
const plotH = computed(() => props.height - PAD.top - PAD.bottom)

const t0 = computed(() => props.points[0]?.t ?? 0)
const t1 = computed(() => props.points[props.points.length - 1]?.t ?? 1)
const max = computed(() => niceMax(Math.max(0, ...props.points.map(p => p.value))))
const yTicks = computed(() => ticks(max.value, 2))

function x(t: number) { return PAD.left + (t1.value === t0.value ? plotWr.value / 2 : ((t - t0.value) / (t1.value - t0.value)) * plotWr.value) }
function y(v: number) { return PAD.top + plotH.value - (v / max.value) * plotH.value }

const line = computed(() => props.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.value).toFixed(1)}`).join(' '))
const area = computed(() => {
  const p = props.points
  if (p.length < 2) return ''
  const base = PAD.top + plotH.value
  return `${line.value} L${x(p[p.length - 1]!.t).toFixed(1)},${base} L${x(p[0]!.t).toFixed(1)},${base} Z`
})
const lastPoint = computed(() => props.points[props.points.length - 1] ?? null)
// The latest value sits right of its dot when it fits the gutter ("330"), otherwise
// above it, right-aligned ("1,000" would be clipped at the edge).
const lastLabel = computed(() => {
  const p = lastPoint.value
  if (!p) return null
  const text = compact(p.value)
  const fits = text.length * 6.4 + 9 <= PAD.right
  return fits
    ? { text, x: x(p.t) + 7, y: y(p.value), anchor: 'start' as const }
    : { text, x: x(p.t) + 3, y: Math.max(9, y(p.value) - 10), anchor: 'end' as const }
})

const svg = ref<SVGSVGElement | null>(null)
const hover = ref<number | null>(null)
function onMove(e: PointerEvent) {
  const el = svg.value
  if (!el || !props.points.length) return
  const rect = el.getBoundingClientRect()
  const px = ((e.clientX - rect.left) / rect.width) * Wr.value
  let best = 0
  let dist = Infinity
  props.points.forEach((p, i) => {
    const d = Math.abs(x(p.t) - px)
    if (d < dist) { dist = d; best = i }
  })
  hover.value = best
}
const tip = computed(() => {
  const p = hover.value === null ? null : props.points[hover.value]
  if (!p) return null
  return { value: p.value, when: new Date(p.t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), left: (x(p.t) / Wr.value) * 100, x: x(p.t), y: y(p.value) }
})
const fmtDay = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
</script>

<template>
  <div ref="box" class="relative">
    <svg
      ref="svg"
      :viewBox="`0 0 ${Wr} ${height}`"
      class="block w-full touch-none"
      role="img"
      :aria-label="title"
      @pointermove="onMove"
      @pointerleave="hover = null"
    >
      <template v-for="tk in yTicks" :key="tk">
        <line :x1="PAD.left" :x2="Wr - PAD.right" :y1="y(tk)" :y2="y(tk)" class="dao-area__grid" />
        <text :x="PAD.left - 5" :y="y(tk)" class="dao-area__tick" text-anchor="end" dominant-baseline="middle">{{ compact(tk) }}</text>
      </template>
      <path v-if="area" :d="area" class="dao-area__wash" />
      <path v-if="points.length > 1" :d="line" class="dao-area__line" />
      <template v-if="lastPoint">
        <circle :cx="x(lastPoint.t)" :cy="y(lastPoint.value)" r="4" class="dao-area__dot" />
        <text v-if="lastLabel" :x="lastLabel.x" :y="lastLabel.y" :text-anchor="lastLabel.anchor" class="dao-area__value" dominant-baseline="middle">{{ lastLabel.text }}</text>
      </template>
      <template v-if="points.length > 1">
        <text :x="PAD.left" :y="height - 4" class="dao-area__tick">{{ fmtDay(t0) }}</text>
        <text :x="Wr - PAD.right" :y="height - 4" class="dao-area__tick" text-anchor="end">{{ fmtDay(t1) }}</text>
      </template>
      <template v-if="tip">
        <line :x1="tip.x" :x2="tip.x" :y1="PAD.top" :y2="PAD.top + plotH" class="dao-area__cross" />
        <circle :cx="tip.x" :cy="tip.y" r="4" class="dao-area__dot" />
      </template>
    </svg>
    <p v-if="points.length < 2 && emptyLabel" class="pointer-events-none absolute inset-x-0 top-[38%] text-center text-[11px] text-dimmed">{{ emptyLabel }}</p>
    <div v-if="tip" class="dao-chart__tip" :style="{ left: `${tip.left}%` }" role="status">
      <strong class="tabular-nums">{{ tip.value.toLocaleString() }}</strong>
      <span>{{ tip.when }}</span>
    </div>
    <table class="sr-only">
      <caption>{{ title }}</caption>
      <tbody><tr v-for="p in points" :key="p.t"><th scope="row">{{ fmtDay(p.t) }}</th><td>{{ p.value }}</td></tr></tbody>
    </table>
  </div>
</template>

<style scoped>
.dao-area__grid { stroke: var(--dao-c-grid); stroke-width: 1; }
.dao-area__tick { fill: var(--ui-text-dimmed); font-size: 9px; }
.dao-area__value { fill: var(--ui-text-highlighted); font-size: 10px; font-weight: 600; }
.dao-area__wash { fill: var(--dao-c-accent); opacity: 0.1; }
.dao-area__line { fill: none; stroke: var(--dao-c-accent); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.dao-area__dot { fill: var(--dao-c-accent); stroke: var(--ui-bg); stroke-width: 2; }
.dao-area__cross { stroke: var(--ui-text-dimmed); stroke-width: 1; }
</style>
