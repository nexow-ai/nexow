<script setup lang="ts">
// An inline SVG chart for a `plot` event of the turn — the REPL's plot_data / run_js
// output drawn right in the transcript. Pure SVG, responsive width, ~220px tall; one
// series paints in the primary token, several in a FIXED categorical order of theme
// hues (the same hue always means the same series position); a recessive grid, a
// nearest-point crosshair tooltip, NaN points skipped.
import { computed, ref } from 'vue'
import type { PlotSpec } from '~/codegen/replTool'

const props = defineProps<{ spec: PlotSpec }>()
const { t } = useI18n({ useScope: 'global' })

const W = 640
const H = 220
const PAD = { top: 18, right: 14, bottom: 26, left: 44 }
const Y_TICKS = 4
/** Rough width of one axis-label character (10px mono) — decides how many x labels fit. */
const X_LABEL_CHAR_W = 6.5
const innerW = W - PAD.left - PAD.right
const innerH = H - PAD.top - PAD.bottom

const series = computed(() => props.spec.series.filter((s) => s.values.some((v) => Number.isFinite(v))))
const n = computed(() => Math.max(0, ...series.value.map((s) => s.values.length)))
const labels = computed(() => Array.from({ length: n.value }, (_, i) => (props.spec.x?.[i] ?? i + 1)))

const range = computed(() => {
  let min = Infinity
  let max = -Infinity
  for (const s of series.value) for (const v of s.values) if (Number.isFinite(v)) { min = Math.min(min, v); max = Math.max(max, v) }
  if (!Number.isFinite(min)) return { min: 0, max: 1, step: 0.25 }
  if (props.spec.type === 'bar' || props.spec.type === 'area') { min = Math.min(0, min); max = Math.max(0, max) }
  if (min === max) { min -= 1; max += 1 }
  // Widen to whole ticks so the grid reads 0 · 20 · 40 · 60, never 20.7 · 44.3.
  const step = niceStep(max - min, Y_TICKS)
  return { min: Math.floor(min / step) * step, max: Math.ceil(max / step) * step, step }
})

/** A 1, 2, 2.5 or 5 × 10ⁿ step that cuts `span` into about `count` intervals. */
function niceStep(span: number, count: number): number {
  const raw = span / count
  const pow = 10 ** Math.floor(Math.log10(raw))
  const m = raw / pow
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * pow
}

const isBar = computed(() => props.spec.type === 'bar')
const slot = computed(() => (n.value ? innerW / n.value : innerW))
function x(i: number): number {
  if (isBar.value) return PAD.left + slot.value * (i + 0.5)
  return PAD.left + (n.value > 1 ? (innerW * i) / (n.value - 1) : innerW / 2)
}
function y(v: number): number {
  const { min, max } = range.value
  return PAD.top + innerH - ((v - min) / (max - min)) * innerH
}
const zeroY = computed(() => y(Math.max(range.value.min, Math.min(range.value.max, 0))))

/** One <path> per series; a NaN breaks the line into segments. */
const paths = computed(() =>
  series.value.map((s) => {
    let d = ''
    let open = false
    s.values.forEach((v, i) => {
      if (!Number.isFinite(v)) { open = false; return }
      d += `${open ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)} `
      open = true
    })
    return d.trim()
  })
)
const areas = computed(() =>
  series.value.map((s) => {
    const segments: string[] = []
    let seg: number[] = []
    const flush = () => {
      if (seg.length) {
        const first = seg[0]!
        const last = seg[seg.length - 1]!
        const top = seg.map((i) => `${x(i).toFixed(1)} ${y(s.values[i]!).toFixed(1)}`).join(' L')
        segments.push(`M${x(first).toFixed(1)} ${zeroY.value.toFixed(1)} L${top} L${x(last).toFixed(1)} ${zeroY.value.toFixed(1)} Z`)
      }
      seg = []
    }
    s.values.forEach((v, i) => { if (Number.isFinite(v)) seg.push(i); else flush() })
    flush()
    return segments.join(' ')
  })
)
const bars = computed(() => {
  const k = series.value.length || 1
  const gap = 2
  const width = Math.max(1, (slot.value - gap * (k + 1)) / k)
  return series.value.map((s, si) =>
    s.values
      .map((v, i) => (Number.isFinite(v) ? { i, v } : null))
      .filter((p): p is { i: number; v: number } => !!p)
      .map(({ i, v }) => {
        const left = PAD.left + slot.value * i + gap + si * (width + gap)
        const top = Math.min(y(v), zeroY.value)
        return { x: left, y: top, w: width, h: Math.max(1, Math.abs(y(v) - zeroY.value)), i, v }
      })
  )
})

