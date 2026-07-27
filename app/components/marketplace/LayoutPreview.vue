<script setup lang="ts">
// A screen's layout as a miniature wireframe: each widget (or group) box drawn at
// its fractional geometry inside a 16:10 frame.
//
// This is what a screen/workspace card shows INSTEAD of a live preview. A screen can
// carry dozens of widgets and hundreds of KB of code; running that to draw a card
// would be absurd, and the catalogue deliberately never downloads it (browse returns
// geometry + counts only — see asset_preview in the migration). The wireframe still
// says the one thing that matters at a glance: what the dashboard is SHAPED like.
import type { AssetBox } from '~/marketplace/assetTypes'

withDefaults(
  defineProps<{
    boxes: AssetBox[]
    /** Group boxes render with a dashed outline to read as containers. */
    dense?: boolean
  }>(),
  { dense: false }
)

/** Clamp to the frame: a payload from another canvas can carry slightly-overflowing
 *  geometry (scrolling screens allow > 1), which would paint outside the card. */
function style(box: AssetBox) {
  const left = Math.min(Math.max(box.fx, 0), 1)
  const top = Math.min(Math.max(box.fy, 0), 1)
  return {
    left: `${left * 100}%`,
    top: `${top * 100}%`,
    width: `${Math.min(Math.max(box.fw, 0.02), 1 - left) * 100}%`,
    height: `${Math.min(Math.max(box.fh, 0.02), 1 - top) * 100}%`
  }
}
</script>

<template>
  <div class="relative aspect-[16/10] w-full overflow-hidden rounded-md border border-default bg-elevated/40">
    <div
      v-for="(box, i) in boxes"
      :key="i"
      class="absolute rounded-[3px] border"
      :class="box.group
        ? 'border-dashed border-primary/50 bg-primary/10'
        : 'border-accented/70 bg-default/70'"
      :style="style(box)"
    >
      <span
        v-if="!dense && box.title"
        class="block truncate px-1 pt-px text-[7px] leading-[10px] text-dimmed"
      >{{ box.title }}</span>
    </div>
    <div
      v-if="!boxes.length"
      class="flex h-full items-center justify-center"
    >
      <UIcon name="i-lucide-layout-dashboard" class="size-4 text-dimmed" />
    </div>
  </div>
</template>
