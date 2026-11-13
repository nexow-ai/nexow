<script setup lang="ts">
// A ballot's momentum: approve and deny weight as they accumulated over the voting
// window — two step lines (a tally only changes when a vote lands), the approvals the
// proposal needs to pass as a labelled reference line, and "now" while voting is open.
// Two series, so a legend AND direct end labels; a crosshair snaps to the nearest vote
// and lists both tallies at that moment. A hidden table carries every point.
import type { MomentumPoint } from '~/dao/charts'
import { compact, niceMax } from '~/dao/charts'

const props = withDefaults(defineProps<{
  points: MomentumPoint[]
  start: number
  end: number
  now: number
  /** Approvals needed to pass (null when unknown — the line is left out). */
  toPass: number | null
  labels: { yes: string; no: string; pass: string; now: string }
  title: string
  height?: number
}>(), { height: 150 })

// Drawn in real pixels: the viewBox follows the box, so text never scales.
const box = ref<HTMLElement | null>(null)
const Wr = useElementWidth(box, 340)
const PAD = { top: 16, right: 46, bottom: 20, left: 30 }
const plotWr = computed(() => Wr.value - PAD.left - PAD.right)
const plotH = computed(() => props.height - PAD.top - PAD.bottom)

const last = computed(() => props.points[props.points.length - 1] ?? { t: props.start, yes: 0, no: 0 })
const max = computed(() => niceMax(Math.max(1, last.value.yes, last.value.no, props.toPass ?? 0)))
const span = computed(() => Math.max(1, props.end - props.start))
const tNow = computed(() => Math.min(props.end, Math.max(props.start, props.now)))
const open = computed(() => props.now < props.end)

function x(t: number) { return PAD.left + ((t - props.start) / span.value) * plotWr.value }
function y(v: number) { return PAD.top + plotH.value - (v / max.value) * plotH.value }

/** A step path for one tally, carried flat to "now" (or the close). */
function steps(key: 'yes' | 'no'): string {
  const pts = props.points
  if (!pts.length) return ''
  let d = `M${x(pts[0]!.t).toFixed(1)},${y(pts[0]![key]).toFixed(1)}`
  for (let i = 1; i < pts.length; i++) {
    d += ` H${x(pts[i]!.t).toFixed(1)} V${y(pts[i]![key]).toFixed(1)}`
  }
  d += ` H${x(open.value ? tNow.value : props.end).toFixed(1)}`
  return d
}
const yesPath = computed(() => steps('yes'))
const noPath = computed(() => steps('no'))
const endX = computed(() => x(open.value ? tNow.value : props.end))

// End labels: nudged apart only by a hair; if they'd still collide the legend carries it.
const endLabels = computed(() => {
  const yy = y(last.value.yes)
  const yn = y(last.value.no)
  const close = Math.abs(yy - yn) < 11
  return { yes: yy - (close && yy <= yn ? 5 : 0), no: yn + (close && yn > yy ? 5 : 0), close }
})

const svg = ref<SVGSVGElement | null>(null)
const hover = ref<number | null>(null)
function onMove(e: PointerEvent) {
  const el = svg.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const px = ((e.clientX - rect.left) / rect.width) * Wr.value
  // The tally at the pointer's time: the last vote at or before it.
  const t = props.start + ((px - PAD.left) / plotWr.value) * span.value
  let idx = 0
  props.points.forEach((p, i) => { if (p.t <= t) idx = i })
  hover.value = px < PAD.left || px > Wr.value - PAD.right ? null : idx
}
const tip = computed(() => {
  const p = hover.value === null ? null : props.points[hover.value]
  if (!p) return null
  return { ...p, when: new Date(p.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }), left: (x(p.t) / Wr.value) * 100, x: x(p.t) }
})
const fmtTime = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
</script>

