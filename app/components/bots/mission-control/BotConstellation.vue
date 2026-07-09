<script setup lang="ts">
// The hero of Mission Control: the whole fleet drawn as a living constellation. Bots
// are placed on a golden-angle spiral by AGE (created_at asc) so the layout is
// append-stable — a new bot lands at the rim and never reshuffles the others. Depth
// guide rings + a slow drift give the cockpit an "alive" feel; the organisms
// themselves (BotConstellationNode) carry the per-bot life. Everything lives in the
// 0–100 square (SVG viewBox + % overlay) inside a responsive aspect-square box.
import type { BotRow } from '~/composables/bots/useBots'
import { constellationLayout, constellationNodeScale, type ConstellationPoint } from '~/bots/constellation'
// Explicit import (not auto-import) so the tightly-coupled child resolves reliably
// everywhere — including @nuxt/test-utils' mountSuspended, which doesn't resolve
// path-prefixed auto-import names by their short filename.
import BotConstellationNode from './BotConstellationNode.vue'

const props = withDefaults(defineProps<{
  bots: BotRow[]
  selectedId: string | null
  /** Bot ids that just ran — their organism ripples briefly. */
  pinged?: Set<string>
}>(), { pinged: () => new Set<string>() })
defineEmits<{ select: [id: string] }>()

// Oldest first: a stable order so appends land at the rim (ties broken by id so the
// order is fully deterministic).
const ordered = computed(() =>
  [...props.bots].sort((a, b) => {
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1
    return a.id < b.id ? -1 : 1
  })
)

// Recompute geometry only when the set/order of ids changes — NOT on every status
// tick — so live run updates don't churn the layout.
const orderedIds = computed(() => ordered.value.map((b) => b.id).join('|'))
const pointById = computed<Map<string, ConstellationPoint>>(() => {
  void orderedIds.value
  const map = new Map<string, ConstellationPoint>()
  for (const p of constellationLayout(ordered.value.map((b) => b.id))) map.set(p.id, p)
  return map
})
const scale = computed(() => constellationNodeScale(ordered.value.length))
</script>

<template>
  <div class="constellation relative mx-auto aspect-square w-full max-w-[560px]">
    <!-- Depth guide rings — a faint, slowly drifting scaffold. -->
    <svg
      class="pointer-events-none absolute inset-0 h-full w-full overflow-visible text-primary"
      viewBox="0 0 100 100"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <circle
        v-for="r in [15, 25, 34]"
        :key="r"
        class="ring"
        cx="50"
        cy="50"
        :r="r"
        fill="none"
        stroke="var(--ui-border)"
        stroke-width="0.2"
        stroke-opacity="0.55"
        stroke-dasharray="0.8 2.6"
      />
    </svg>

    <BotConstellationNode
      v-for="b in ordered"
      :key="b.id"
      :bot="b"
      :point="pointById.get(b.id)!"
      :scale="scale"
      :selected="b.id === selectedId"
      :pinged="props.pinged.has(b.id)"
      @select="$emit('select', b.id)"
    />
  </div>
</template>

<style scoped>
.constellation {
  animation: stage-in 0.5s ease both;
}
@keyframes stage-in {
  from { opacity: 0; transform: scale(0.96); }
  to { opacity: 1; transform: none; }
}

/* Slow marching drift on the guide rings — a subtle sign of life. */
.ring {
  animation: ring-drift 14s linear infinite;
}
@keyframes ring-drift {
  to { stroke-dashoffset: -100; }
}

@media (prefers-reduced-motion: reduce) {
  .constellation, .ring { animation: none !important; }
}
</style>
