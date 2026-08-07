<script setup lang="ts">
// A saved workspace's preview: one wireframe per screen, side by side.
//
// A workspace's shape IS its screens — which one is the wide chart, which one is
// the wall of tickers — so the preview shows them together rather than picking a
// representative. Past the fourth each wireframe is too small to read as a layout
// at all, so the rest become a count: a clipped fifth says less than "+3" does.
import { screenBoxes, type ScreenPayload } from '~/marketplace/assetTypes'

const props = withDefaults(defineProps<{ screens: ScreenPayload[]; max?: number }>(), { max: 4 })

const shown = computed(() => props.screens.slice(0, props.max))
const overflow = computed(() => Math.max(0, props.screens.length - props.max))
</script>

<template>
  <div class="flex gap-1 p-1.5">
    <MarketplaceLayoutPreview
      v-for="(screen, i) in shown"
      :key="i"
      :boxes="screenBoxes(screen)"
      dense
      class="min-w-0 flex-1"
    />
    <div
      v-if="overflow"
      class="flex w-8 shrink-0 items-center justify-center rounded-md border border-dashed border-default text-[10px] font-medium text-dimmed"
    >
      +{{ overflow }}
    </div>
  </div>
</template>
