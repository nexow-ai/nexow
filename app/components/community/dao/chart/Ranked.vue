<script setup lang="ts">
// Ranked horizontal bars: compare a few parts with each other, largest first, ONE hue.
// Name on the left, a ≤ 10px bar from a shared baseline with a 4px rounded data-end
// (square at the baseline), the value at its tip. Optional icon per row (outcomes
// carry an icon so their meaning never rides on colour alone).
const props = defineProps<{
  rows: { key: string; label: string; value: number; icon?: string }[]
  title: string
}>()

const sorted = computed(() => [...props.rows].sort((a, b) => b.value - a.value))
const max = computed(() => Math.max(1, ...props.rows.map(r => r.value)))
</script>

<template>
  <ul class="flex flex-col gap-1.5" :aria-label="title">
    <li v-for="r in sorted" :key="r.key" class="grid grid-cols-[minmax(0,6.5rem)_1fr] items-center gap-2">
      <span class="flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted">
        <UIcon v-if="r.icon" :name="r.icon" class="size-3.5 shrink-0" />
        <span class="truncate">{{ r.label }}</span>
      </span>
      <span class="flex min-w-0 items-center gap-1.5">
        <span
          class="dao-rank__bar h-2.5 rounded-r"
          :style="{ width: r.value ? `max(4px, calc((100% - 2.5rem) * ${r.value / max}))` : '0px' }"
        />
        <span class="text-[11px] font-semibold tabular-nums text-highlighted">{{ r.value.toLocaleString() }}</span>
      </span>
    </li>
  </ul>
</template>

<style scoped>
.dao-rank__bar {
  background: var(--dao-c-accent);
  animation: dao-rank-in 0.8s cubic-bezier(0.22, 1, 0.36, 1) both;
  transform-origin: left;
}

@keyframes dao-rank-in { from { transform: scaleX(0); } }

@media (prefers-reduced-motion: reduce) {
  .dao-rank__bar { animation: none; }
}
</style>
