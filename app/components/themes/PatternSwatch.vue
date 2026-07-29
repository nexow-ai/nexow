<script setup lang="ts">
// A pick-me tile for one canvas pattern. The preview is the REAL pattern CSS
// (`.canvas-pattern--*` from main.css) at a small cell size, so what the tile
// shows is literally what the canvas will paint — no hand-drawn approximation to
// drift out of sync. Noise has no element background, so it draws its own
// miniature; the tiles with a large repeat (rings, topo) preview at a bigger cell
// so a single tile still shows the shape of the pattern rather than a flat field.
import type { CanvasPatternKey } from '~/composables/settings/useAppearance'
import type { AppearanceTier } from '~/billing/entitlements'

const props = defineProps<{
  pattern: CanvasPatternKey
  label: string
  selected: boolean
  locked: boolean
  /** Which plan this pattern belongs to — drives the lock's colour and mark. */
  tier: AppearanceTier
}>()

defineEmits<{ select: [] }>()

// Cell size for the miniature. The default 8px reads well for the tight repeats;
// the wide ones would fill the tile with a fraction of one motif at that size.
const PREVIEW_CELL: Partial<Record<CanvasPatternKey, string>> = {
  rings: '3px',
  topo: '1.6px',
  circuit: '4px',
  diamonds: '10px'
}
const cell = computed(() => PREVIEW_CELL[props.pattern] ?? '8px')
</script>

<template>
  <button
    type="button"
    class="group relative flex flex-col items-center gap-1 focus:outline-none"
    :aria-pressed="selected"
    :aria-label="label"
    @click="$emit('select')"
  >
    <span
      class="canvas-grid relative block h-10 w-full overflow-hidden rounded-md border transition"
      :class="[
        `canvas-pattern--${pattern}`,
        selected ? 'border-primary ring-1 ring-primary' : 'border-default group-hover:border-accented',
        locked ? 'opacity-60' : ''
      ]"
      :style="{ '--nexow-canvas-cell': cell }"
    >
      <!-- Noise has no element background — draw the tinted grain miniature. -->
      <span v-if="pattern === 'noise'" class="canvas-noise absolute inset-0" />
      <ThemesPremiumBadge v-if="locked" variant="corner" :tier="tier" />
    </span>
    <span
      class="text-[10px] leading-none transition"
      :class="selected ? 'text-primary' : 'text-dimmed group-hover:text-muted'"
    >{{ label }}</span>
  </button>
</template>
