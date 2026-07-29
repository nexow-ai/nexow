<script setup lang="ts">
// A pick-me tile for one canvas pattern. The preview is the REAL pattern CSS
// (`.canvas-pattern--*` from main.css) at a small cell size, so what the tile
// shows is literally what the canvas will paint — no hand-drawn approximation to
// drift out of sync. Noise and aurora have no element background, so those two
// draw their own miniature.
import type { CanvasPatternKey } from '~/composables/settings/useAppearance'

defineProps<{
  pattern: CanvasPatternKey
  label: string
  selected: boolean
  locked: boolean
}>()

defineEmits<{ select: [] }>()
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
      style="--nexow-canvas-cell: 8px"
    >
      <!-- Noise has no element background — draw the tinted grain miniature. -->
      <span v-if="pattern === 'noise'" class="canvas-noise absolute inset-0" />
      <ThemesPremiumBadge v-if="locked" variant="corner" />
    </span>
    <span
      class="text-[10px] leading-none transition"
      :class="selected ? 'text-primary' : 'text-dimmed group-hover:text-muted'"
    >{{ label }}</span>
  </button>
</template>
