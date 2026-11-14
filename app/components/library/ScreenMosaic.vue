<script setup lang="ts">
// LibraryScreenMosaic — a workspace's screens as one picture: each screen's own picture in
// its cell. One screen fills the card; two sit side by side (stacked on a portrait card);
// three or four share a 2×2 grid. Past four, a "+N" chip says how many more there are —
// a fifth cell that small would say less than the count does.
//
// A screen with no picture yet keeps its name on generated art, like a screen card does.
// Every picture is fitted whole over a blur of itself: a screen cut off is not that screen.
import { textTileBackground } from '~/utils/community/postVisual'

const props = withDefaults(
  defineProps<{
    cells: { picture?: string | null; title: string }[]
    /** How many screens the workspace has in all (for the "+N" chip). */
    total?: number
    shape?: 'landscape' | 'portrait'
  }>(),
  { shape: 'landscape' }
)

const MAX = 4

const shown = computed(() => props.cells.slice(0, MAX))
const overflow = computed(() => Math.max(0, (props.total ?? props.cells.length) - shown.value.length))

const gridClass = computed(() => {
  const n = shown.value.length
  if (n <= 1) return 'grid-cols-1 grid-rows-1'
  if (n === 2) return props.shape === 'portrait' ? 'grid-cols-1 grid-rows-2' : 'grid-cols-2 grid-rows-1'
  return 'grid-cols-2 grid-rows-2'
})
</script>

<template>
  <div class="absolute inset-0 grid gap-1 p-1.5" :class="gridClass" data-testid="library-screen-mosaic">
    <div
      v-for="(cell, i) in shown"
      :key="i"
      class="relative min-h-0 min-w-0 overflow-hidden rounded-lg bg-default"
      data-testid="library-screen-mosaic-cell"
    >
      <template v-if="cell.picture">
        <img :src="cell.picture" alt="" class="phone-backdrop absolute inset-0 size-full object-cover" draggable="false">
        <img
          :src="cell.picture"
          alt=""
          class="absolute inset-0 size-full object-contain object-top"
          draggable="false"
          data-testid="library-screen-mosaic-picture"
        >
      </template>
      <div
        v-else
        class="flex size-full items-start p-1.5"
        :style="{ background: textTileBackground(cell.title || 'screen') }"
        data-testid="library-screen-mosaic-art"
      >
        <span class="truncate text-[10px] font-semibold text-white/90 drop-shadow-sm">{{ cell.title }}</span>
      </div>
    </div>
    <span
      v-if="overflow"
      class="phone-badge absolute right-2.5 top-2.5"
      data-testid="library-screen-mosaic-more"
    >+{{ overflow }}</span>
  </div>
</template>
