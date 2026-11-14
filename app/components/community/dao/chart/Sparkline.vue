<script setup lang="ts">
// A stat tile's trend: 2px line with a 10% wash beneath, in the de-emphasis tone, the
// latest point marked in the accent (an 8px dot with a surface ring). No axes — the
// tile's value and label carry the numbers; the accessible name says what it shows.
const props = defineProps<{ values: number[]; label: string }>()

const W = 100
const H = 28
const PAD = 4

const pts = computed(() => {
  const v = props.values.length ? props.values : [0]
  const min = Math.min(...v)
  const max = Math.max(...v)
  const span = max - min || 1
  const flat = max === min
  return v.map((value, i) => ({
    x: v.length === 1 ? W / 2 : PAD + (i / (v.length - 1)) * (W - PAD * 2),
    y: flat ? H - PAD - 2 : PAD + (1 - (value - min) / span) * (H - PAD * 2)
  }))
})
const line = computed(() => pts.value.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '))
const area = computed(() => {
  const p = pts.value
  if (p.length < 2) return ''
  return `${line.value} L${p[p.length - 1]!.x.toFixed(1)},${H} L${p[0]!.x.toFixed(1)},${H} Z`
})
const end = computed(() => pts.value[pts.value.length - 1]!)
</script>

<template>
  <svg :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="none" class="dao-spark block h-7 w-full overflow-visible" role="img" :aria-label="label">
    <path v-if="area" :d="area" class="dao-spark__area" />
    <path :d="line" class="dao-spark__line" vector-effect="non-scaling-stroke" />
    <circle :cx="end.x" :cy="end.y" r="3.4" class="dao-spark__dot" vector-effect="non-scaling-stroke" />
  </svg>
</template>

<style scoped>
.dao-spark__area { fill: var(--dao-c-accent); opacity: 0.1; }
.dao-spark__line { fill: none; stroke: var(--dao-c-accent); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; opacity: 0.85; }
.dao-spark__dot { fill: var(--dao-c-accent); stroke: var(--ui-bg); stroke-width: 2; }
</style>