const gridLines = computed(() => {
  const { min, max, step } = range.value
  const first = Math.round(min / step)
  const count = Math.round((max - min) / step)
  // As many decimals as the step needs: 0.25 → 2, 2.5 → 1, 20 → 0.
  const exp = Math.floor(Math.log10(step))
  const decimals = Math.max(0, -exp + (Math.abs(step / 10 ** exp - 2.5) < 1e-9 ? 1 : 0))
  const big = Math.max(Math.abs(min), Math.abs(max)) >= 1e4
  return Array.from({ length: count + 1 }, (_, k) => {
    const v = (first + k) * step
    return { y: y(v), label: big ? fmt(v) : v.toFixed(decimals) }
  })
})
function fmt(v: number): string {
  const a = Math.abs(v)
  if (a >= 1e9) return `${(v / 1e9).toFixed(1)}B`
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)}M`
  if (a >= 1e4) return `${(v / 1e3).toFixed(0)}k`
  if (a >= 100) return v.toFixed(0)
  if (a >= 1) return v.toFixed(1)
  return v.toPrecision(2)
}
/** Every label when they fit, else every k-th one — an even stride, never 1 2 4 5 7 8. */
const xTicks = computed(() => {
  if (!n.value) return []
  const text = labels.value.map((l) => String(l ?? '').slice(0, 12))
  const chars = Math.max(1, ...text.map((l) => l.length))
  const fit = Math.max(2, Math.floor(innerW / (chars * X_LABEL_CHAR_W + 14)))
  const stride = Math.ceil(n.value / fit)
  const ticks: { x: number; label: string }[] = []
  for (let i = 0; i < n.value; i += stride) ticks.push({ x: x(i), label: text[i]! })
  return ticks
})

// ── hover ──
const svg = ref<SVGSVGElement | null>(null)
const hover = ref<number | null>(null)
function onMove(e: MouseEvent) {
  const el = svg.value
  if (!el || !n.value) return
  const rect = el.getBoundingClientRect()
  const px = ((e.clientX - rect.left) / rect.width) * W
  let best = 0
  let dist = Infinity
  for (let i = 0; i < n.value; i++) {
    const d = Math.abs(x(i) - px)
    if (d < dist) { dist = d; best = i }
  }
  hover.value = best
}
const tooltip = computed(() => {
  const i = hover.value
  if (i === null) return null
  const rows = series.value.map((s, si) => ({ name: s.name, color: si, value: s.values[i] }))
    .filter((r) => Number.isFinite(r.value))
    .map((r) => ({ ...r, text: `${fmt(r.value!)}${props.spec.unit ? ` ${props.spec.unit}` : ''}` }))
  const left = x(i) > W / 2
  return { i, x: x(i), label: String(labels.value[i] ?? ''), rows, left }
})

const typeLabel = computed(() => t(`widget.chat.cli.plot.type.${props.spec.type}`))
</script>

<template>
  <figure class="wc-plot" :data-type="spec.type" :data-series="series.length">
    <figcaption v-if="spec.title || spec.unit" class="wc-plot-title">
      <span v-if="spec.title">{{ spec.title }}</span>
      <span v-if="spec.unit" class="wc-plot-unit wc-dim">{{ spec.unit }}</span>
    </figcaption>
    <svg
      ref="svg"
      class="wc-plot-svg"
      :viewBox="`0 0 ${W} ${H}`"
      preserveAspectRatio="none"
      role="img"
      :aria-label="t('widget.chat.cli.plot.aria', { type: typeLabel, count: series.length })"
      @mousemove="onMove"
      @mouseleave="hover = null"
    >
      <g class="wc-plot-grid">
        <line v-for="(g, k) in gridLines" :key="k" :x1="PAD.left" :x2="W - PAD.right" :y1="g.y" :y2="g.y" />
        <text v-for="(g, k) in gridLines" :key="`l${k}`" class="wc-plot-ylabel" :x="PAD.left - 6" :y="g.y + 3.5" text-anchor="end">{{ g.label }}</text>
      </g>
      <g class="wc-plot-xaxis">
        <text v-for="(tick, k) in xTicks" :key="k" class="wc-plot-xlabel" :x="tick.x" :y="H - 8" text-anchor="middle">{{ tick.label }}</text>
      </g>
      <template v-if="spec.type === 'bar'">
        <g v-for="(bs, si) in bars" :key="si" class="wc-plot-series" :data-index="si" :style="{ '--s': `var(--wc-plot-${si})` }">
          <rect v-for="b in bs" :key="b.i" class="wc-plot-bar" :x="b.x" :y="b.y" :width="b.w" :height="b.h" :class="{ 'is-hover': hover === b.i }" />
        </g>
      </template>
      <template v-else-if="spec.type === 'scatter'">
        <g v-for="(s, si) in series" :key="si" class="wc-plot-series" :data-index="si" :style="{ '--s': `var(--wc-plot-${si})` }">
          <template v-for="(v, i) in s.values" :key="i">
            <circle v-if="Number.isFinite(v)" class="wc-plot-dot" :cx="x(i)" :cy="y(v)" :r="hover === i ? 5.5 : 4.5" />
          </template>
        </g>
      </template>
      <template v-else>
        <g v-for="(d, si) in paths" :key="si" class="wc-plot-series" :data-index="si" :style="{ '--s': `var(--wc-plot-${si})` }">
          <path v-if="spec.type === 'area'" class="wc-plot-area" :d="areas[si]" />
          <path class="wc-plot-line" :d="d" fill="none" />
          <circle v-if="hover !== null && Number.isFinite(series[si]!.values[hover]!)" class="wc-plot-dot" :cx="x(hover)" :cy="y(series[si]!.values[hover]!)" r="4" />
        </g>
      </template>
      <line v-if="tooltip" class="wc-plot-crosshair" :x1="tooltip.x" :x2="tooltip.x" :y1="PAD.top" :y2="H - PAD.bottom" />
    </svg>
    <div v-if="tooltip && tooltip.rows.length" class="wc-plot-tooltip" :class="{ 'is-left': tooltip.left }" :style="{ left: `${(tooltip.x / W) * 100}%` }">
      <div class="wc-plot-tooltip-x wc-dim">{{ tooltip.label }}</div>
      <div v-for="r in tooltip.rows" :key="r.name" class="wc-plot-tooltip-row">
        <span class="wc-plot-swatch" :style="{ background: `var(--wc-plot-${r.color})` }" />
        <span v-if="series.length > 1" class="wc-plot-tooltip-name">{{ r.name }}</span>
        <span class="wc-plot-tooltip-value">{{ r.text }}</span>
      </div>
    </div>
    <ul v-if="series.length > 1" class="wc-plot-legend">
      <li v-for="(s, si) in series" :key="si" class="wc-plot-legend-item">
        <span class="wc-plot-swatch" :style="{ background: `var(--wc-plot-${si})` }" />{{ s.name }}
      </li>
    </ul>
  </figure>
</template>
