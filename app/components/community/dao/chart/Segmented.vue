<script setup lang="ts">
// One whole split into ≤ 5 parts, at a glance: a tall segmented bar (28px, 4px
// corners, 2px surface gaps), each part's share printed inside where it fits, and a
// legend of names in block order. Hover or focus a part for its name, amount and share.
// The parts here are ordinal (reputation levels), so the caller colours them on ONE
// ramp, light to dark — never a categorical rainbow.
const props = defineProps<{
  parts: { key: string; label: string; value: number; color: string; ink: 'light' | 'dark'; detail?: string }[]
  title: string
  emptyLabel?: string
}>()

const total = computed(() => props.parts.reduce((s, p) => s + Math.max(0, p.value), 0))
const shown = computed(() => props.parts.filter(p => p.value > 0))
const hover = ref<string | null>(null)
const tip = computed(() => {
  const p = props.parts.find(x => x.key === hover.value)
  if (!p || !total.value) return null
  let before = 0
  for (const s of shown.value) {
    if (s.key === p.key) break
    before += s.value
  }
  return { ...p, share: Math.round((p.value / total.value) * 100), left: ((before + p.value / 2) / total.value) * 100 }
})
</script>

<template>
  <div class="relative">
    <div v-if="total" class="flex h-7 gap-0.5" role="img" :aria-label="title">
      <button
        v-for="p in shown"
        :key="p.key"
        type="button"
        class="dao-seg flex min-w-0 items-center overflow-hidden rounded px-1.5 text-[10.5px] font-semibold tabular-nums"
        :class="p.ink === 'light' ? 'text-white' : 'text-neutral-900'"
        :style="{ flexGrow: p.value, flexBasis: 0, background: p.color }"
        :aria-label="`${p.label}: ${p.value} (${Math.round((p.value / total) * 100)}%)`"
        @pointerenter="hover = p.key"
        @pointerleave="hover = null"
        @focus="hover = p.key"
        @blur="hover = null"
      >
        <!-- Printed only where it fits: a narrow block's share lives in the tooltip. -->
        <span v-if="p.value / total >= 0.14">{{ Math.round((p.value / total) * 100) }}%</span>
      </button>
    </div>
    <div v-else class="flex h-7 items-center justify-center rounded border border-dashed border-default text-[11px] text-dimmed">{{ emptyLabel }}</div>

    <ul class="mt-2 flex flex-wrap gap-x-3 gap-y-1">
      <li v-for="p in parts" :key="`l${p.key}`" class="flex items-center gap-1.5 text-[11px] text-muted">
        <span class="size-2.5 rounded-sm" :style="{ background: p.color }" />
        {{ p.label }}
      </li>
    </ul>

    <div v-if="tip" class="dao-chart__tip" :style="{ left: `${tip.left}%`, top: '-6px' }" role="status">
      <strong class="tabular-nums">{{ tip.value.toLocaleString() }} · {{ tip.share }}%</strong>
      <span>{{ tip.detail ?? tip.label }}</span>
    </div>
  </div>
</template>

<style scoped>
.dao-seg { outline: none; transition: filter 0.15s ease; }
.dao-seg:hover, .dao-seg:focus-visible { filter: brightness(1.08); box-shadow: inset 0 0 0 1.5px color-mix(in oklch, white 55%, transparent); }
</style>
