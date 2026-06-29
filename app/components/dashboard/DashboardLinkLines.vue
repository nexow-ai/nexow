<script setup lang="ts">
// The cosmetic SVG layer for the canvas: resting connection lines between linked
// widgets (drawn behind the boxes) plus the live line that follows the cursor
// while dragging from a widget's link port. Pure presentation — geometry is
// computed by DashboardCanvas and passed in.
defineProps<{
  lines: { id: string, live: boolean, x1: number, y1: number, x2: number, y2: number }[]
  dragLine: { x1: number, y1: number, x2: number, y2: number } | null
}>()
</script>

<template>
  <!-- Resting connections sit behind widgets (z-0); the live drag line sits above
       them (z-40) so it's visible while routing. -->
  <svg
    v-if="lines.length"
    class="pointer-events-none absolute inset-0 z-0 h-full w-full overflow-visible text-primary"
  >
    <line
      v-for="ln in lines"
      :key="ln.id"
      :x1="ln.x1"
      :y1="ln.y1"
      :x2="ln.x2"
      :y2="ln.y2"
      stroke="currentColor"
      :stroke-width="1.5"
      :stroke-opacity="ln.live ? 0.35 : 0.15"
      :stroke-dasharray="ln.live ? '0' : '4 4'"
    />
  </svg>
  <svg
    v-if="dragLine"
    class="pointer-events-none absolute inset-0 z-40 h-full w-full overflow-visible text-primary"
  >
    <line
      :x1="dragLine.x1"
      :y1="dragLine.y1"
      :x2="dragLine.x2"
      :y2="dragLine.y2"
      stroke="currentColor"
      :stroke-width="2"
      :stroke-opacity="0.7"
      stroke-dasharray="5 4"
      stroke-linecap="round"
    />
    <circle :cx="dragLine.x2" :cy="dragLine.y2" r="3.5" fill="currentColor" />
  </svg>
</template>