<template>
  <div ref="box" class="relative">
    <ul class="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
      <li class="flex items-center gap-1.5"><span class="h-0.5 w-3.5 rounded-full bg-[var(--dao-c-yes)]" />{{ labels.yes }}</li>
      <li class="flex items-center gap-1.5"><span class="h-0.5 w-3.5 rounded-full bg-[var(--dao-c-no)]" />{{ labels.no }}</li>
      <li v-if="toPass !== null" class="flex items-center gap-1.5"><span class="h-px w-3.5 bg-[var(--ui-text-muted)]" />{{ labels.pass }}</li>
    </ul>
    <svg
      ref="svg"
      :viewBox="`0 0 ${Wr} ${height}`"
      class="block w-full touch-none"
      role="img"
      :aria-label="title"
      @pointermove="onMove"
      @pointerleave="hover = null"
    >
      <!-- baseline + top tick -->
      <line :x1="PAD.left" :x2="Wr - PAD.right" :y1="y(0)" :y2="y(0)" class="dao-mo__grid" />
      <line :x1="PAD.left" :x2="Wr - PAD.right" :y1="y(max)" :y2="y(max)" class="dao-mo__grid" />
      <text :x="PAD.left - 5" :y="y(0)" class="dao-mo__tick" text-anchor="end" dominant-baseline="middle">0</text>
      <text :x="PAD.left - 5" :y="y(max)" class="dao-mo__tick" text-anchor="end" dominant-baseline="middle">{{ compact(max) }}</text>

      <!-- what it takes to pass -->
      <template v-if="toPass !== null">
        <line :x1="PAD.left" :x2="Wr - PAD.right" :y1="y(toPass)" :y2="y(toPass)" class="dao-mo__pass" />
        <text :x="Wr - PAD.right + 4" :y="y(toPass)" class="dao-mo__tick" dominant-baseline="middle">{{ compact(toPass) }}</text>
      </template>

      <!-- now -->
      <template v-if="open">
        <line :x1="x(tNow)" :x2="x(tNow)" :y1="PAD.top" :y2="y(0)" class="dao-mo__now" />
        <text :x="x(tNow)" :y="PAD.top - 5" class="dao-mo__tick" text-anchor="middle">{{ labels.now }}</text>
      </template>

      <path :d="noPath" class="dao-mo__line dao-mo__line--no" />
      <path :d="yesPath" class="dao-mo__line dao-mo__line--yes" />
      <circle :cx="endX" :cy="y(last.no)" r="4" class="dao-mo__dot dao-mo__dot--no" />
      <circle :cx="endX" :cy="y(last.yes)" r="4" class="dao-mo__dot dao-mo__dot--yes" />
      <text :x="endX + 7" :y="endLabels.yes" class="dao-mo__end" dominant-baseline="middle">{{ compact(last.yes) }}</text>
      <text v-if="!endLabels.close || last.no !== last.yes" :x="endX + 7" :y="endLabels.no" class="dao-mo__end dao-mo__end--muted" dominant-baseline="middle">{{ compact(last.no) }}</text>

      <!-- the window -->
      <text :x="PAD.left" :y="height - 5" class="dao-mo__tick">{{ fmtTime(start) }}</text>
      <text :x="Wr - PAD.right" :y="height - 5" class="dao-mo__tick" text-anchor="end">{{ fmtTime(end) }}</text>

      <line v-if="tip" :x1="tip.x" :x2="tip.x" :y1="PAD.top" :y2="y(0)" class="dao-mo__cross" />
    </svg>

    <div v-if="tip" class="dao-chart__tip" :style="{ left: `${tip.left}%`, top: '18px' }" role="status">
      <span class="flex items-center gap-1.5"><span class="h-0.5 w-3 rounded-full bg-[var(--dao-c-yes)]" /><strong class="tabular-nums">{{ tip.yes }}</strong> {{ labels.yes }}</span>
      <span class="flex items-center gap-1.5"><span class="h-0.5 w-3 rounded-full bg-[var(--dao-c-no)]" /><strong class="tabular-nums">{{ tip.no }}</strong> {{ labels.no }}</span>
      <span>{{ tip.when }}</span>
    </div>

    <table class="sr-only">
      <caption>{{ title }}</caption>
      <thead><tr><th scope="col">Time</th><th scope="col">{{ labels.yes }}</th><th scope="col">{{ labels.no }}</th></tr></thead>
      <tbody><tr v-for="(p, i) in points" :key="i"><th scope="row">{{ fmtTime(p.t) }}</th><td>{{ p.yes }}</td><td>{{ p.no }}</td></tr></tbody>
    </table>
  </div>
</template>

<style scoped>
.dao-mo__grid { stroke: var(--dao-c-grid); stroke-width: 1; }
.dao-mo__pass { stroke: var(--ui-text-muted); stroke-width: 1; opacity: 0.7; }
.dao-mo__now { stroke: var(--ui-text-dimmed); stroke-width: 1; }
.dao-mo__cross { stroke: var(--ui-text-dimmed); stroke-width: 1; }
.dao-mo__tick { fill: var(--ui-text-dimmed); font-size: 9px; }
.dao-mo__end { fill: var(--ui-text-highlighted); font-size: 10px; font-weight: 600; }
.dao-mo__end--muted { fill: var(--ui-text-muted); }
.dao-mo__line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.dao-mo__line--yes { stroke: var(--dao-c-yes); }
.dao-mo__line--no { stroke: var(--dao-c-no); }
.dao-mo__dot { stroke: var(--ui-bg); stroke-width: 2; }
.dao-mo__dot--yes { fill: var(--dao-c-yes); }
.dao-mo__dot--no { fill: var(--dao-c-no); }
</style>
