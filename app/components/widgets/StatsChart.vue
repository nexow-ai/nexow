<script setup lang="ts">
// One single-series area chart for the Stats tab — BotRunSparkline's SVG skeleton
// (0–100 viewBox stretched with preserveAspectRatio "none") grown a line + a
// gradient fill. Geometry comes from ~/widgets/stats/chartMath so the live and
// history views can't drift. The series color is passed IN (a fixed validated
// hue, not the user's accent — see the NoticesTab doctrine): stroke/fill are set
// via :style, because SVG presentation attributes can't resolve var().
//
// Hover/pin state is OWNED BY THE PARENT (the history charts share one time axis,
// so hovering any of them should light the same bucket in all three); this
// component only reports pointer positions as bucket indexes.
import { computed, useId } from 'vue'
import { pathD, areaD } from '~/widgets/stats/chartMath'

const props = withDefaults(
  defineProps<{
    values: (number | null)[]
    max: number
    /** CSS color (a `var(--…)` reference or hex) for the line + fill. */
    color: string
    ariaLabel: string
    /** Bucket index to draw the guideline at (parent's hover ?? pin). */
    activeIndex?: number | null
    /** Report pointer/keyboard positions (the history charts); live charts leave
     *  it off and stay presentation-only. */
    interactive?: boolean
  }>(),
  { activeIndex: null, interactive: false }
)

const emit = defineEmits<{
  hover: [index: number | null]
  pin: [index: number | null]
}>()

const gradientId = `stats-grad-${useId()}`
const line = computed(() => pathD(props.values, props.max))
const area = computed(() => areaD(props.values, props.max))
const activeX = computed(() => {
  const i = props.activeIndex
  const n = props.values.length
  if (i === null || i < 0 || i >= n) return null
  return n <= 1 ? 50 : (i / (n - 1)) * 100
})

function indexAt(e: PointerEvent | MouseEvent): number | null {
  const el = e.currentTarget as SVGElement | null
  const rect = el?.getBoundingClientRect()
  if (!rect || rect.width <= 0 || props.values.length === 0) return null
  const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
  return Math.round(frac * (props.values.length - 1))
}

function onMove(e: PointerEvent) {
  if (props.interactive) emit('hover', indexAt(e))
}
function onLeave() {
  if (props.interactive) emit('hover', null)
}
function onClick(e: MouseEvent) {
  if (!props.interactive) return
  const i = indexAt(e)
  // Clicking the pinned bucket unpins — the touch equivalent of moving away.
  emit('pin', i !== null && i === props.activeIndex ? null : i)
}
function onKeydown(e: KeyboardEvent) {
  if (!props.interactive || props.values.length === 0) return
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  e.preventDefault()
  const last = props.values.length - 1
  const from = props.activeIndex ?? last
  emit('pin', Math.max(0, Math.min(last, from + (e.key === 'ArrowLeft' ? -1 : 1))))
}
</script>

<template>
  <svg
    class="block h-full w-full"
    viewBox="0 0 100 100"
    preserveAspectRatio="none"
    role="img"
    :aria-label="ariaLabel"
    :tabindex="interactive ? 0 : undefined"
    @pointermove="onMove"
    @pointerleave="onLeave"
    @click="onClick"
    @keydown="onKeydown"
  >
    <defs>
      <linearGradient :id="gradientId" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" :style="{ stopColor: color, stopOpacity: 0.28 }" />
        <stop offset="1" :style="{ stopColor: color, stopOpacity: 0.02 }" />
      </linearGradient>
    </defs>
    <path :d="area" :fill="`url(#${gradientId})`" />
    <path
      :d="line"
      fill="none"
      :style="{ stroke: color }"
      stroke-width="2"
      stroke-linejoin="round"
      stroke-linecap="round"
      vector-effect="non-scaling-stroke"
    />
    <line
      v-if="activeX !== null"
      :x1="activeX"
      :x2="activeX"
      y1="0"
      y2="100"
      class="stats-guide"
      vector-effect="non-scaling-stroke"
    />
  </svg>
</template>

<style scoped>
svg:focus-visible {
  outline: 2px solid var(--ui-border-accented);
  outline-offset: 1px;
  border-radius: 4px;
}
.stats-guide {
  stroke: var(--ui-text-dimmed);
  stroke-width: 1;
  stroke-dasharray: 3 3;
}
</style>
