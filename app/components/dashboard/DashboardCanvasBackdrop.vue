<script setup lang="ts">
// The canvas's decorative back layer: tinted grain and/or the drifting aurora.
//
// Why an element rather than more background layers on `.canvas-grid`: the grain
// has to be MASKED to take the theme's pattern color, and the aurora animates on
// `transform` so it rides the compositor instead of repainting a full-viewport
// gradient every frame. Both are pointer-transparent and paint first inside the
// canvas's content wrapper, so they sit under every widget while still spanning
// the whole SCROLLABLE area (the wrapper is sized to the content; an `inset-0`
// layer on the scroll container itself would only cover the first screenful).
//
// Everything here is premium appearance — the caller passes already-gated values
// (useAppearance's `effectivePrefs`), so a free account simply renders nothing.
import type { CanvasPatternKey, CanvasVignetteKey } from '~/composables/settings/useAppearance'

const props = defineProps<{
  pattern: CanvasPatternKey
  aurora: boolean
  vignette: CanvasVignetteKey
  /** The canvas is not the screen being looked at (another screen or workspace is, or a
   *  detail view covers it). Every screen of every workspace stays mounted, so without
   *  this each one keeps drifting two full-size blurred blobs nobody can see. */
  inactive?: boolean
}>()

const showNoise = computed(() => props.pattern === 'noise')
// The vignette's opacity rides on --nexow-vignette (emitted by the apply layer);
// this only decides whether the layer exists at all.
const showVignette = computed(() => props.vignette !== 'off')

// Park the drift while the tab is hidden. Browsers already skip compositing for
// background tabs, so this is mostly about coming BACK: a paused animation
// resumes from where it was instead of snapping to wherever the clock ran on.
const hidden = ref(false)
function syncVisibility() {
  hidden.value = document.visibilityState === 'hidden'
}

onMounted(() => {
  syncVisibility()
  document.addEventListener('visibilitychange', syncVisibility)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', syncVisibility)
})
</script>

<template>
  <div
    v-if="showNoise || aurora || showVignette"
    class="pointer-events-none absolute inset-0 overflow-hidden"
    aria-hidden="true"
  >
    <div
      v-if="aurora"
      class="absolute inset-0"
      :class="hidden || inactive ? 'canvas-aurora--paused' : ''"
    >
      <div class="canvas-aurora__blob canvas-aurora__blob--a" />
      <div class="canvas-aurora__blob canvas-aurora__blob--b" />
    </div>

    <div v-if="showNoise" class="canvas-noise absolute inset-0" />

    <!-- Last, so the edge falloff darkens the pattern and the aurora alike. -->
    <div v-if="showVignette" class="canvas-vignette absolute inset-0" />
  </div>
</template>
